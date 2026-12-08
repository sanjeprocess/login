import { describe, expect, it, vi } from 'vitest';

import { loadGatewayWh24Config, placeholdersLeft, TODO, type GatewayWh24Config } from '../src/gateway/wh24/gatewayConfig.js';
import { Wh24Rest } from '../src/gateway/wh24/rest.js';
import { cardIdOf, Wh24GatewayStore } from '../src/gateway/wh24/wh24Store.js';
import type { GatewayRequest } from '../src/gateway/types.js';

/** The repo config with every TODO_FROM_REN replaced by a readable fake id. */
function filledConfig(): GatewayWh24Config {
  const fill = (value: unknown, path: string): unknown => {
    if (value === TODO) return `id:${path}`;
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, fill(v, path ? `${path}.${k}` : k)]));
    return value;
  };
  return fill(loadGatewayWh24Config(undefined, {}), '') as GatewayWh24Config;
}

interface Call { method: string; url: string; auth?: string; body?: any }

function fakeFetch(handler: (call: Call) => { status?: number; type?: string; body: unknown }) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit = {}) => {
    const call: Call = { method: init.method ?? 'GET', url, auth: (init.headers as Record<string, string> | undefined)?.authorization, body: init.body ? JSON.parse(String(init.body)) : undefined };
    if (!url.endsWith('/api/auth/token')) calls.push(call);
    const r = url.endsWith('/api/auth/token') ? { body: { access_token: 'tok', expires_in: 3600 } } : handler(call);
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return new Response(text, { status: r.status ?? 200, headers: { 'content-type': r.type ?? 'application/json' } });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const rest = (fetchFn: typeof fetch) => new Wh24Rest({ baseUrl: 'https://wh24.example', tenant: 't1', clientId: 'c', clientSecret: 's', grantType: 'client_credentials', fetch: fetchFn });
const path = (c: Call) => `${c.method} ${c.url.replace('https://wh24.example', '')}`;
const VIEW = (key: string) => `GET /api/view/t1/id%3Aviews.${key}`;

const sample = (over: Partial<GatewayRequest> = {}): GatewayRequest => ({
  requestNo: 'IBG-2026-01234',
  createdAt: '2026-12-08T04:00:00.000Z',
  updatedAt: '2026-12-08T04:00:00.000Z',
  createdBy: { userCode: 'FU-01', name: 'Nadeesha Fernando' },
  partnerCode: 'FP-01',
  partnerName: 'Northgate Finance PLC',
  branch: 'Colombo 02',
  partnerEmail: 'nadeesha.fernando@northgate.lk',
  partnerMobile: '+94770000001',
  insurerEmail: 'quotes@insurer-a.lk',
  bindingMethod: 'Portal',
  product: 'Motor',
  policyType: 'Individual',
  prequal: [true, true, true, true, true],
  driverAge: 34,
  claimsLast3Years: 0,
  vehicle: { category: 'Motor car', make: 'Toyota', model: 'Aqua', year: 2019, value: 8_000_000, usage: 'Private', registrationNo: 'CAB-4521', chassisNo: 'NHP10', engineNo: '1NZ' },
  customer: { name: 'Kasun Perera', nic: '199012345678', mobile: '+94774567123', address: 'Kandy' },
  finance: { reference: 'LF/1' },
  quote: { insurerCode: 'INS-A', insurerName: 'Insurer A', plan: 'COMP', planName: 'Comprehensive', final: 240565, sumInsured: 8_000_000, addOns: [], referral: { refer: false, reasons: [] }, validUntil: '2026-12-08T23:59:59+05:30', pricingVersion: 'INS-A-v1' } as never,
  addOns: [],
  agreement: 'Yes',
  status: 'Awaiting consent',
  consent: { maskedMobile: '+94 77 ••• 7123', rounds: 0, attemptsLeft: 3 },
  timeline: [],
  documents: [],
  ...over
});

/** A Requests view row: the WF-01 card fields, with its JSON and card id columns. */
const requestRow = (r: GatewayRequest) => ({ 'id:fields.WF-01.requestJson': JSON.stringify(r), 'id:viewColumns.cardId': cardIdOf(r.requestNo) });

describe('Gateway WorkHub24 mode: one view per source, filtered in the backend', () => {
  it('refuses to start while the config still has TODO_FROM_REN placeholders, and uses .env.local for the user views', () => {
    const cfg = loadGatewayWh24Config(undefined, {});
    expect(Object.keys(cfg.views).sort()).toEqual(['asibUsers', 'auditLog', 'financeUsers', 'insurerUsers', 'insurers', 'policies', 'pricingVersions', 'quotes', 'referrals', 'requests', 'taskHistory']);
    expect(placeholdersLeft(cfg).some((p) => p.startsWith('viewPlaceholders'))).toBe(false);
    expect(() => new Wh24GatewayStore(rest(fakeFetch(() => ({ body: {} })).fn), cfg)).toThrow(/TODO_FROM_REN left/);
    const fromEnv = loadGatewayWh24Config(undefined, { WH24_VIEW_FINANCE_USERS: '901', WH24_VIEW_TASKS: '902' });
    expect(fromEnv.views.financeUsers).toBe('901');
    expect(fromEnv.views.taskHistory).toBe('902');
    expect(fromEnv.views.asibUsers).toBe(TODO);
  });

  it('creates the WF-01 card and the ds_quote row, with a capital-B Bearer token', async () => {
    const { fn, calls } = fakeFetch((c) => (c.url.includes('/datatables/') ? { body: { id: 77 } } : { body: { id: 1234 } }));
    const created = await new Wh24GatewayStore(rest(fn), filledConfig()).createRequest(sample());
    expect(created).toMatchObject({ requestNo: 'IBG-2026-01234', cardId: '1234', quoteRecordId: '77' });
    expect(calls.map(path)).toEqual([
      'POST /api/workflows/t1/id%3Aworkflows.WF-01/cards',
      'POST /api/datatables/t1/id%3Adatastores.ds_quote/records',
      'PUT /api/workflows/t1/id%3Aworkflows.WF-01/cards/1234'
    ]);
    expect(calls.every((c) => c.auth === 'Bearer tok')).toBe(true);
    expect(calls[0].body).toMatchObject({
      'id:fields.WF-01.status': 'Awaiting consent',
      'id:fields.WF-01.a_branch': 'Colombo 02',
      'id:fields.WF-01.a_partnerEmail': 'nadeesha.fernando@northgate.lk',
      'id:fields.WF-01.a_partnerMobile': '+94770000001',
      'id:fields.WF-01.d_insurerEmail': 'quotes@insurer-a.lk',
      'id:fields.WF-01.d_bindingMethod': 'Portal'
    });
    const requestJson = calls[2].body['id:fields.WF-01.requestJson'];
    expect(typeof requestJson).toBe('string');
    expect(requestJson.length).toBeLessThan(2_000);
    expect(JSON.parse(requestJson)).not.toHaveProperty('vehicle');
  });

  it('warns about oversized compact JSON without logging its contents', async () => {
    const { fn, calls } = fakeFetch(() => ({ body: { id: 1234 } }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const request = sample({
        timeline: [{ key: 'event', label: 'Customer event', at: '2026-12-08T04:00:00.000Z', detail: 'Customer detail must not be logged.' }],
        documents: [{ kind: 'other', name: 'probe.txt', size: 1, url: `https://wh24.example/${'x'.repeat(2_100)}`, uploadedAt: '2026-12-08T04:00:00.000Z', uploadedBy: 'Nadeesha Fernando' }]
      });
      await new Wh24GatewayStore(rest(fn), filledConfig()).createRequest(request);
      const update = calls.find((call) => call.method === 'PUT')!;
      const json = update.body['id:fields.WF-01.requestJson'];
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/WF-01 requestJson JSON is \d+ characters/));
      expect(JSON.stringify(warn.mock.calls)).not.toContain('Customer detail must not be logged');
      expect(JSON.parse(json).timeline[0]).not.toHaveProperty('detail');
    } finally {
      warn.mockRestore();
    }
  });

  it('rebuilds missing or truncated request JSON from WF-01 mapped fields', async () => {
    const cfg = filledConfig();
    const f = cfg.fields['WF-01'];
    const mapped = (requestNo: string, requestJson?: string) => ({
      [f.requestNo]: requestNo,
      [f.status]: 'Awaiting consent',
      [f.requestJson]: requestJson,
      [f.a_partnerCode]: 'FP-01',
      [f.a_partnerName]: 'Northgate Finance PLC',
      [f.a_branch]: 'Colombo 02',
      [f.a_createdBy]: 'Nadeesha Fernando',
      [f.a_partnerEmail]: 'nadeesha.fernando@northgate.lk',
      [f.a_partnerMobile]: '+94770000001',
      [f.a_product]: 'Motor',
      [f.a_policyType]: 'Individual',
      [f.b_customerName]: 'Kasun Perera',
      [f.b_customerNic]: '199012345678',
      [f.b_customerMobile]: '+94774567123',
      [f.b_customerAddress]: 'Kandy',
      [f.c_vehicleCategory]: 'Motor car',
      [f.c_make]: 'Toyota',
      [f.c_model]: 'Aqua',
      [f.c_year]: '2019',
      [f.c_value]: '8000000',
      [f.c_usage]: 'Private',
      [f.c_registrationNo]: 'CAB-4521',
      [f.c_chassisNo]: 'NHP10',
      [f.c_engineNo]: '1NZ',
      [f.c_financeRef]: 'LF/1',
      [f.d_insurerCode]: 'INS-A',
      [f.d_insurerName]: 'Insurer A',
      [f.d_insurerEmail]: 'quotes@insurer-a.lk',
      [f.d_bindingMethod]: 'Portal',
      [f.d_plan]: 'Comprehensive',
      [f.d_premium]: '240565',
      [f.d_sumInsured]: '8000000',
      [f.d_addOns]: 'SRCC, PA',
      [f.e_agreement]: 'Yes',
      [f.e_consentRound]: '1',
      [f.f_policyPdf]: 'https://wh24.example/policy.pdf',
      [cfg.viewColumns.cardId]: requestNo.endsWith('1234') ? '1234' : '1235'
    });
    const { fn } = fakeFetch(() => ({ body: [
      mapped('IBG-2026-01234', '{"truncated":'),
      mapped('IBG-2026-01235')
    ] }));
    const store = new Wh24GatewayStore(rest(fn), cfg);
    const requests = await store.listRequests({ kind: 'asib' });

    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({
      requestNo: 'IBG-2026-01234',
      status: 'Awaiting consent',
      partnerEmail: 'nadeesha.fernando@northgate.lk',
      customer: { name: 'Kasun Perera', nic: '199012345678' },
      vehicle: { make: 'Toyota', model: 'Aqua', year: 2019, registrationNo: 'CAB-4521' },
      quote: { insurerCode: 'INS-A', insurerName: 'Insurer A', plan: 'COMP', final: 240565, sumInsured: 8000000 },
      consent: { rounds: 1 }
    });
    expect(requests[0].documents).toMatchObject([{ kind: 'policy', url: 'https://wh24.example/policy.pdf' }]);
  });

  it('rebuilds a truncated policy JSON from ds_policy and its WF-01 request', async () => {
    const cfg = filledConfig();
    const p = cfg.fields.ds_policy;
    const request = sample({
      status: 'Policy issued',
      timeline: [{ key: 'issued', label: 'Policy issued', at: '2026-12-08T05:00:00.000Z', by: 'Dilani Wickramasinghe' }]
    });
    const { fn } = fakeFetch((call) => call.url.includes('views.policies')
      ? { body: [{
          [p.policyNo]: 'A/MV/26/000101',
          [p.requestNo]: request.requestNo,
          [p.insurerCode]: 'INS-A',
          [p.partnerCode]: 'FP-01',
          [p.branch]: 'Colombo 02',
          [p.startDate]: '2026-12-10',
          [p.endDate]: '2027-12-09',
          [p.premium]: '240565',
          [p.paymentStatus]: 'Payment pending',
          [p.policyJson]: '{"cut off":',
          [cfg.viewColumns.recordId]: '88'
        }] }
      : { body: [requestRow(request)] });
    const store = new Wh24GatewayStore(rest(fn), cfg);
    const [policy] = await store.listPolicies({ kind: 'asib' });

    expect(policy).toMatchObject({
      policyNo: 'A/MV/26/000101',
      recordId: '88',
      requestNo: request.requestNo,
      insurerCode: 'INS-A',
      insurerName: 'Insurer A',
      partnerCode: 'FP-01',
      customerName: 'Kasun Perera',
      vehicle: 'Toyota Aqua',
      registrationNo: 'CAB-4521',
      planCode: 'COMP',
      premium: 240565,
      startDate: '2026-12-10',
      endDate: '2027-12-09',
      paymentDue: '2027-01-10',
      issuedBy: 'Dilani Wickramasinghe'
    });
  });

  it('rebuilds pricing version rows from ds_pricing_version fields when versionJson is missing', async () => {
    const cfg = filledConfig();
    const f = cfg.fields.ds_pricing_version;
    const { fn } = fakeFetch(() => ({ body: [{
      [f.versionId]: 'v2-id',
      [f.insurerCode]: 'INS-A',
      [f.version]: 'INS-A-v2',
      [f.status]: 'Testing',
      [f.versionJson]: '',
      [cfg.viewColumns.recordId]: '92'
    }] }));
    const store = new Wh24GatewayStore(rest(fn), cfg);
    const [version] = await store.listPricingVersions();

    expect(version).toMatchObject({
      id: 'v2-id',
      recordId: '92',
      insurerCode: 'INS-A',
      insurerName: 'INS-A',
      version: 'INS-A-v2',
      status: 'Testing',
      uploadedBy: { name: 'Unknown' },
      test: { passed: 0, failed: 0, total: 0 }
    });
  });

  it('reads one request with GET card by id, not a view', async () => {
    const r = sample();
    const { fn, calls } = fakeFetch(() => ({ body: { id: 1234, 'id:fields.WF-01.requestJson': JSON.stringify(r) } }));
    const store = new Wh24GatewayStore(rest(fn), filledConfig());
    expect(await store.getRequest('IBG-2026-01234')).toMatchObject({ requestNo: 'IBG-2026-01234', cardId: '1234' });
    expect(calls.map(path)).toEqual(['GET /api/workflows/t1/id%3Aworkflows.WF-01/cards/1234']);
    // A card whose JSON belongs to another number, or a malformed number, is not found.
    expect(await store.getRequest('IBG-2026-01235')).toBeNull();
    expect(await store.getRequest('../../x')).toBeNull();
  });

  it('loads the Requests view once (no placeholders), caches it for 30 s, and filters by scope, status and date', async () => {
    const rows = [
      sample(),
      sample({ requestNo: 'IBG-2026-01235', branch: 'Kandy City' }),
      sample({ requestNo: 'IBG-2026-01236', status: 'Binding', quote: { ...sample().quote, insurerCode: 'INS-B', insurerName: 'Insurer B' } }),
      sample({ requestNo: 'IBG-2026-01237', createdAt: '2026-11-01T04:00:00.000Z' })
    ].map(requestRow);
    let now = 0;
    const { fn, calls } = fakeFetch(() => ({ body: rows }));
    const store = new Wh24GatewayStore(rest(fn), filledConfig(), { now: () => now });
    const colombo = { kind: 'partner', partnerCode: 'FP-01', branch: 'Colombo 02' } as const;

    expect((await store.listRequests(colombo)).map((r) => r.requestNo)).toEqual(['IBG-2026-01234', 'IBG-2026-01236', 'IBG-2026-01237']);
    expect((await store.listRequests(colombo, { status: 'Binding' })).map((r) => r.requestNo)).toEqual(['IBG-2026-01236']);
    expect((await store.listRequests(colombo, { from: '2026-12-01', to: '2026-12-31' })).map((r) => r.requestNo)).toEqual(['IBG-2026-01234', 'IBG-2026-01236']);
    expect((await store.listRequests({ kind: 'insurer', insurerCode: 'INS-B' })).map((r) => r.requestNo)).toEqual(['IBG-2026-01236']);
    expect((await store.listRequests({ kind: 'insurer', insurerCode: '' }))).toEqual([]);
    expect(await store.listRequests({ kind: 'asib' }, { requestNo: 'IBG-2026-01235' })).toHaveLength(1);
    expect(calls.map(path)).toEqual([VIEW('requests')]);

    now = 29_999;
    await store.listRequests({ kind: 'asib' });
    expect(calls).toHaveLength(1);
    now = 30_000;
    await store.listRequests({ kind: 'asib' });
    expect(calls.map(path)).toEqual([VIEW('requests'), VIEW('requests')]);
  });

  it('drops the cached view after the backend writes to that workflow or datastore', async () => {
    const { fn, calls } = fakeFetch((c) => (c.method === 'GET' ? { body: c.url.includes('requests') ? [requestRow(sample())] : [] } : { body: { id: 5 } }));
    const store = new Wh24GatewayStore(rest(fn), filledConfig());
    await store.listRequests({ kind: 'asib' });
    await store.listAudit();
    await store.saveRequest({ ...sample(), cardId: '1234' });
    await store.listRequests({ kind: 'asib' });
    await store.listAudit();
    await store.audit({ at: 'now', who: 'Nadeesha Fernando', role: 'Partner', action: 'Created quote', record: 'IBG-2026-01234', details: 'Motor' });
    await store.listAudit();
    await store.listRequests({ kind: 'asib' });
    expect(calls.map(path).filter((p) => p.startsWith('GET /api/view'))).toEqual([VIEW('requests'), VIEW('auditLog'), VIEW('requests'), VIEW('auditLog')]);
    expect(calls.find((c) => c.url.includes('ds_audit_log/records'))!.body).toMatchObject({ 'id:fields.ds_audit_log.action': 'Created quote' });
  });

  it('never gives an insurer another insurer\'s quotes; a partner gets only its own requests\' quotes', async () => {
    const quoteRow = (requestNo: string, insurerCode: string) => ({
      'id:fields.ds_quote.requestNo': requestNo,
      'id:fields.ds_quote.insurerCode': insurerCode,
      'id:fields.ds_quote.premium': '240565',
      'id:fields.ds_quote.breakdownJson': '{"truncated":'
    });
    const { fn } = fakeFetch((c) => ({
      body: c.url.includes('views.quotes')
        ? [quoteRow('IBG-2026-01234', 'INS-A'), quoteRow('IBG-2026-01235', 'INS-B'), quoteRow('IBG-2026-01236', 'INS-C')]
        : [requestRow(sample()), requestRow(sample({ requestNo: 'IBG-2026-01235', branch: 'Kandy City' }))]
    }));
    const store = new Wh24GatewayStore(rest(fn), filledConfig());
    expect((await store.listQuotes({ kind: 'insurer', insurerCode: 'INS-B' })).map((q) => q.insurerCode)).toEqual(['INS-B']);
    expect(await store.listQuotes({ kind: 'insurer', insurerCode: 'INSX' })).toEqual([]);
    expect((await store.listQuotes({ kind: 'partner', partnerCode: 'FP-01', branch: 'Colombo 02' })).map((q) => q.requestNo)).toEqual(['IBG-2026-01234']);
    expect(await store.listQuotes({ kind: 'asib' })).toHaveLength(3);
  });

  it('completes a WF-03 task: card found in the Referrals view, open task in the task-history view', async () => {
    const { fn, calls } = fakeFetch((c) => {
      if (c.url.includes('views.referrals')) return { body: [{ 'id:fields.WF-03.requestNo': 'IBG-2026-01111', 'id:viewColumns.cardId': 50 }, { 'id:fields.WF-03.requestNo': 'IBG-2026-01234', 'id:viewColumns.cardId': 77 }] };
      if (c.url.includes('views.taskHistory')) return { body: [{ iD: '9', Task_Name: 'Underwriter Review', completedDate: null }] };
      return { body: {} };
    });

    await new Wh24GatewayStore(rest(fn), filledConfig()).completeTask({ workflow: 'WF-03', ref: 'IBG-2026-01234', taskName: 'Underwriter Review', action: 'DONE', comment: 'Dilani Wickramasinghe', fields: { result: 'Approved' } });
    const task = calls.find((c) => c.url.includes('views.taskHistory'))!;
    expect(new URL(task.url).searchParams.get('Card_id')).toBe('77');
    expect(new URL(task.url).searchParams.get('Task_Name')).toBe('Underwriter Review');
    expect(calls.find((c) => c.method === 'PUT')!.url).toContain('/id%3Aworkflows.WF-03/cards/77');
    expect(calls.at(-1)).toMatchObject({ url: 'https://wh24.example/api/tasks/t1/tasks/9', body: { action: 'DONE', comment: 'Dilani Wickramasinghe' } });
  });

  it('writes the first consent code before completing Awaiting Consent Send', async () => {
    const r = sample({ cardId: '1234', consent: { maskedMobile: '+94 77 ••• 7123', rounds: 1, attemptsLeft: 3 } });
    const { fn, calls } = fakeFetch((c) => c.url.includes('views.taskHistory')
      ? { body: [{ iD: '9', Task_Name: 'Awaiting Consent Send', completedDate: null }] }
      : { body: {} });
    const store = new Wh24GatewayStore(rest(fn), filledConfig());
    await store.writeConsentCode(r, '246810');
    await store.completeInitialConsentSend(r, 'Nadeesha Fernando');

    expect(calls.map((c) => c.method)).toEqual(['PUT', 'GET', 'POST']);
    expect(calls[0].body).toMatchObject({
      'id:fields.WF-01.e_consentCode': '246810',
      'id:fields.WF-01.e_consentRound': 1
    });
    expect(new URL(calls[1].url).searchParams.get('Task_Name')).toBe('Awaiting Consent Send');
    expect(calls[2]).toMatchObject({ url: 'https://wh24.example/api/tasks/t1/tasks/9', body: { action: 'DONE', comment: 'Nadeesha Fernando' } });
  });

  it('treats a non-JSON answer as a failure and does not cache it', async () => {
    let html = true;
    const { fn } = fakeFetch(() => (html ? { type: 'text/html', body: '<html>login</html>' } : { body: [] }));
    const store = new Wh24GatewayStore(rest(fn), filledConfig());
    await expect(store.listRequests({ kind: 'asib' })).rejects.toThrow('non-JSON');
    html = false;
    await expect(store.listRequests({ kind: 'asib' })).resolves.toEqual([]);
  });

  it('reads insurer settings from the Insurers view and writes changes to ds_insurer', async () => {
    const { fn, calls } = fakeFetch((c) => (c.method === 'GET'
      ? { body: [{ 'id:fields.ds_insurer.code': 'INS-B', 'id:fields.ds_insurer.name': 'Insurer B', 'id:fields.ds_insurer.active': 'Yes', 'id:fields.ds_insurer.pricingMethod': 'API', 'id:fields.ds_insurer.bindingMethod': 'Portal', 'id:fields.ds_insurer.contactEmail': 'quotes@insurer-b.lk', 'id:viewColumns.recordId': 12 }] }
      : { body: {} }));
    const store = new Wh24GatewayStore(rest(fn), filledConfig());
    expect(await store.loadInsurers()).toEqual({ 'INS-B': { name: 'Insurer B', active: true, pricingMethod: 'API', bindingMethod: 'Portal', contactEmail: 'quotes@insurer-b.lk', quoteApiUrl: '', acceptReferrals: false } });
    await store.saveInsurer('INS-B', { pricingMethod: 'Macro' });
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', url: 'https://wh24.example/api/datatables/t1/id%3Adatastores.ds_insurer/records/12', body: { 'id:fields.ds_insurer.pricingMethod': 'Macro' } });
    await store.loadInsurers();
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2);
  });
});
