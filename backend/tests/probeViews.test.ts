import { describe, expect, it } from 'vitest';
import { loadGatewayWh24Config } from '../src/gateway/wh24/gatewayConfig.js';
import { checkViewRows, maskSecrets, viewQuery } from '../src/gateway/wh24/probeViews.js';
import { Wh24HttpError, Wh24Rest } from '../src/gateway/wh24/rest.js';

const cfg = loadGatewayWh24Config(undefined, {});

describe('probe:views checks (read-only)', () => {
  it('queries openTasks and taskHistory with the WF-01 id and "Awaiting Consent Send"; datastore views with nothing', () => {
    expect(viewQuery(cfg, 'requests')).toEqual({});
    expect(viewQuery(cfg, 'openTasks')).toEqual({ Workflow_Id: cfg.workflows['WF-01'], Task_Name: 'Awaiting Consent Send' });
    expect(viewQuery(cfg, 'taskHistory')).toEqual({ Workflow_Id: cfg.workflows['WF-01'], Task_Name: 'Awaiting Consent Send', Card_id: '' });
  });

  it('checks the record id column and every configured field key of a datastore view', () => {
    const f = cfg.fields.ds_policy;
    const full = Object.fromEntries([...Object.values(f), cfg.viewColumns.recordId].map((k) => [k, '']));
    expect(checkViewRows(cfg, 'policies', [full])).toMatchObject({ ok: true, rows: 1, problems: [] });
    const { [f.policyStatus!]: _a, [cfg.viewColumns.recordId]: _b, ...partial } = full;
    const r = checkViewRows(cfg, 'policies', [partial]);
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([`record id column "iD" (viewColumns.recordId) missing`, `fields.ds_policy.policyStatus = "policyStatus" missing`]);
    expect(r.columns).not.toContain('iD');
  });

  it('reports an empty view as OK with columns not checked; openTasks needs the card id columns', () => {
    expect(checkViewRows(cfg, 'quotes', [])).toEqual({ ok: true, rows: 0, columns: [], problems: [], note: 'no rows, columns not checked' });
    expect(checkViewRows(cfg, 'openTasks', [{ iD: 1, Card_id: 5 }]).problems).toEqual(['card id column "cardId" (viewColumns.cardId) missing']);
  });

  it('masks the tenant id, tokens, mobiles and 6-digit codes', () => {
    const text = 'GET /api/view/tenant-42/X failed {"access_token":"abc.def","mobile":"+94771234567","alt":"0771234567","oTPCode":"246810"} Bearer eyJhbGc';
    const masked = maskSecrets(text, 'tenant-42');
    expect(masked).not.toMatch(/tenant-42|abc\.def|771234567|246810|eyJhbGc/);
    expect(masked).toContain('<tenant>');
    expect(masked).toContain('•••67');
    // A long number that only contains mobile-like digits (a timestamp) is left alone.
    expect(maskSecrets('INS-A-e2e-1796778631277')).toBe('INS-A-e2e-1796778631277');
  });

  it('a failed WorkHub24 call keeps method, path, status and the first 500 characters of the body', async () => {
    const fetchFn = (async (url: string) => (String(url).endsWith('/api/auth/token')
      ? new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { headers: { 'content-type': 'application/json' } })
      : new Response(`<html>${'x'.repeat(900)}</html>`, { status: 400, headers: { 'content-type': 'text/html' } }))) as unknown as typeof fetch;
    const rest = new Wh24Rest({ baseUrl: 'https://wh24.example', tenant: 't1', grantType: 'client_credentials', fetch: fetchFn });
    const error = await rest.updateCard('wf', '12', { a: 1 }).catch((e) => e);
    expect(error).toBeInstanceOf(Wh24HttpError);
    expect(error).toMatchObject({ method: 'PUT', path: '/api/workflows/t1/wf/cards/12', status: 400 });
    expect(error.body).toHaveLength(500);
  });
});
