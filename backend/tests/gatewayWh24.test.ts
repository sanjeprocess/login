import { describe, expect, it } from 'vitest';

import { loadGatewayWh24Config, placeholdersLeft, TODO, type GatewayWh24Config } from '../src/gateway/wh24/gatewayConfig.js';
import { Wh24Rest } from '../src/gateway/wh24/rest.js';
import { Wh24GatewayStore } from '../src/gateway/wh24/wh24Store.js';
import type { GatewayRequest } from '../src/gateway/types.js';

/** The repo config with every TODO_FROM_REN replaced by a readable fake id. */
function filledConfig(): GatewayWh24Config {
  const fill = (value: unknown, path: string): unknown => {
    if (value === TODO) return `id:${path}`;
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, fill(v, path ? `${path}.${k}` : k)]));
    return value;
  };
  return fill(loadGatewayWh24Config(), '') as GatewayWh24Config;
}

interface Call { method: string; url: string; auth?: string; body?: any }

function fakeFetch(handler: (call: Call) => { status?: number; type?: string; body: unknown }) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit = {}) => {
    const call: Call = { method: init.method ?? 'GET', url, auth: (init.headers as Record<string, string> | undefined)?.authorization, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const r = url.endsWith('/api/auth/token') ? { body: { access_token: 'tok', expires_in: 3600 } } : handler(call);
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return new Response(text, { status: r.status ?? 200, headers: { 'content-type': r.type ?? 'application/json' } });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const rest = (fetchFn: typeof fetch) => new Wh24Rest({ baseUrl: 'https://wh24.example', tenant: 't1', clientId: 'c', clientSecret: 's', grantType: 'client_credentials', fetch: fetchFn });

const sampleRequest = (): Omit<GatewayRequest, 'requestNo'> => ({
  createdAt: '2026-12-08T04:00:00.000Z',
  updatedAt: '2026-12-08T04:00:00.000Z',
  createdBy: { userCode: 'FU-01', name: 'Nadeesha Fernando' },
  partnerCode: 'FP-01',
  partnerName: 'Northgate Finance PLC',
  branch: 'Colombo 02',
  product: 'Motor',
  policyType: 'Individual',
  prequal: [true, true, true, true, true],
  driverAge: 34,
  claimsLast3Years: 0,
  vehicle: { category: 'Motor car', make: 'Toyota', model: 'Aqua', year: 2019, value: 8_000_000, usage: 'Private', registrationNo: 'CAB-4521', chassisNo: 'NHP10', engineNo: '1NZ' },
  customer: { name: 'Kasun Perera', nic: '199012345678', mobile: '+94774567123', address: 'Kandy' },
  finance: { reference: 'LF/1' },
  quote: { insurerCode: 'INSA', insurerName: 'Insurer A', plan: 'COMP', planName: 'Comprehensive', final: 240565, sumInsured: 8_000_000, addOns: [], referral: { refer: false, reasons: [] }, validUntil: '2026-12-08T23:59:59+05:30', pricingVersion: 'INS-A-v1' } as never,
  addOns: [],
  agreement: 'Yes',
  status: 'Awaiting consent',
  consent: { maskedMobile: '+94 77 ••• 7123', rounds: 0, attemptsLeft: 3 },
  timeline: [],
  documents: []
});

describe('Gateway WorkHub24 mode', () => {
  it('refuses to start while the config still has TODO_FROM_REN placeholders', () => {
    const cfg = loadGatewayWh24Config();
    expect(placeholdersLeft(cfg).length).toBeGreaterThan(50);
    expect(() => new Wh24GatewayStore(rest(fakeFetch(() => ({ body: {} })).fn), cfg)).toThrow(/TODO_FROM_REN left/);
  });

  it('creates the WF-01 card and the ds_quote row, with a capital-B Bearer token', async () => {
    const cfg = filledConfig();
    const { fn, calls } = fakeFetch((c) => (c.url.includes('/datatables/') ? { body: { id: 77 } } : { body: { id: 1234 } }));
    const store = new Wh24GatewayStore(rest(fn), cfg);
    const created = await store.createRequest(sampleRequest());

    expect(created).toMatchObject({ requestNo: 'IBG-2026-01234', cardId: '1234', quoteRecordId: '77' });
    const api = calls.filter((c) => !c.url.endsWith('/api/auth/token'));
    expect(api.map((c) => `${c.method} ${c.url.replace('https://wh24.example', '')}`)).toEqual([
      'POST /api/workflows/t1/id%3Aworkflows.WF-01/cards',
      'POST /api/datatables/t1/id%3Adatastores.ds_quote/records',
      'PUT /api/workflows/t1/id%3Aworkflows.WF-01/cards/1234'
    ]);
    expect(api.every((c) => c.auth === 'Bearer tok')).toBe(true);
    expect(api[0].body).toMatchObject({ 'id:fields.WF-01.status': 'Awaiting consent', 'id:fields.WF-01.d_insurerCode': 'INSA', 'id:fields.WF-01.a_branch': 'Colombo 02' });
    expect(api[1].body).toMatchObject({ 'id:fields.ds_quote.requestNo': 'IBG-2026-01234', 'id:fields.ds_quote.premium': 240565 });
    expect(api[2].body.title).toBe('IBG-2026-01234');
  });

  it('completes a task: writes the card fields, finds the open task by exact name, posts the action and comment', async () => {
    const cfg = filledConfig();
    const request = { ...sampleRequest(), requestNo: 'IBG-2026-01234', cardId: '1234' } as GatewayRequest;
    const { fn, calls } = fakeFetch((c) => {
      if (c.url.includes('/api/view/t1/id%3Aviews.requestByNo')) return { body: [{ 'id:viewColumns.requestJson': JSON.stringify(request), 'id:viewColumns.cardId': 1234 }] };
      if (c.url.includes('/api/view/t1/id%3Aviews.taskHistory')) {
        return { body: [{ iD: '9', Task_Name: 'Binding Approval', completedDate: '2026-12-07' }, { iD: '11', Task_Name: 'Binding Approval', completedDate: null }] };
      }
      return { body: {} };
    });
    const store = new Wh24GatewayStore(rest(fn), cfg);
    await store.completeTask({ workflow: 'WF-01', ref: request.requestNo, taskName: 'Binding Approval', action: 'APPROVED', comment: 'Dilani Wickramasinghe', fields: { f_coverStart: '2026-12-10' } });

    const api = calls.filter((c) => !c.url.endsWith('/api/auth/token'));
    const task = api.find((c) => c.url.includes('/api/view/t1/id%3Aviews.taskHistory'))!;
    expect(new URL(task.url).searchParams.get('Task_Name')).toBe('Binding Approval');
    expect(new URL(task.url).searchParams.get('Card_id')).toBe('1234');
    expect(api.find((c) => c.method === 'PUT')!.body).toEqual({ 'id:fields.WF-01.f_coverStart': '2026-12-10' });
    expect(api.at(-1)).toMatchObject({ method: 'POST', url: 'https://wh24.example/api/tasks/t1/tasks/11', body: { action: 'APPROVED', comment: 'Dilani Wickramasinghe' } });
  });

  it('treats a non-JSON answer as a failure and writes audit rows to ds_audit_log', async () => {
    const cfg = filledConfig();
    const html = fakeFetch(() => ({ type: 'text/html', body: '<html>login</html>' }));
    await expect(new Wh24GatewayStore(rest(html.fn), cfg).listRequests({ kind: 'asib' })).rejects.toThrow('non-JSON');

    const ok = fakeFetch(() => ({ body: { id: 5 } }));
    await new Wh24GatewayStore(rest(ok.fn), cfg).audit({ at: 'now', who: 'Nadeesha Fernando', role: 'Partner', action: 'Created quote', record: 'IBG-2026-01234', details: 'Motor' });
    const write = ok.calls.at(-1)!;
    expect(write.url).toBe('https://wh24.example/api/datatables/t1/id%3Adatastores.ds_audit_log/records');
    expect(write.body).toMatchObject({ 'id:fields.ds_audit_log.action': 'Created quote', 'id:fields.ds_audit_log.who': 'Nadeesha Fernando' });
  });

  it('filters views by scope and drops rows outside it', async () => {
    const cfg = filledConfig();
    const mine = { ...sampleRequest(), requestNo: 'IBG-2026-00001' };
    const other = { ...sampleRequest(), requestNo: 'IBG-2026-00002', branch: 'Kandy City' };
    const { fn, calls } = fakeFetch(() => ({ body: [mine, other].map((r) => ({ 'id:viewColumns.requestJson': JSON.stringify(r) })) }));
    const rows = await new Wh24GatewayStore(rest(fn), cfg).listRequests({ kind: 'partner', partnerCode: 'FP-01', branch: 'Colombo 02' });
    expect(rows.map((r) => r.requestNo)).toEqual(['IBG-2026-00001']);
    const url = new URL(calls.at(-1)!.url);
    expect(url.searchParams.get('id:viewPlaceholders.partnerCode')).toBe('FP-01');
    expect(url.searchParams.get('id:viewPlaceholders.branch')).toBe('Colombo 02');
  });
});
