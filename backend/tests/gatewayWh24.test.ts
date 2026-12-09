import { describe, expect, it, vi } from 'vitest';

import { checkGatewayConfig, loadGatewayWh24Config, placeholdersLeft, TODO, type GatewayWh24Config } from '../src/gateway/wh24/gatewayConfig.js';
import { Wh24Rest } from '../src/gateway/wh24/rest.js';
import { cardIdOf, sameCardValue, utcDateTime, Wh24GatewayStore } from '../src/gateway/wh24/wh24Store.js';
import type { GatewayRequest } from '../src/gateway/types.js';

/** Columns of the system Tasks History view: their real names, as WorkHub24 returns them. */
const REAL_COLUMNS = new Set(['viewColumns.taskId', 'viewColumns.taskCardId', 'viewColumns.taskCompletedDate', 'viewColumns.taskStatus']);

/**
 * The repo config with every ID and key replaced by a readable fake id ("id:<path>"), so the tests do not
 * depend on the real WorkHub24 keys. Task names and the task-history columns keep their real values.
 */
function filledConfig(): GatewayWh24Config {
  const fill = (value: unknown, path: string): unknown => {
    if (typeof value === 'string' && !path.startsWith('tasks.') && !path.startsWith('_') && !REAL_COLUMNS.has(path)) return `id:${path}`;
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, fill(v, path ? `${path}.${k}` : k)]));
    return value;
  };
  // Most tests check the JSON content of datastore rows: allow it here; the live cap has its own test.
  return { ...(fill(loadGatewayWh24Config(undefined, {}), '') as GatewayWh24Config), datastoreJsonMax: 4_000 };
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
  partnerName: 'Bank of Ceylon',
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
  quote: { insurerCode: 'INS-A', insurerName: 'Fairfirst Insurance', plan: 'COMP', planName: 'Comprehensive', final: 240565, sumInsured: 8_000_000, addOns: [], referral: { refer: false, reasons: [] }, validUntil: '2026-12-08T23:59:59+05:30', pricingVersion: 'INS-A-v1' } as never,
  addOns: [],
  agreement: 'Yes',
  status: 'Awaiting consent',
  consent: { maskedMobile: '+94 77 ••• 7123', rounds: 0, attemptsLeft: 3 },
  timeline: [],
  documents: [],
  ...over
});

/** A requests view row: the ds_request fields, with datastore record ID. */
const requestRow = (r: GatewayRequest) => ({
  'id:fields.ds_request.requestNo': r.requestNo,
  'id:fields.ds_request.cardId': r.cardId ?? cardIdOf(r.requestNo),
  'id:fields.ds_request.status': r.status,
  'id:fields.ds_request.partnerCode': r.partnerCode,
  'id:fields.ds_request.branch': r.branch,
  'id:fields.ds_request.insurerCode': r.quote.insurerCode,
  'id:fields.ds_request.customerName': r.customer.name,
  'id:fields.ds_request.vehicleSummary': `${r.vehicle.make} ${r.vehicle.model} ${r.vehicle.year}`,
  'id:fields.ds_request.plan': r.quote.planName,
  'id:fields.ds_request.premium': r.referral?.revisedPremium ?? r.quote.final,
  'id:fields.ds_request.createdAt': r.createdAt,
  'id:fields.ds_request.updatedAt': r.updatedAt,
  'id:fields.ds_request.referralCardId': r.referralCardId ?? '',
  'id:fields.ds_request.requestJson': JSON.stringify(r),
  'id:viewColumns.recordId': r.requestRecordId ?? '400'
});

describe('Gateway WorkHub24 mode: one view per source, filtered in the backend', () => {
  it('refuses to start while the config still has TODO_FROM_REN placeholders, and uses .env.local for the user views', () => {
    const cfg = loadGatewayWh24Config(undefined, {});
    expect(Object.keys(cfg.views).sort()).toEqual(['asibUsers', 'auditLog', 'financeUsers', 'insurerUsers', 'insurers', 'openTasks', 'policies', 'pricingVersions', 'quotes', 'requests', 'taskHistory']);
    expect(placeholdersLeft(cfg).some((p) => p.startsWith('viewPlaceholders'))).toBe(false);
    expect(() => new Wh24GatewayStore(rest(fakeFetch(() => ({ body: {} })).fn), cfg)).toThrow(/TODO_FROM_REN left/);
    const fromEnv = loadGatewayWh24Config(undefined, { WH24_VIEW_FINANCE_USERS: '901', WH24_VIEW_TASKS: '902' });
    expect(fromEnv.views.financeUsers).toBe('901');
    expect(fromEnv.views.taskHistory).toBe('902');
    // asibUsers is filled in the config itself; .env.local only fills views still at TODO_FROM_REN.
    expect(fromEnv.views.asibUsers).toBe(cfg.views.asibUsers);
    expect(fromEnv.views.insurers).toBe(TODO);
  });

  it('creates the WF-01 card, ds_request mirror and ds_quote row, with a capital-B Bearer token', async () => {
    const { fn, calls } = fakeFetch((c) => (c.url.includes('ds_request') ? { body: { id: 78 } } : c.url.includes('ds_quote') ? { body: { id: 77 } } : { body: { id: 1234 } }));
    const created = await new Wh24GatewayStore(rest(fn), filledConfig()).createRequest(sample());
    expect(created).toMatchObject({ requestNo: 'IBG-2026-01234', cardId: '1234', requestRecordId: '78', quoteRecordId: '77' });
    expect(calls.map(path)).toEqual([
      'POST /api/workflows/t1/id%3Aworkflows.WF-01/cards',
      'POST /api/datatables/t1/id%3Adatastores.ds_request/records',
      'POST /api/datatables/t1/id%3Adatastores.ds_quote/records',
      'PUT /api/datatables/t1/id%3Adatastores.ds_request/records/78',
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
    const requestJson = calls[4].body['id:fields.WF-01.requestJson'];
    expect(typeof requestJson).toBe('string');
    expect(requestJson.length).toBeLessThan(2_000);
    expect(JSON.parse(requestJson)).toHaveProperty('vehicle');
    expect(calls[1].body['id:fields.ds_request.requestJson'].length).toBeLessThan(2_000);
  });

  it("keeps a typical request's requestJson compact and under 2,000 characters", async () => {
    const addOnPrices = [
      { code: 'SRCC', name: 'Strike, riot and civil commotion', amount: 4_000, withTaxes: 4_720 },
      { code: 'PA', name: 'Personal accident for driver and passengers', amount: 2_500, withTaxes: 2_950 },
      { code: 'FLOOD', name: 'Flood, cyclone and natural perils', amount: 6_000, withTaxes: 7_080 }
    ];
    const typical = sample({
      customer: { name: 'Kasun Perera', nic: '199012345678', mobile: '+94774567123', email: 'kasun.perera@example.lk', address: '12 Temple Road, Kandy' },
      finance: { reference: 'LF/2026/004512', facilityAmount: 6_400_000 },
      addOns: ['SRCC', 'PA'] as never,
      quote: {
        insurerCode: 'INS-A', insurerName: 'Fairfirst Insurance', plan: 'COMP', planName: 'Comprehensive',
        base: 200_000, loadings: { commercialUse: 0, vehicleAge: 4_000, youngDriver: 0, claims: 0 }, minimumTopUp: 0,
        addOns: addOnPrices.slice(0, 2), addOnTotal: 6_500, net: 210_500, policyFee: 500, vat: 27_000, sscl: 2_565,
        roadSafetyLevy: 0, taxes: 29_565, final: 240_565, addOnPrices,
        referral: { refer: false, reasons: [] }, vehicleAge: 7, validUntil: '2026-12-08T23:59:59+05:30',
        pricingVersion: 'INS-A-v1', sumInsured: 8_000_000, excess: 25_000, pricingMethod: 'Macro',
        exclusions: ['Wear and tear, mechanical or electrical breakdown', 'Driving under the influence of alcohol or drugs', 'Use outside Sri Lanka', 'Racing, pace-making or speed testing']
      } as never,
      consent: { maskedMobile: '+94 77 ••• 7123', rounds: 1, attemptsLeft: 3, sentAt: '2026-12-08T04:05:00.000Z' },
      timeline: [
        { key: 'created', label: 'Quote created', at: '2026-12-08T04:00:00.000Z', by: 'Nadeesha Fernando', detail: 'Comprehensive quote from Fairfirst Insurance for a 2019 Toyota Aqua with SRCC and PA add-ons.' },
        { key: 'submitted', label: 'Submitted', at: '2026-12-08T04:04:00.000Z', by: 'Nadeesha Fernando', detail: 'Customer agreed to the quoted premium and terms.' },
        { key: 'consent', label: 'Consent code sent', at: '2026-12-08T04:05:00.000Z', by: 'Nadeesha Fernando', detail: 'Code sent by SMS to the customer mobile on file.' }
      ] as never
    });
    const { fn, calls } = fakeFetch((c) => ({ body: { id: c.url.includes('datatables') ? 78 : 1234 } }));
    await new Wh24GatewayStore(rest(fn), filledConfig()).createRequest(typical);
    const json = calls.find((c) => c.method === 'PUT' && c.url.includes('ds_request'))!.body['id:fields.ds_request.requestJson'] as string;
    expect(json.length).toBeLessThan(2_000);
    expect(json).not.toMatch(/\s{2}|\n/);
    const parsed = JSON.parse(json);
    expect(parsed.quote).not.toHaveProperty('exclusions');
    expect(parsed.quote).not.toHaveProperty('addOnPrices');
    expect(parsed).not.toHaveProperty('insurerEmail');
    expect(parsed.quote.addOns[0]).not.toHaveProperty('name');
    expect(parsed.timeline.every((event: object) => !('detail' in event))).toBe(true);
  });

  it('warns about oversized compact JSON without logging its contents', async () => {
    const { fn, calls } = fakeFetch(() => ({ body: { id: 1234 } }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const request = sample({
        timeline: [{ key: 'event', label: 'Customer event', at: '2026-12-08T04:00:00.000Z', detail: 'Customer detail must not be logged.' }],
        documents: [{ kind: 'other', name: 'probe.txt', size: 1, url: `https://wh24.example/${'x'.repeat(4_100)}`, uploadedAt: '2026-12-08T04:00:00.000Z', uploadedBy: 'Nadeesha Fernando' }]
      });
      await new Wh24GatewayStore(rest(fn), filledConfig()).createRequest(request);
      const store = new Wh24GatewayStore(rest(fn), filledConfig());
      await store.createRequest({ ...request, customer: { ...request.customer, name: 'Second' } });
      const update = calls.filter((call) => call.method === 'PUT' && call.url.includes('WF-01')).at(-1)!;
      // Over datastoreJsonMax: left out of the card, kept by the backend, and only the length is logged.
      expect(update.body).not.toHaveProperty('id:fields.WF-01.requestJson');
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/requestJson: \d+ characters is over 4000; kept by the backend only/));
      expect(JSON.stringify(warn.mock.calls)).not.toContain('Customer detail must not be logged');
      const kept = JSON.parse(store.sidecar.get('request', 'IBG-2026-01234')!);
      expect(kept.timeline[0]).not.toHaveProperty('detail');
    } finally {
      warn.mockRestore();
    }
  });

  it('rebuilds missing or truncated request JSON from ds_request mapped fields', async () => {
    const cfg = filledConfig();
    const f = cfg.fields.ds_request;
    const mapped = (requestNo: string, requestJson?: string) => ({
      [f.requestNo]: requestNo,
      [f.status]: 'Awaiting consent',
      [f.cardId]: '1234',
      [f.partnerCode]: 'FP-01',
      [f.branch]: 'Colombo 02',
      [f.insurerCode]: 'INS-A',
      [f.customerName]: 'Kasun Perera',
      [f.vehicleSummary]: 'Toyota Aqua 2019',
      [f.plan]: 'Comprehensive',
      [f.premium]: '240565',
      [f.createdAt]: '2026-12-08T04:00:00.000Z',
      [f.updatedAt]: '2026-12-08T04:00:00.000Z',
      [f.referralCardId]: '',
      [f.requestJson]: requestJson,
      [cfg.viewColumns.recordId]: requestNo.endsWith('1234') ? '1234' : '1235'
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
      requestRecordId: '1234',
      cardId: '1234',
      partnerCode: 'FP-01',
      branch: 'Colombo 02',
      customer: { name: 'Kasun Perera' },
      vehicle: { make: 'Toyota', model: 'Aqua', year: 2019 },
      quote: { insurerCode: 'INS-A', plan: 'COMP', final: 240565 }
    });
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
          // WorkHub24's paymentStatus dropdown says Pending.
          [p.paymentStatus]: 'Pending',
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
      insurerName: 'Fairfirst Insurance',
      partnerCode: 'FP-01',
      customerName: 'Kasun Perera',
      vehicle: 'Toyota Aqua',
      registrationNo: 'CAB-4521',
      planCode: 'COMP',
      premium: 240565,
      startDate: '2026-12-10',
      endDate: '2027-12-09',
      paymentDue: '2027-01-10',
      paymentStatus: 'Payment pending',
      issuedBy: 'Dilani Wickramasinghe',
      // No policyStatus column value yet: a policy reads as Active, issued, with no changes.
      policyStatus: 'Active',
      updateSource: 'Issued',
      lastUpdatedBy: 'Dilani Wickramasinghe',
      history: []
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
    const cfg = filledConfig();
    const { fn, calls } = fakeFetch((call) => call.url.includes('/api/view/')
      ? { body: [requestRow(r)] }
      : { body: { id: 1234, 'id:fields.WF-01.requestJson': JSON.stringify(r) } });
    const store = new Wh24GatewayStore(rest(fn), cfg);
    expect(await store.getRequest('IBG-2026-01234')).toMatchObject({ requestNo: 'IBG-2026-01234', cardId: '1234' });
    expect(calls.map(path)).toEqual([VIEW('requests'), 'GET /api/workflows/t1/id%3Aworkflows.WF-01/cards/1234']);
    // A card whose JSON belongs to another number, or a malformed number, is not found.
    expect(await store.getRequest('IBG-2026-01235')).toBeNull();
    expect(await store.getRequest('../../x')).toBeNull();
  });

  it('loads the Requests view once (no placeholders), caches it for 30 s, and filters by scope, status and date', async () => {
    const rows = [
      sample(),
      sample({ requestNo: 'IBG-2026-01235', branch: 'Kandy City' }),
      sample({ requestNo: 'IBG-2026-01236', status: 'Binding', quote: { ...sample().quote, insurerCode: 'INS-B', insurerName: 'Orient Insurance' } }),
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
    const { fn, calls } = fakeFetch((c) => (c.method === 'GET' ? { body: c.url.includes('/cards/') ? {} : c.url.includes('requests') ? [requestRow(sample())] : [] } : { body: { id: 5 } }));
    const store = new Wh24GatewayStore(rest(fn), filledConfig());
    await store.listRequests({ kind: 'asib' });
    await store.listAudit();
    await store.saveRequest({ ...sample(), cardId: '1234', requestRecordId: '400' });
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

  it('finds and caches a WF-03 card from open task history before completing its task', async () => {
    const cfg = filledConfig();
    const request = { ...sample(), cardId: '1234', requestRecordId: '400' };
    const { fn, calls } = fakeFetch((c) => {
      if (c.url.includes('views.requests')) return { body: [requestRow(request)] };
      if (c.url.includes('views.openTasks')) return { body: [{ iD: '8', cardId: '77', completedDate: null, status: 'NEW' }] };
      if (c.url.includes('/cards/77')) return { body: { 'id:fields.WF-03.requestNo': 'IBG-2026-01234' } };
      if (c.url.includes('views.taskHistory')) return { body: [{ iD: '9', Task_Name: 'Underwriter Review', completedDate: null }] };
      return { body: {} };
    });

    await new Wh24GatewayStore(rest(fn), cfg).completeTask({ workflow: 'WF-03', ref: 'IBG-2026-01234', taskName: 'Underwriter Review', action: 'DONE', comment: 'Dilani Wickramasinghe', fields: { result: 'Approved' } });
    const openTasks = calls.find((c) => c.url.includes('views.openTasks'))!;
    expect(new URL(openTasks.url).searchParams.get('Workflow_Id')).toBe('id:workflows.WF-03');
    expect(new URL(openTasks.url).searchParams.get('Task_Name')).toBe('Underwriter Review');
    const task = calls.find((c) => c.url.includes('views.taskHistory'))!;
    expect(new URL(task.url).searchParams.get('Card_id')).toBe('77');
    expect(new URL(task.url).searchParams.get('Task_Name')).toBe('Underwriter Review');
    expect(calls.map(path).filter((p) => p.startsWith('GET /api/workflows'))).toEqual(['GET /api/workflows/t1/id%3Aworkflows.WF-03/cards/77']);
    expect(calls.find((c) => c.method === 'PUT' && c.url.includes('WF-03'))!.url).toContain('/id%3Aworkflows.WF-03/cards/77');
    expect(calls.find((c) => c.method === 'PUT' && c.url.includes('ds_request'))!.body['id:fields.ds_request.referralCardId']).toBe('77');
    expect(calls.at(-1)).toMatchObject({ url: 'https://wh24.example/api/tasks/t1/tasks/9', body: { action: 'DONE', comment: 'Dilani Wickramasinghe' } });
  });

  it('uses the referralCardId stored in ds_request without querying openTasks again', async () => {
    const request = { ...sample(), cardId: '1234', requestRecordId: '400', referralCardId: '77' };
    const { fn, calls } = fakeFetch((c) => {
      if (c.url.includes('views.requests')) return { body: [requestRow(request)] };
      if (c.url.includes('views.taskHistory')) return { body: [{ iD: '9', Task_Name: 'Underwriter Review', completedDate: null }] };
      return { body: {} };
    });
    await new Wh24GatewayStore(rest(fn), filledConfig()).completeTask({ workflow: 'WF-03', ref: 'IBG-2026-01234', taskName: 'Underwriter Review', action: 'DONE', comment: 'Dilani Wickramasinghe', fields: {} });
    expect(calls.some((c) => c.url.includes('views.openTasks'))).toBe(false);
    expect(new URL(calls.find((c) => c.url.includes('views.taskHistory'))!.url).searchParams.get('Card_id')).toBe('77');
  });

  it('writes the first consent code before completing Awaiting Consent Send', async () => {
    const r = sample({ cardId: '1234', requestRecordId: '400', consent: { maskedMobile: '+94 77 ••• 7123', rounds: 1, attemptsLeft: 3 } });
    const { fn, calls } = fakeFetch((c) => c.url.includes('views.taskHistory')
      ? { body: [{ iD: '9', Task_Name: 'Awaiting Consent Send', completedDate: null }] }
      : { body: {} });
    const store = new Wh24GatewayStore(rest(fn), filledConfig());
    await store.writeConsentCode(r, '246810');
    await store.completeInitialConsentSend(r, 'Nadeesha Fernando');

    expect(calls.map((c) => c.method)).toEqual(['PUT', 'PUT', 'GET', 'POST']);
    expect(calls[0].body).toMatchObject({
      'id:fields.WF-01.e_consentCode': '246810',
      'id:fields.WF-01.e_consentRound': 1
    });
    expect(new URL(calls[2].url).searchParams.get('Task_Name')).toBe('Awaiting Consent Send');
    expect(calls[3]).toMatchObject({ url: 'https://wh24.example/api/tasks/t1/tasks/9', body: { action: 'DONE', comment: 'Nadeesha Fernando' } });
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
      ? { body: [{ 'id:fields.ds_insurer.code': 'INS-B', 'id:fields.ds_insurer.name': 'Orient Insurance', 'id:fields.ds_insurer.active': 'Yes', 'id:fields.ds_insurer.pricingMethod': 'API', 'id:fields.ds_insurer.bindingMethod': 'Portal', 'id:fields.ds_insurer.contactEmail': 'quotes@insurer-b.lk', 'id:viewColumns.recordId': 12 }] }
      : { body: {} }));
    const store = new Wh24GatewayStore(rest(fn), filledConfig());
    // partnerCommissionPct is empty in the row: the gateway-insurers.json rate is kept (no key).
    expect(await store.loadInsurers()).toEqual({ 'INS-B': { name: 'Orient Insurance', active: true, pricingMethod: 'API', bindingMethod: 'Portal', contactEmail: 'quotes@insurer-b.lk', quoteApiUrl: '', acceptReferrals: false } });
    await store.saveInsurer('INS-B', { pricingMethod: 'Macro' });
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', url: 'https://wh24.example/api/datatables/t1/id%3Adatastores.ds_insurer/records/12', body: { 'id:fields.ds_insurer.pricingMethod': 'Macro' } });
    await store.loadInsurers();
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2);
  });
  it('completes Binding Approval as an Input task: result and cover note on the card first, then DONE', async () => {
    const { fn, calls } = fakeFetch((c) => c.url.includes('views.taskHistory')
      ? { body: [{ iD: '9', Task_Name: 'Binding Approval', completedDate: null }] }
      : { body: {} });
    await new Wh24GatewayStore(rest(fn), filledConfig()).completeTask({
      workflow: 'WF-01', ref: 'IBG-2026-01234', taskName: 'Binding Approval', action: 'DONE', comment: 'Dilani Wickramasinghe',
      fields: { f_coverStart: '2026-12-10', f_bindingResult: 'Approved', g_coverNoteNo: 'CN-IBG-2026-01234', g_coverNoteUrl: 'http://localhost:4000/api/cover-notes/x.pdf?sig=y', g_coverNoteAt: '2026-12-08T04:00:00.000Z' }
    });
    expect(calls.map((c) => c.method)).toEqual(['PUT', 'GET', 'POST']);
    expect(calls[0].body).toMatchObject({ 'id:fields.WF-01.f_bindingResult': 'Approved', 'id:fields.WF-01.g_coverNoteNo': 'CN-IBG-2026-01234', 'id:fields.WF-01.g_coverNoteUrl': 'http://localhost:4000/api/cover-notes/x.pdf?sig=y' });
    expect(calls[2]).toMatchObject({ url: 'https://wh24.example/api/tasks/t1/tasks/9', body: { action: 'DONE', comment: 'Dilani Wickramasinghe' } });
  });

  it('mirrors the cover note and document checklist to WF-01 and ds_request, and reads them back', async () => {
    const r = sample({
      cardId: '1234', requestRecordId: '400', status: 'Documents pending',
      createdBy: { userCode: 'FU-01', name: 'Nadeesha Fernando', epfNo: 'BOC-10482' },
      coverNote: { no: 'CN-IBG-2026-01234', url: 'http://localhost:4000/api/cover-notes/CN-IBG-2026-01234.pdf?sig=abc', at: '2026-12-08T04:05:00.000Z' },
      documentsStatus: { photos: 'Received', valuation: 'Pending', proposal: 'Pending', updatedBy: 'Shehani Wickramasinghe', updatedAt: '2026-12-08T05:00:00.000Z' }
    });
    const { fn, calls } = fakeFetch(() => ({ body: {} }));
    await new Wh24GatewayStore(rest(fn), filledConfig()).saveRequest(r);
    const card = calls.find((c) => c.method === 'PUT' && c.url.includes('WF-01/cards/1234'))!.body;
    expect(card).toMatchObject({
      'id:fields.WF-01.status': 'Documents pending', 'id:fields.WF-01.a_createdByEpf': 'BOC-10482',
      'id:fields.WF-01.g_coverNoteNo': 'CN-IBG-2026-01234', 'id:fields.WF-01.g_docPhotos': 'Received', 'id:fields.WF-01.g_docValuation': 'Pending', 'id:fields.WF-01.g_docsUpdatedBy': 'Shehani Wickramasinghe'
    });
    const mirror = calls.find((c) => c.url.includes('ds_request/records/400'))!.body;
    expect(mirror).toMatchObject({ 'id:fields.ds_request.status': 'Documents pending', 'id:fields.ds_request.coverNoteNo': 'CN-IBG-2026-01234', 'id:fields.ds_request.coverNoteAt': '2026-12-08T04:05:00.000Z', 'id:fields.ds_request.docPhotos': 'Received', 'id:fields.ds_request.docProposal': 'Pending' });

    const row = { ...requestRow(r), 'id:fields.ds_request.coverNoteNo': 'CN-IBG-2026-01234', 'id:fields.ds_request.coverNoteAt': '2026-12-08T04:05:00.000Z', 'id:fields.ds_request.docPhotos': 'Received', 'id:fields.ds_request.docValuation': 'Received', 'id:fields.ds_request.docProposal': 'Pending' };
    const read = new Wh24GatewayStore(rest(fakeFetch(() => ({ body: [row] })).fn), filledConfig());
    const [listed] = await read.listRequests({ kind: 'asib' }, { status: 'Documents pending' });
    expect(listed).toMatchObject({ status: 'Documents pending', coverNote: { no: 'CN-IBG-2026-01234', url: r.coverNote!.url }, documentsStatus: { photos: 'Received', valuation: 'Received', proposal: 'Pending' }, createdBy: { epfNo: 'BOC-10482' } });
  });

  it('reads stored usage "Business" as Hiring', async () => {
    const old = sample();
    (old.vehicle as { usage: string }).usage = 'Business';
    const { fn } = fakeFetch(() => ({ body: [requestRow(old)] }));
    const [r] = await new Wh24GatewayStore(rest(fn), filledConfig()).listRequests({ kind: 'asib' });
    expect(r!.vehicle.usage).toBe('Hiring');
  });

  it('reads partnerCommissionPct from ds_insurer as a number when it is filled in', async () => {
    const { fn } = fakeFetch(() => ({ body: [
      { 'id:fields.ds_insurer.code': 'INS-A', 'id:fields.ds_insurer.name': 'Fairfirst Insurance', 'id:fields.ds_insurer.active': 'Yes', 'id:fields.ds_insurer.partnerCommissionPct': '11.5' },
      { 'id:fields.ds_insurer.code': 'INS-C', 'id:fields.ds_insurer.name': 'HNB General', 'id:fields.ds_insurer.active': 'Yes', 'id:fields.ds_insurer.partnerCommissionPct': '  ' }
    ] }));
    const rows = await new Wh24GatewayStore(rest(fn), filledConfig()).loadInsurers();
    expect(rows!['INS-A']!.partnerCommissionPct).toBe(11.5);
    expect(rows!['INS-C']).not.toHaveProperty('partnerCommissionPct');
  });

  it('referral result: writes referralResult and the loaded premium on WF-01, then waits for "Awaiting Referral Decision" to open', async () => {
    let lookups = 0;
    const { fn, calls } = fakeFetch((c) => {
      if (!c.url.includes('views.taskHistory')) return { body: {} };
      lookups += 1;
      // WF-01 reaches the task only after the WF-03 sub-workflow ends: not open on the first two lookups.
      return { body: lookups < 3 ? [] : [{ iD: '31', Task_Name: 'Awaiting Referral Decision', completedDate: null }] };
    });
    await new Wh24GatewayStore(rest(fn), filledConfig(), { taskRetryMs: 1 }).completeTask({
      workflow: 'WF-01', ref: 'IBG-2026-01234', taskName: 'Awaiting Referral Decision', action: 'DONE', comment: 'Dilani Wickramasinghe',
      fields: { referralResult: 'Approved with loading', d_premium: 276_649.75 }, waitMs: 8_000
    });
    expect(calls.map((c) => c.method)).toEqual(['PUT', 'GET', 'GET', 'GET', 'POST']);
    expect(calls[0]).toMatchObject({ url: 'https://wh24.example/api/workflows/t1/id%3Aworkflows.WF-01/cards/1234', body: { 'id:fields.WF-01.referralResult': 'Approved with loading', 'id:fields.WF-01.d_premium': 276_649.75 } });
    expect(new URL(calls[1].url).searchParams.get('Task_Name')).toBe('Awaiting Referral Decision');
    expect(calls.at(-1)).toMatchObject({ url: 'https://wh24.example/api/tasks/t1/tasks/31', body: { action: 'DONE', comment: 'Dilani Wickramasinghe' } });
  });

  it('referral result: gives up with PENDING when the task does not open within waitMs', async () => {
    let t = 0;
    const { fn, calls } = fakeFetch((c) => ({ body: c.url.includes('views.taskHistory') ? [] : {} }));
    const store = new Wh24GatewayStore(rest(fn), filledConfig(), { taskRetryMs: 0, now: () => (t += 1_000) });
    await expect(store.completeTask({ workflow: 'WF-01', ref: 'IBG-2026-01234', taskName: 'Awaiting Referral Decision', action: 'DONE', comment: 'x', fields: { referralResult: 'Declined' }, waitMs: 8_000 }))
      .rejects.toMatchObject({ code: 'PENDING' });
    // Field write, then lookups until 8 s have passed; never a task completion.
    expect(calls.filter((c) => c.url.includes('views.taskHistory')).length).toBeGreaterThan(1);
    expect(calls.filter((c) => c.url.includes('views.taskHistory')).length).toBeLessThanOrEqual(9);
    expect(calls.some((c) => c.url.includes('/api/tasks/'))).toBe(false);
  });

  it('maps backend values to the WorkHub24 dropdown options (payment status, test result)', async () => {
    const { fn, calls } = fakeFetch(() => ({ body: { id: 5 } }));
    const store = new Wh24GatewayStore(rest(fn), filledConfig());
    const policy = {
      policyNo: 'A/MV/26/000101', requestNo: 'IBG-2026-01234', insurerCode: 'INS-A', insurerName: 'Fairfirst Insurance', partnerCode: 'FP-01', partnerName: 'Bank of Ceylon', branch: 'Colombo 02',
      customerName: 'Kasun Perera', vehicle: 'Toyota Aqua', registrationNo: 'CAB-4521', plan: 'Comprehensive', planCode: 'COMP', premium: 240_565, sumInsured: 8_000_000, excess: 25_000, addOns: [],
      startDate: '2026-12-10', endDate: '2027-12-09', paymentStatus: 'Payment pending', paymentDue: '2027-01-10', documents: [], issuedAt: '2026-12-08T05:00:00.000Z', issuedBy: 'Dilani Wickramasinghe',
      policyStatus: 'Active', lastUpdatedAt: '2026-12-08T05:00:00.000Z', lastUpdatedBy: 'Dilani Wickramasinghe', updateSource: 'Issued', history: []
    } as const;
    await store.createPolicy({ ...policy, documents: [], addOns: [], history: [] });
    expect(calls[0].body).toMatchObject({ 'id:fields.ds_policy.paymentStatus': 'Pending', 'id:fields.ds_policy.policyStatus': 'Active', 'id:fields.ds_policy.updateSource': 'Issued', 'id:fields.ds_policy.lastUpdatedBy': 'Dilani Wickramasinghe' });

    const version = { id: 'v1', insurerCode: 'INS-A', insurerName: 'Fairfirst Insurance', version: 'INS-A-v1', fileName: 'a.xlsx', uploadedBy: { userCode: 'AU-01', name: 'A' }, uploadedAt: '2026-12-08T05:00:00.000Z', status: 'Testing' as const };
    await store.createPricingVersion({ ...version, test: { passed: 12, failed: 0, total: 12, largestChange: '', cases: [] } });
    await store.createPricingVersion({ ...version, test: { passed: 11, failed: 1, total: 12, largestChange: '', cases: [] } });
    const cards = calls.filter((c) => c.method === 'POST' && c.url.includes('WF-04'));
    expect(cards.map((c) => c.body['id:fields.WF-04.testResult'])).toEqual(['Passed', 'Failed']);
  });

  it('saves a policy update to its ds_policy row with the history in policyJson', async () => {
    const { fn, calls } = fakeFetch(() => ({ body: {} }));
    const history = [{ at: '2026-12-20T05:00:00.000Z', by: 'Dilani Wickramasinghe', source: 'Portal' as const, change: 'Endorsement' as const, fromStatus: 'Active' as const, toStatus: 'Endorsed' as const, startDate: '2026-12-10', endDate: '2027-12-09', premium: 250_000, note: 'Added driver', documentUrl: 'http://x/e.pdf' }];
    await new Wh24GatewayStore(rest(fn), filledConfig()).savePolicy({
      policyNo: 'P1', recordId: '88', requestNo: 'IBG-2026-01234', insurerCode: 'INS-A', insurerName: 'Fairfirst Insurance', partnerCode: 'FP-01', partnerName: 'Bank of Ceylon', branch: 'Colombo 02',
      customerName: 'Kasun Perera', vehicle: 'Toyota Aqua', registrationNo: 'CAB-4521', plan: 'Comprehensive', planCode: 'COMP', premium: 250_000, sumInsured: 8_000_000, excess: 25_000, addOns: [],
      startDate: '2026-12-10', endDate: '2027-12-09', paymentStatus: 'Paid', paymentDue: '2027-01-10', documents: [], issuedAt: '2026-12-08T05:00:00.000Z', issuedBy: 'Dilani Wickramasinghe',
      policyStatus: 'Endorsed', lastUpdatedAt: '2026-12-20T05:00:00.000Z', lastUpdatedBy: 'Dilani Wickramasinghe', updateSource: 'Portal', history
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'PUT', url: 'https://wh24.example/api/datatables/t1/id%3Adatastores.ds_policy/records/88' });
    expect(calls[0].body).toMatchObject({ 'id:fields.ds_policy.premium': 250_000, 'id:fields.ds_policy.policyStatus': 'Endorsed', 'id:fields.ds_policy.updateSource': 'Portal', 'id:fields.ds_policy.lastUpdatedAt': '2026-12-20T05:00:00.000Z', 'id:fields.ds_policy.paymentStatus': 'Paid' });
    expect(JSON.parse(calls[0].body['id:fields.ds_policy.policyJson']).history).toEqual(history);
  });

  it('dry config check: lists the placeholders left and flags missing, empty or non-string keys', () => {
    const cfg = loadGatewayWh24Config(undefined, {});
    const check = checkGatewayConfig(cfg);
    expect(check.invalid).toEqual([]);
    // Only the views that come from .env.local are left.
    expect(check.placeholders.sort()).toEqual(['views.financeUsers', 'views.insurerUsers', 'views.insurers', 'views.taskHistory']);
    expect(cfg.tasks['WF-01'].referral).toBe('Awaiting Referral Decision');
    expect(cfg.fields['WF-01'].referralResult).toBe('referralResult');

    const broken = JSON.parse(JSON.stringify(cfg));
    delete broken.fields['WF-01'].referralResult;
    broken.fields.ds_policy.policyStatus = ' ';
    broken.views.requests = 42;
    broken.fields.ds_quote.extra = '';
    expect(checkGatewayConfig(broken).invalid).toEqual([
      { path: 'views.requests', problem: 'not a string (number)' },
      { path: 'fields.WF-01.referralResult', problem: 'missing' },
      { path: 'fields.ds_quote.extra', problem: 'not a non-empty string' },
      { path: 'fields.ds_policy.policyStatus', problem: 'empty' }
    ]);
  });

  it('writes the readable columns to ds_request, ds_quote, ds_policy, ds_pricing_version and ds_audit_log', async () => {
    const { fn, calls } = fakeFetch((c) => ({ body: { id: c.url.includes('datatables') ? 78 : 1234 } }));
    const store = new Wh24GatewayStore(rest(fn), filledConfig());
    const r = sample({
      createdBy: { userCode: 'FU-01', name: 'Nadeesha Fernando', epfNo: 'BOC-10482' },
      quote: { ...sample().quote, net: 200_000, policyFee: 500, taxes: 40_065, addOns: [{ code: 'SRCC', name: 'Riot / SRCC', amount: 4_000, withTaxes: 4_720 }] } as never,
      referral: { source: 'rules', reasons: ['Driver under 25'], referredAt: '2026-12-08T04:00:00.000Z', dueBy: '2026-12-08T08:00:00.000Z' }
    });
    await store.createRequest(r);
    const mirror = calls.find((c) => c.method === 'POST' && c.url.includes('ds_request'))!.body;
    expect(mirror).toMatchObject({ 'id:fields.ds_request.createdBy': 'Nadeesha Fernando', 'id:fields.ds_request.createdByEpf': 'BOC-10482' });
    const quote = calls.find((c) => c.method === 'POST' && c.url.includes('ds_quote'))!.body;
    expect(quote).toMatchObject({
      'id:fields.ds_quote.insurerName': 'Fairfirst Insurance', 'id:fields.ds_quote.lineOfBusiness': 'Motor', 'id:fields.ds_quote.addOns': 'Riot / SRCC',
      'id:fields.ds_quote.sumInsured': 8_000_000, 'id:fields.ds_quote.netPremium': 200_000, 'id:fields.ds_quote.policyFee': 500, 'id:fields.ds_quote.taxesTotal': 40_065,
      'id:fields.ds_quote.referralFlag': 'Yes', 'id:fields.ds_quote.referralReason': 'Driver under 25', 'id:fields.ds_quote.status': 'Selected', 'id:fields.ds_quote.createdBy': 'Nadeesha Fernando'
    });

    await store.createPolicy({
      policyNo: 'P1', requestNo: 'IBG-2026-01234', insurerCode: 'INS-C', insurerName: 'HNB General Insurance', partnerCode: 'FP-01', partnerName: 'Bank of Ceylon', branch: 'Colombo 02',
      customerName: 'Kasun Perera', customerNic: '199012345678', vehicle: 'Toyota Aqua', registrationNo: 'CAB-4521', plan: 'Third Party', planCode: 'TP', premium: 12_000, sumInsured: null, excess: 0, addOns: [],
      startDate: '2026-12-10', endDate: '2027-12-09', paymentStatus: 'Payment pending', paymentDue: '2027-01-10', documents: [], issuedAt: '2026-12-08T05:00:00.000Z', issuedBy: 'X',
      policyStatus: 'Active', lastUpdatedAt: '2026-12-08T05:00:00.000Z', lastUpdatedBy: 'X', updateSource: 'Issued', history: []
    });
    const policy = calls.find((c) => c.method === 'POST' && c.url.includes('ds_policy'))!.body;
    expect(policy).toMatchObject({
      'id:fields.ds_policy.insurerName': 'HNB General Insurance', 'id:fields.ds_policy.customerName': 'Kasun Perera', 'id:fields.ds_policy.nicOrBrNo': '199012345678',
      'id:fields.ds_policy.vehicleSummary': 'Toyota Aqua · CAB-4521', 'id:fields.ds_policy.plan': 'Third Party', 'id:fields.ds_policy.renewalDueDate': '2027-12-09', 'id:fields.ds_policy.lineOfBusiness': 'Motor'
    });
    // Third Party has no sum insured: the column is left out.
    expect(policy).not.toHaveProperty('id:fields.ds_policy.sumInsured');

    await store.createPricingVersion({ id: 'v1', insurerCode: 'INS-A', insurerName: 'Fairfirst Insurance', version: 'v1', fileName: 'a.xlsx', uploadedBy: { userCode: 'AU-01', name: 'A' }, uploadedAt: '2026-12-08T05:00:00.000Z', status: 'Testing', test: { passed: 12, failed: 0, total: 12, largestChange: '', cases: [] } });
    const versionRows = calls.filter((c) => c.url.includes('ds_pricing_version'));
    expect(versionRows[0]!.body).toMatchObject({ 'id:fields.ds_pricing_version.fileName': 'a.xlsx', 'id:fields.ds_pricing_version.testSummary': '12 of 12 passed', 'id:fields.ds_pricing_version.lineOfBusiness': 'Motor' });
    // The WF-04 card id is known on the second write, as a number.
    expect(versionRows[1]!.body['id:fields.ds_pricing_version.wf04CardId']).toBe(1234);

    await store.audit({ at: '2026-12-08T05:00:00.000Z', who: 'Nadeesha Fernando', role: 'Partner', action: 'Created quote', record: 'IBG-2026-01234', details: '', userCode: 'FU-01', recordType: 'Quote' });
    expect(calls.at(-1)!.body).toMatchObject({ 'id:fields.ds_audit_log.userCode': 'FU-01', 'id:fields.ds_audit_log.recordType': 'Quote', 'id:fields.ds_audit_log.action': 'Created quote' });
  });

  it('skips a readable column whose key is not in the config, without throwing', async () => {
    const cfg = filledConfig();
    delete (cfg.fields.ds_request as Record<string, string>).createdByEpf;
    delete (cfg.fields.ds_audit_log as Record<string, string>).recordType;
    const { fn, calls } = fakeFetch((c) => ({ body: { id: c.url.includes('datatables') ? 78 : 1234 } }));
    const store = new Wh24GatewayStore(rest(fn), cfg);
    await store.createRequest(sample({ createdBy: { userCode: 'FU-01', name: 'Nadeesha Fernando', epfNo: 'BOC-10482' } }));
    const mirror = calls.find((c) => c.method === 'POST' && c.url.includes('ds_request'))!.body;
    expect(mirror['id:fields.ds_request.createdBy']).toBe('Nadeesha Fernando');
    expect(Object.keys(mirror).some((k) => k.includes('createdByEpf'))).toBe(false);
    await store.audit({ at: 'x', who: 'System', role: 'System', action: 'Cover note issued', record: 'IBG-2026-01234', details: '', recordType: 'Request' });
    expect(Object.keys(calls.at(-1)!.body).some((k) => k.includes('recordType'))).toBe(false);
  });

  it('live cap: datastore JSON over datastoreJsonMax is left out (the WF-01 card keeps it); no empty strings; numeric record ids', async () => {
    const cfg = { ...filledConfig(), datastoreJsonMax: undefined };
    expect(loadGatewayWh24Config(undefined, {}).datastoreJsonMax).toBe(255);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { fn, calls } = fakeFetch((c) => ({ body: { id: c.url.includes('datatables') ? 78 : 1234 } }));
    const store = new Wh24GatewayStore(rest(fn), cfg);
    await store.createRequest(sample());
    const mirror = calls.find((c) => c.method === 'POST' && c.url.includes('ds_request'))!.body;
    // Rejected by WorkHub24 when too long (a 1,532-character requestJson was): not sent at all.
    expect(mirror).not.toHaveProperty('id:fields.ds_request.requestJson');
    expect(Object.values(mirror)).not.toContain('');
    expect(mirror['id:fields.ds_request.requestNo']).toBe('IBG-2026-01234');
    const quote = calls.find((c) => c.method === 'POST' && c.url.includes('ds_quote'))!.body;
    expect(String(quote['id:fields.ds_quote.breakdownJson'] ?? '').length).toBeLessThanOrEqual(255);
    // The WF-01 card is capped too (a 1,500-character requestJson was rejected there); the backend keeps the full JSON.
    const card = calls.filter((c) => c.method === 'PUT' && c.url.includes('/cards/1234')).at(-1)!.body;
    expect(card).not.toHaveProperty('id:fields.WF-01.requestJson');
    expect(JSON.parse(store.sidecar.get('request', 'IBG-2026-01234')!)).toHaveProperty('vehicle');
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/Kasun|199012345678|774567123/);
    warn.mockRestore();
    // Record ids are numbers.
    await expect(store.savePolicy({ policyNo: 'P', recordId: 'abc' } as never)).rejects.toThrow('record id must be a number');
  });

  it('JSON within datastoreJsonMax is still written to the datastore row', async () => {
    const { fn, calls } = fakeFetch(() => ({ body: { id: 5 } }));
    const store = new Wh24GatewayStore(rest(fn), { ...filledConfig(), datastoreJsonMax: 255 });
    await store.audit({ at: 'x', who: 'y', role: 'System', action: 'a', record: 'r', details: '' });
    expect(calls[0]!.body).not.toHaveProperty('id:fields.ds_audit_log.details');
    await store.savePolicy({ policyNo: 'P', recordId: '88', requestNo: 'R', insurerCode: 'INS-A', insurerName: 'F', partnerCode: 'FP-01', partnerName: 'B', branch: 'C', customerName: 'K', vehicle: 'V', registrationNo: '', plan: 'Comprehensive', planCode: 'COMP', premium: 1, sumInsured: 1, excess: 0, addOns: [], startDate: '2026-12-10', endDate: '2027-12-09', paymentStatus: 'Paid', paymentDue: '2027-01-10', documents: [], issuedAt: 'x', issuedBy: 'y', policyStatus: 'Active', lastUpdatedAt: 'x', lastUpdatedBy: 'y', updateSource: 'Issued', history: [] });
    const policyJson = calls[1]!.body['id:fields.ds_policy.policyJson'];
    expect(policyJson.length).toBeLessThanOrEqual(255);
    expect(JSON.parse(policyJson)).toMatchObject({ paymentDue: '2027-01-10' });
    expect(calls[1]!.body).not.toHaveProperty('id:fields.ds_policy.registrationNo');
  });

  it('reads WorkHub24 datetimes (no zone, microseconds) as UTC', () => {
    expect(utcDateTime('2026-12-09T03:28:42.773000')).toBe('2026-12-09T03:28:42.773Z');
    expect(utcDateTime('2026-12-09T03:28:42')).toBe('2026-12-09T03:28:42.000Z');
    expect(utcDateTime('2026-12-09T03:28:42.773Z')).toBe('2026-12-09T03:28:42.773Z');
    expect(utcDateTime('2026-12-10')).toBe('2026-12-10');
    expect(utcDateTime('IBG-2026-00035')).toBe('IBG-2026-00035');
  });

  it('keeps the full JSON in the backend when WorkHub24 fields are too short, and reads it back', async () => {
    const cfg = { ...filledConfig(), datastoreJsonMax: 255 };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const writes = fakeFetch((c) => ({ body: { id: c.url.includes('datatables') ? 78 : 1234 } }));
    const store = new Wh24GatewayStore(rest(writes.fn), cfg);
    const r = sample({ consent: { maskedMobile: '+94 77 ••• 7123', rounds: 2, attemptsLeft: 1, sentAt: '2026-12-08T04:05:00.000Z' }, prequal: [true, true, false, true, true] });
    await store.createRequest(r);
    // Neither the ds_request row nor the WF-01 card got the long JSON.
    expect(writes.calls.some((c) => JSON.stringify(c.body ?? {}).includes('"prequal'))).toBe(false);

    // A later read of the mirror row (no JSON in it) gets the details from the backend's copy.
    const row = { ...requestRow(r), 'id:fields.ds_request.requestJson': '', 'id:fields.ds_request.createdAt': '2026-12-08T04:00:00.000000' };
    const reader = new Wh24GatewayStore(rest(fakeFetch(() => ({ body: [row] })).fn), cfg);
    (reader as unknown as { sidecar: unknown }).sidecar = store.sidecar;
    const [listed] = await reader.listRequests({ kind: 'asib' });
    expect(listed).toMatchObject({ prequal: [true, true, false, true, true], consent: { rounds: 2, attemptsLeft: 1 }, createdAt: '2026-12-08T04:00:00.000Z' });
    warn.mockRestore();
  });

  it('retries the first update of a just-created WF-01 card that WorkHub24 rejects while the workflow settles', async () => {
    let cardPuts = 0;
    const { fn, calls } = fakeFetch((c) => {
      if (c.method === 'PUT' && c.url.includes('/cards/1234') && ++cardPuts < 3) return { type: 'text/html', body: '<!DOCTYPE html><html></html>' };
      return { body: { id: c.url.includes('datatables') ? 78 : 1234 } };
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const created = await new Wh24GatewayStore(rest(fn), filledConfig(), { cardRetryMs: 1 }).createRequest(sample());
    warn.mockRestore();
    expect(created.requestNo).toBe('IBG-2026-01234');
    expect(calls.filter((c) => c.method === 'PUT' && c.url.includes('/cards/1234'))).toHaveLength(3);

    // Still rejected after cardSettleMs: the error comes through.
    let t = 0;
    const always = fakeFetch((c) => (c.method === 'PUT' && c.url.includes('/cards/') ? { type: 'text/html', body: '<html></html>' } : { body: { id: c.url.includes('datatables') ? 78 : 1234 } }));
    await expect(new Wh24GatewayStore(rest(always.fn), filledConfig(), { cardRetryMs: 0, cardSettleMs: 5_000, now: () => (t += 1_000) }).createRequest(sample()))
      .rejects.toThrow('returned non-JSON content');
  });

  it('saveRequest writes only the card fields that changed (read-only fields at the current step are left alone)', async () => {
    const r = sample({ cardId: '1234', requestRecordId: '400', status: 'Binding' });
    const cfg = filledConfig();
    // What WF-01 already holds: everything the backend would write, status set by WF-01 itself.
    const current = Object.fromEntries(Object.entries((new Wh24GatewayStore(rest(fakeFetch(() => ({ body: {} })).fn), cfg) as unknown as { wf01Fields: (x: unknown) => Record<string, unknown> }).wf01Fields(r)));
    current['id:fields.WF-01.d_premium'] = '240565.0';
    let card: Record<string, unknown> = { ...current };
    const { fn, calls } = fakeFetch((c) => (c.method === 'GET' && c.url.includes('/cards/1234') ? { body: card } : { body: {} }));
    const store = new Wh24GatewayStore(rest(fn), cfg);
    await store.saveRequest(r);
    expect(calls.some((c) => c.method === 'PUT' && c.url.includes('/cards/'))).toBe(false);
    expect(calls.some((c) => c.method === 'PUT' && c.url.includes('ds_request/records/400'))).toBe(true);

    card = { ...current, 'id:fields.WF-01.status': 'Awaiting consent' };
    await store.saveRequest(r);
    expect(calls.filter((c) => c.method === 'PUT' && c.url.includes('/cards/')).at(-1)!.body).toEqual({ 'id:fields.WF-01.status': 'Binding' });
  });

  it('compares card values: empty, numbers and zone-less datetimes', () => {
    expect(sameCardValue(null, '')).toBe(true);
    expect(sameCardValue('240565.0', 240_565)).toBe(true);
    expect(sameCardValue('2026-12-09T03:28:42.773000', '2026-12-09T03:28:42.773Z')).toBe(true);
    expect(sameCardValue('Awaiting consent', 'Binding')).toBe(false);
    expect(sameCardValue(null, 'x')).toBe(false);
  });

  it('card save: stops when the workflow sets the value itself; after the window it logs field names and still updates ds_request', async () => {
    const r = sample({ cardId: '1234', requestRecordId: '400', status: 'Policy issued' });
    const cfg = filledConfig();
    const fields = (new Wh24GatewayStore(rest(fakeFetch(() => ({ body: {} })).fn), cfg) as unknown as { wf01Fields: (x: unknown) => Record<string, unknown> }).wf01Fields(r);
    // WF-01 is still finishing: the first read shows the old status, the next one the status it set itself.
    let reads = 0;
    const settling = fakeFetch((c) => {
      if (c.method === 'GET' && c.url.includes('/cards/1234')) return { body: { ...fields, 'id:fields.WF-01.status': ++reads === 1 ? 'Awaiting policy' : 'Policy issued' } };
      if (c.method === 'PUT' && c.url.includes('/cards/')) return { type: 'text/html', body: '<html></html>' };
      return { body: {} };
    });
    await new Wh24GatewayStore(rest(settling.fn), cfg, { cardRetryMs: 1 }).saveRequest(r);
    expect(settling.calls.filter((c) => c.method === 'PUT' && c.url.includes('/cards/'))).toHaveLength(1);
    expect(settling.calls.some((c) => c.url.includes('ds_request/records/400'))).toBe(true);

    // The workflow has ended and never takes the write: field names are logged, ds_request is still updated.
    let t = 0;
    const closed = fakeFetch((c) => {
      if (c.method === 'GET' && c.url.includes('/cards/1234')) return { body: { ...fields, 'id:fields.WF-01.status': 'Awaiting policy' } };
      if (c.method === 'PUT' && c.url.includes('/cards/')) return { type: 'text/html', body: '<html></html>' };
      return { body: {} };
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await new Wh24GatewayStore(rest(closed.fn), cfg, { cardRetryMs: 0, cardSettleMs: 3_000, now: () => (t += 1_000) }).saveRequest(r);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('kept refusing the card save (id:fields.WF-01.status)'));
    warn.mockRestore();
    expect(closed.calls.some((c) => c.method === 'PUT' && c.url.includes('ds_request/records/400'))).toBe(true);
  });

  it('writes the customer mobile to WF-01 in the SMS format (like the sign-in SMS)', async () => {
    const { fn, calls } = fakeFetch((c) => ({ body: { id: c.url.includes('datatables') ? 78 : 1234 } }));
    await new Wh24GatewayStore(rest(fn), filledConfig()).createRequest(sample({ customer: { ...sample().customer, mobile: '077 456 7123' } }));
    expect(calls[0]!.body['id:fields.WF-01.b_customerMobile']).toBe('94774567123');
  });

  it('a policy read prefers the backend copy over an older short policyJson left in the row (endorsement history)', async () => {
    const cfg = filledConfig();
    const p = cfg.fields.ds_policy;
    const store = new Wh24GatewayStore(rest(fakeFetch(() => ({ body: {} })).fn), cfg);
    const history = [{ at: '2026-12-09T05:00:00.000Z', by: 'Dilani', source: 'Portal', change: 'Endorsement', fromStatus: 'Active', toStatus: 'Endorsed', startDate: '2026-12-10', endDate: '2027-12-09', premium: 250_000, note: 'Named driver' }];
    store.sidecar.put('policy', 'P1', JSON.stringify({ paymentDue: '2027-01-10', issuedAt: 'x', issuedBy: 'y', history }));
    const row = { [p.policyNo]: 'P1', [p.requestNo]: 'IBG-2026-01234', [p.policyStatus]: 'Endorsed', [p.policyJson]: JSON.stringify({ paymentDue: '2027-01-10', issuedAt: 'x', issuedBy: 'y' }), [cfg.viewColumns.recordId]: '88' };
    const reader = new Wh24GatewayStore(rest(fakeFetch((c) => ({ body: c.url.includes('views.policies') ? [row] : [] })).fn), cfg);
    (reader as unknown as { sidecar: unknown }).sidecar = store.sidecar;
    expect((await reader.getPolicy('P1'))!.history).toEqual(history);
  });
});
