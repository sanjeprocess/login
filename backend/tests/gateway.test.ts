import request from 'supertest';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import ExcelJS from 'exceljs';
import { createApp } from '../src/app.js';
import { clearLoginChallenges } from '../src/auth/loginChallenges.js';
import { DEFAULT_PRICING_WORKBOOK, InsurerRegistry } from '../src/gateway/insurers/registry.js';
import { WorkbookPricingError } from '../src/gateway/insurers/WorkbookEngine.js';
import { GatewayService } from '../src/gateway/service.js';
import { MemoryGatewayStore } from '../src/gateway/store.js';
import { MemoryOffersRepository, MemoryOtpAttemptsRepository } from '../src/services/offersStore.js';
import { FakeWorkHub24Client } from '../src/wh24/fakeClient.js';

const directories: string[] = [];
afterAll(() => directories.forEach((d) => rmSync(d, { recursive: true, force: true })));
afterEach(() => clearLoginChallenges());

const CONSENT_CODE = '246810';
// 8 Dec 2026, 09:30 in Sri Lanka.
const NOW = new Date('2026-12-08T04:00:00Z');

function setup() {
  const client = new FakeWorkHub24Client();
  const store = new MemoryGatewayStore();
  const registry = new InsurerRegistry();
  let codes = 0;
  const gateway = new GatewayService(store, registry, { now: () => NOW, codeGenerator: () => (codes++ === 0 ? CONSENT_CODE : `13579${codes}`) });
  const uploadDirectory = mkdtempSync(join(tmpdir(), 'ibg-gateway-'));
  directories.push(uploadDirectory);
  const app = createApp({ wh24Client: client, offersRepository: new MemoryOffersRepository(), otpAttemptsRepository: new MemoryOtpAttemptsRepository(), uploadDirectory, gateway });
  return { app, client, store, registry, gateway };
}

async function signIn(app: any, client: FakeWorkHub24Client, userCode: string) {
  const sent = await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: userCode });
  expect(sent.status).toBe(200);
  const cards = Array.from((client as any).items.values()).filter((i: any) => i.workflow === 'WF-02') as any[];
  const verified = await request(app).post('/api/auth/verify-otp').send({ challengeId: sent.body.challengeId, code: String(cards.at(-1).fields.oTPCode) });
  expect(verified.status).toBe(200);
  return verified.body.token as string;
}

const quote = {
  policyType: 'Individual',
  category: 'Motor car',
  make: 'Toyota',
  model: 'Aqua',
  year: 2019,
  value: 8_000_000,
  driverAge: 34,
  usage: 'Private',
  claimsLast3Years: 0,
  addOns: ['SRCC', 'TERR', 'PA'],
  prequal: [true, true, true, true, true]
};

const submitBody = (over: Record<string, unknown> = {}) => ({
  quote,
  choice: { insurerCode: 'INS-A', plan: 'COMP' },
  customer: { name: 'Kasun Perera', nic: '199012345678', mobile: '077 456 7123', email: 'kasun@example.com', address: '42/1 Peradeniya Road, Kandy' },
  vehicle: { registrationNo: 'CAB-4521', chassisNo: 'NHP10-6789012', engineNo: '1NZ-X123456' },
  finance: { reference: 'LF/C02/2026/00418', facilityAmount: 6_000_000 },
  agreement: 'Yes',
  ...over
});

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('Gateway v2 API (mock mode)', () => {
  it('prices every active insurer x plan, cheapest first, without writing anything', async () => {
    const { app, client, store } = setup();
    const partner = await signIn(app, client, 'FU-01');
    const res = await request(app).post('/api/quotes/price').set(auth(partner)).send(quote);
    expect(res.status).toBe(200);
    expect(res.body.quotes).toHaveLength(9);
    const finals = res.body.quotes.map((q: any) => q.final);
    expect(finals).toEqual([...finals].sort((a, b) => a - b));
    expect(res.body.quotes.find((q: any) => q.insurerCode === 'INS-A' && q.plan === 'COMP').final).toBe(240_565);
    expect(res.body.quoteDate).toBe('2026-12-08');
    expect(await store.listAudit()).toEqual([]);
  });

  it('stops at pre-qualification (Q1 or Q2 No) and refers on Q3–Q5 No', async () => {
    const { app, client } = setup();
    const partner = await signIn(app, client, 'FU-01');
    const stopped = await request(app).post('/api/quotes/price').set(auth(partner)).send({ ...quote, prequal: [false, true, true, true, true] });
    expect(stopped.body).toMatchObject({ stopped: true, quotes: [] });
    expect(stopped.body.stopReasons[0]).toContain('valid driving licence');
    const submit = await request(app).post('/api/requests').set(auth(partner)).send(submitBody({ quote: { ...quote, prequal: [true, false, true, true, true] } }));
    expect(submit.status).toBe(422);

    const referred = await request(app).post('/api/quotes/price').set(auth(partner)).send({ ...quote, prequal: [true, true, true, false, true] });
    expect(referred.body.quotes.every((q: any) => q.referral.refer)).toBe(true);
    expect(referred.body.referReasons[0]).toContain('25 or older');
  });

  it('runs a request end to end: submit, consent (with a new code after 3 wrong), binding, policy upload', async () => {
    const { app, client, store } = setup();
    const partner = await signIn(app, client, 'FU-01');

    const submit = await request(app).post('/api/requests').set(auth(partner)).send(submitBody());
    expect(submit.status).toBe(200);
    expect(submit.body).toEqual({ requestNo: 'IBG-2026-01481', status: 'Awaiting consent' });
    const no = submit.body.requestNo;

    const sent = await request(app).post(`/api/requests/${no}/consent/send`).set(auth(partner));
    expect(sent.status).toBe(200);
    expect(store.tasks.at(-1)).toMatchObject({ taskName: 'Awaiting Consent Send', action: 'DONE' });
    expect(sent.body).toMatchObject({ maskedMobile: '+94 77 ••• 7123', attemptsLeft: 3, round: 1, expiresInSeconds: 300 });
    expect(JSON.stringify(sent.body)).not.toContain(CONSENT_CODE);
    expect(JSON.stringify(sent.body)).not.toContain('4567123');

    for (const left of [2, 1]) {
      const wrong = await request(app).post(`/api/requests/${no}/consent/verify`).set(auth(partner)).send({ code: '000000' });
      expect(wrong.body).toMatchObject({ result: 'incorrect', attemptsLeft: left });
    }
    const third = await request(app).post(`/api/requests/${no}/consent/verify`).set(auth(partner)).send({ code: '000000' });
    expect(third.body).toMatchObject({ result: 'new_code_sent', attemptsLeft: 3, round: 2 });
    expect(store.tasks.at(-1)).toMatchObject({ workflow: 'WF-01', taskName: 'Awaiting OTP Verification', action: 'DONE', fields: { e_consentResult: 'Failed' } });
    // The first code no longer works.
    const old = await request(app).post(`/api/requests/${no}/consent/verify`).set(auth(partner)).send({ code: CONSENT_CODE });
    expect(old.body.result).toBe('incorrect');
    const ok = await request(app).post(`/api/requests/${no}/consent/verify`).set(auth(partner)).send({ code: '135792' });
    expect(ok.body).toMatchObject({ result: 'verified', status: 'Binding' });
    expect(store.tasks.at(-1)).toMatchObject({ taskName: 'Awaiting OTP Verification', fields: { e_consentResult: 'Verified' }, comment: 'Nadeesha Fernando' });

    // Insurer B never sees Insurer A's request; Insurer A sees it in the binding queue, with its own quote only.
    const insurerB = await signIn(app, client, 'IU-02');
    expect((await request(app).get(`/api/requests/${no}`).set(auth(insurerB))).status).toBe(404);
    expect((await request(app).get('/api/insurer/queue?type=bindings').set(auth(insurerB))).body).toEqual([]);
    const insurerA = await signIn(app, client, 'IU-01');
    const queue = await request(app).get('/api/insurer/queue?type=bindings').set(auth(insurerA));
    expect(queue.body.map((r: any) => r.requestNo)).toEqual([no]);
    const json = JSON.stringify((await request(app).get(`/api/requests/${no}`).set(auth(insurerA))).body);
    expect(json).not.toMatch(/Insurer B|Insurer C|INS-B|INS-C/);

    const bind = await request(app).post(`/api/insurer/requests/${no}/binding`).set(auth(insurerA)).send({ decision: 'approve', coverStart: '2026-12-10', note: 'Documents within 24 hours' });
    expect(bind.body).toEqual({ status: 'Binding' });
    expect(store.tasks.at(-1)).toMatchObject({ taskName: 'Binding Approval', action: 'APPROVED', comment: 'Dilani Wickramasinghe', fields: { f_coverStart: '2026-12-10' } });
    expect((await request(app).get('/api/insurer/queue?type=uploads').set(auth(insurerA))).body).toHaveLength(1);

    const badDates = await request(app).post(`/api/insurer/requests/${no}/policy`).set(auth(insurerA))
      .field('policyNo', 'A/MV/26/000101').field('startDate', '2026-12-10').field('endDate', '2026-12-01')
      .attach('policyPdf', Buffer.from('%PDF-1.4'), { filename: 'policy.pdf', contentType: 'application/pdf' });
    expect(badDates.status).toBe(422);
    expect(badDates.body.error.fields.endDate).toBe('Must be after the start date');

    const upload = await request(app).post(`/api/insurer/requests/${no}/policy`).set(auth(insurerA))
      .field('policyNo', 'A/MV/26/000101').field('startDate', '2026-12-10').field('endDate', '2027-12-09')
      .attach('policyPdf', Buffer.from('%PDF-1.4'), { filename: 'policy.pdf', contentType: 'application/pdf' })
      .attach('qr', Buffer.from('png'), { filename: 'qr.png', contentType: 'image/png' });
    expect(upload.status).toBe(200);
    expect(upload.body).toEqual({ status: 'Policy issued', policyNo: 'A/MV/26/000101' });
    expect(store.tasks.at(-1)).toMatchObject({ taskName: 'Awaiting Policy Upload', action: 'DONE', fields: { f_policyNo: 'A/MV/26/000101', f_policyEnd: '2027-12-09' } });

    const detail = await request(app).get(`/api/requests/${no}`).set(auth(partner));
    expect(detail.body.status).toBe('Policy issued');
    const policies = await request(app).get('/api/policies').set(auth(partner));
    expect(policies.body.map((p: any) => p.policyNo)).toEqual(['A/MV/26/000101']);
    expect((await request(app).get('/api/policies/A%2FMV%2F26%2F000101').set(auth(partner))).body).toMatchObject({ premium: 240_565, paymentStatus: 'Payment pending', branch: 'Colombo 02' });

    // Same organisation, other branch: sees nothing.
    const kandy = await signIn(app, client, 'FU-02');
    expect((await request(app).get(`/api/requests/${no}`).set(auth(kandy))).status).toBe(404);
    expect((await request(app).get('/api/requests').set(auth(kandy))).body).toEqual([]);
    expect((await request(app).get('/api/policies').set(auth(kandy))).body).toEqual([]);

    // Every write left an audit row.
    const actions = (await store.listAudit()).map((a) => a.action).reverse();
    expect(actions).toEqual(['Created quote', 'Sent consent OTP', 'Consent code incorrect', 'Consent code incorrect', 'Sent consent OTP', 'Consent code incorrect', 'Consent verified', 'Approved binding', 'Uploaded policy']);
  });

  it('customer says No: referred to the underwriter, who approves with a loading; consent comes after', async () => {
    const { app, client, store } = setup();
    const partner = await signIn(app, client, 'FU-01');
    const submit = await request(app).post('/api/requests').set(auth(partner)).send(submitBody({ agreement: 'No', disagreement: 'Wants a lower excess' }));
    expect(submit.body.status).toBe('Referred');
    const no = submit.body.requestNo;
    expect((await request(app).post(`/api/requests/${no}/consent/send`).set(auth(partner))).status).toBe(409);

    const insurer = await signIn(app, client, 'IU-01');
    expect((await request(app).get('/api/insurer/queue?type=referrals').set(auth(insurer))).body.map((r: any) => r.requestNo)).toEqual([no]);
    const decided = await request(app).post(`/api/insurer/requests/${no}/referral-decision`).set(auth(insurer)).send({ decision: 'Approved with loading', loadingPct: 15, reason: 'Excess stays; 15% loading.' });
    expect(decided.body).toEqual({ status: 'Awaiting consent', revisedPremium: 276_649.75 });
    expect(store.tasks.at(-1)).toMatchObject({ workflow: 'WF-03', taskName: 'Underwriter Review', action: 'DONE', fields: { result: 'Approved with loading', loadingPct: 15 } });
    expect((await request(app).post(`/api/insurer/requests/${no}/referral-decision`).set(auth(insurer)).send({ decision: 'Declined', reason: 'again' })).status).toBe(409);

    // A partner cannot use insurer endpoints.
    expect((await request(app).post(`/api/insurer/requests/${no}/binding`).set(auth(partner)).send({ decision: 'approve', coverStart: '2026-12-10' })).status).toBe(403);
  });

  it('ASIB sees every request; insurer settings and the audit log are ASIB only', async () => {
    const { app, client } = setup();
    const partner = await signIn(app, client, 'FU-01');
    await request(app).post('/api/requests').set(auth(partner)).send(submitBody());
    const kandy = await signIn(app, client, 'FU-02');
    await request(app).post('/api/requests').set(auth(kandy)).send(submitBody({ choice: { insurerCode: 'INS-C', plan: 'TP' } }));
    const asib = await signIn(app, client, 'AU-01');
    expect((await request(app).get('/api/requests').set(auth(asib))).body).toHaveLength(2);
    // List filters (status, request, date range) on top of the scope.
    expect((await request(app).get('/api/requests?status=Awaiting%20consent').set(auth(asib))).body).toHaveLength(2);
    expect((await request(app).get('/api/requests?status=Binding').set(auth(asib))).body).toEqual([]);
    expect((await request(app).get('/api/requests?from=2026-12-09').set(auth(asib))).body).toEqual([]);
    expect((await request(app).get('/api/requests?requestNo=IBG-2026-01482').set(auth(kandy))).body.map((r: any) => r.branch)).toEqual(['Kandy City']);
    expect((await request(app).get('/api/requests?requestNo=IBG-2026-01481').set(auth(kandy))).body).toEqual([]);
    expect((await request(app).get('/api/requests?from=yesterday').set(auth(asib))).status).toBe(422);
    const overview = await request(app).get('/api/asib/overview').set(auth(asib));
    expect(overview.body).toMatchObject({ openSubmissions: 2, quotesToday: 2, pipeline: { awaitingConsent: { count: 2 } } });
    const queue = await request(app).get('/api/asib/queue').set(auth(asib));
    expect(queue.body[0].pathway).toBe('Macro');

    const patched = await request(app).put('/api/asib/insurers/INS-B').set(auth(asib)).send({ pricingMethod: 'API' });
    expect(patched.body).toMatchObject({ code: 'INS-B', pricingMethod: 'API' });
    const priced = await request(app).post('/api/quotes/price').set(auth(partner)).send(quote);
    expect(priced.body.quotes).toHaveLength(6);
    expect(priced.body.unavailable).toEqual([{ insurerCode: 'INS-B', insurerName: 'Insurer B', reason: 'Insurer B pricing API is not configured.' }]);

    expect((await request(app).get('/api/asib/audit').set(auth(partner))).status).toBe(403);
    expect((await request(app).get('/api/asib/audit').set(auth(asib))).body[0].action).toBe('Updated insurer settings');
  });

  it('queues workbook pricing failures and never returns a failed insurer price', async () => {
    const { app, client, store, registry } = setup();
    registry.setLive('INS-A', 'INS-A-broken', {
      price: () => { throw new WorkbookPricingError('Workbook pricing failed: Error: missing input.', 'Error: missing input'); }
    });
    const partner = await signIn(app, client, 'FU-01');
    const priced = await request(app).post('/api/quotes/price').set(auth(partner)).send(quote);
    expect(priced.body.quotes.some((q: any) => q.insurerCode === 'INS-A')).toBe(false);
    expect(priced.body.unavailable).toContainEqual({ insurerCode: 'INS-A', insurerName: 'Insurer A', reason: 'Insurer workbook could not price this vehicle.' });

    const asib = await signIn(app, client, 'AU-01');
    const exceptions = await request(app).get('/api/pricing-exceptions').set(auth(asib));
    expect(exceptions.body).toHaveLength(1);
    expect(exceptions.body[0]).toMatchObject({ insurerCode: 'INS-A', pricingVersion: 'INS-A-broken' });
    await expect(new GatewayService(store, registry).listPricingExceptions()).resolves.toEqual(exceptions.body);
  });

  it('pricing versions: test run on upload, the uploader cannot approve, a second person can; then it prices live', async () => {
    const { app, client, store } = setup();
    const uploader = await signIn(app, client, 'AU-01');
    const workbook = new ExcelJS.Workbook();
    const sample = await readFile(DEFAULT_PRICING_WORKBOOK);
    await workbook.xlsx.read(Readable.from([sample]));
    workbook.getWorksheet('Rates')!.getCell('B10').value = 0.036;
    const changedWorkbook = Buffer.from(await workbook.xlsx.writeBuffer());
    const upload = await request(app).post('/api/pricing-versions').set(auth(uploader))
      .field('insurerCode', 'INS-A').field('version', 'INS-A-v2')
      .attach('file', changedWorkbook, { filename: 'Insurer_A_Motor_Pricing_v2.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    expect(upload.status).toBe(200);
    expect(upload.body).toMatchObject({ status: 'Testing', version: 'INS-A-v2', test: { passed: 12, failed: 0, total: 12 } });
    const id = upload.body.id;

    const self = await request(app).post(`/api/pricing-versions/${id}/approve`).set(auth(uploader)).send({ decision: 'approve' });
    expect(self.status).toBe(403);
    expect(self.body.error.message).toBe('The approver must be a different person from the uploader.');

    const approver = await signIn(app, client, 'AU-02');
    const approved = await request(app).post(`/api/pricing-versions/${id}/approve`).set(auth(approver)).send({ decision: 'approve' });
    expect(approved.body).toMatchObject({ status: 'Live', approvedBy: { name: 'Ravindu Kumarasinghe' } });
    expect(store.tasks.at(-1)).toMatchObject({ workflow: 'WF-04', taskName: 'Approve Version', action: 'APPROVED', comment: 'Ravindu Kumarasinghe' });

    const partner = await signIn(app, client, 'FU-01');
    const priced = await request(app).post('/api/quotes/price').set(auth(partner)).send(quote);
    const a = priced.body.quotes.find((q: any) => q.insurerCode === 'INS-A' && q.plan === 'COMP');
    expect(a.pricingVersion).toBe('INS-A-v2');
    expect(a.base).toBe(200_000);
    const motorcycle = await request(app).post('/api/quotes/price').set(auth(partner)).send({ ...quote, category: 'Motorcycle', value: 1_000_000, addOns: [] });
    expect(motorcycle.body.quotes.find((q: any) => q.insurerCode === 'INS-A' && q.plan === 'COMP').base).toBe(36_000);
  });
});
