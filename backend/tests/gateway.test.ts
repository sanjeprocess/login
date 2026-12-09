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
import { CoverNoteStore } from '../src/gateway/coverNote.js';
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
  const uploadDirectory = mkdtempSync(join(tmpdir(), 'ibg-gateway-'));
  directories.push(uploadDirectory);
  const coverNotes = new CoverNoteStore(join(uploadDirectory, 'cover-notes'), 'http://localhost:4000', 'test-secret');
  const gateway = new GatewayService(store, registry, { now: () => NOW, codeGenerator: () => (codes++ === 0 ? CONSENT_CODE : `13579${codes}`), coverNotes });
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
    // Tiles get coverage and exclusions, never the excess (kept on the stored quote for documents).
    const a = res.body.quotes.find((q: any) => q.insurerCode === 'INS-A' && q.plan === 'COMP');
    expect(a.insurerName).toBe('Fairfirst Insurance');
    expect(a.coverage).toContain('Accidental damage to your vehicle');
    expect(a.exclusions.length).toBeGreaterThan(0);
    expect(res.body.quotes.every((q: any) => !('excess' in q))).toBe(true);
    expect(res.body.quotes.find((q: any) => q.insurerCode === 'INS-C' && q.plan === 'TP').exclusions).toEqual([]);
    expect(await store.listAudit()).toEqual([]);
  });

  it('usage is Private, Hiring or Rent; Hiring and Rent price as the workbook\'s Commercial', async () => {
    const { app, client } = setup();
    const partner = await signIn(app, client, 'FU-01');
    const price = async (usage: string) => request(app).post('/api/quotes/price').set(auth(partner)).send({ ...quote, usage });
    const comp = (res: any) => res.body.quotes.find((q: any) => q.insurerCode === 'INS-A' && q.plan === 'COMP');
    const [priv, hiring, rent] = await Promise.all([price('Private'), price('Hiring'), price('Rent')]);
    expect(comp(priv).loadings.commercialUse).toBe(0);
    expect(comp(hiring).loadings.commercialUse).toBeGreaterThan(0);
    expect(comp(rent).final).toBe(comp(hiring).final);
    expect((await price('Business')).status).toBe(422);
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

    // Orient Insurance never sees Fairfirst Insurance's request; Fairfirst Insurance sees it in the binding queue, with its own quote only.
    const insurerB = await signIn(app, client, 'IU-02');
    expect((await request(app).get(`/api/requests/${no}`).set(auth(insurerB))).status).toBe(404);
    expect((await request(app).get('/api/insurer/queue?type=bindings').set(auth(insurerB))).body).toEqual([]);
    const insurerA = await signIn(app, client, 'IU-01');
    const queue = await request(app).get('/api/insurer/queue?type=bindings').set(auth(insurerA));
    expect(queue.body.map((r: any) => r.requestNo)).toEqual([no]);
    const json = JSON.stringify((await request(app).get(`/api/requests/${no}`).set(auth(insurerA))).body);
    expect(json).not.toMatch(/Orient Insurance|HNB General Insurance|INS-B|INS-C/);

    const bind = await request(app).post(`/api/insurer/requests/${no}/binding`).set(auth(insurerA)).send({ decision: 'approve', coverStart: '2026-12-10', note: 'Documents within 24 hours' });
    expect(bind.body).toMatchObject({ status: 'Documents pending', coverNote: { no: `CN-${no}`, at: NOW.toISOString() } });
    // Input task: the result and the cover note go on the card, then the task is completed with DONE.
    expect(store.tasks.at(-1)).toMatchObject({
      taskName: 'Binding Approval', action: 'DONE', comment: 'Dilani Wickramasinghe',
      fields: { f_coverStart: '2026-12-10', f_bindingResult: 'Approved', g_coverNoteNo: `CN-${no}`, g_coverNoteAt: NOW.toISOString() }
    });
    const coverUrl = store.tasks.at(-1)!.fields.g_coverNoteUrl as string;
    expect(coverUrl).toMatch(new RegExp(`^http://localhost:4000/api/cover-notes/CN-${no}\\.pdf\\?sig=`));
    const pdf = await request(app).get(coverUrl.replace('http://localhost:4000', ''));
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await request(app).get(`/api/cover-notes/CN-${no}.pdf?sig=forged`)).status).toBe(404);
    expect((await request(app).get(`/api/requests/${no}`).set(auth(partner))).body).toMatchObject({ status: 'Documents pending', coverNote: { no: `CN-${no}`, url: coverUrl }, documentsStatus: { photos: 'Pending', valuation: 'Pending', proposal: 'Pending' } });

    // Not in the upload queue, and the upload is refused, until ASIB has all three documents.
    expect((await request(app).get('/api/insurer/queue?type=uploads').set(auth(insurerA))).body).toHaveLength(0);
    const early = await request(app).post(`/api/insurer/requests/${no}/policy`).set(auth(insurerA))
      .field('policyNo', 'A/MV/26/000101').field('startDate', '2026-12-10').field('endDate', '2027-12-09')
      .attach('policyPdf', Buffer.from('%PDF-1.4'), { filename: 'policy.pdf', contentType: 'application/pdf' });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('NOT_READY');

    const asib = await signIn(app, client, 'AU-01');
    expect((await request(app).post(`/api/asib/requests/${no}/documents`).set(auth(partner)).send({ photos: true })).status).toBe(403);
    const partial = await request(app).post(`/api/asib/requests/${no}/documents`).set(auth(asib)).send({ photos: true, valuation: true });
    expect(partial.body).toMatchObject({ status: 'Documents pending', documentsStatus: { photos: 'Received', valuation: 'Received', proposal: 'Pending', updatedBy: 'Shehani Wickramasinghe' } });
    expect(store.tasks.at(-1)!.taskName).toBe('Binding Approval');
    const all = await request(app).post(`/api/asib/requests/${no}/documents`).set(auth(asib)).send({ proposal: true });
    expect(all.body).toMatchObject({ status: 'Awaiting policy', documentsStatus: { photos: 'Received', valuation: 'Received', proposal: 'Received' } });
    expect(store.tasks.at(-1)).toMatchObject({ workflow: 'WF-01', taskName: 'Awaiting Documents', action: 'DONE', comment: 'Shehani Wickramasinghe', fields: { g_docPhotos: 'Received', g_docValuation: 'Received', g_docProposal: 'Received', g_docsUpdatedBy: 'Shehani Wickramasinghe' } });
    expect((await request(app).post(`/api/asib/requests/${no}/documents`).set(auth(asib)).send({ proposal: false })).status).toBe(409);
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
    expect(actions).toEqual(['Created quote', 'Sent consent OTP', 'Consent code incorrect', 'Consent code incorrect', 'Sent consent OTP', 'Consent code incorrect', 'Consent verified', 'Approved binding', 'Cover note issued', 'Updated documents', 'Updated documents', 'Uploaded policy']);
    const timeline = detail.body.timeline.map((e: any) => e.label);
    expect(timeline).toEqual(expect.arrayContaining(['Cover note issued', 'Vehicle photos received', 'Valuation report received', 'Signed proposal received', 'Policy issued']));
  });

  it('binding decline writes f_bindingResult Rejected and issues no cover note', async () => {
    const { app, client, store, gateway } = setup();
    const partner = await signIn(app, client, 'FU-01');
    const no = (await request(app).post('/api/requests').set(auth(partner)).send(submitBody())).body.requestNo;
    await request(app).post(`/api/requests/${no}/consent/send`).set(auth(partner));
    await request(app).post(`/api/requests/${no}/consent/verify`).set(auth(partner)).send({ code: CONSENT_CODE });
    const insurer = await signIn(app, client, 'IU-01');
    const res = await request(app).post(`/api/insurer/requests/${no}/binding`).set(auth(insurer)).send({ decision: 'reject', note: 'Need the valuation first' });
    expect(res.body).toEqual({ status: 'Declined' });
    expect(store.tasks.at(-1)).toMatchObject({ taskName: 'Binding Approval', action: 'DONE', fields: { f_bindingResult: 'Rejected' } });
    expect(store.tasks.at(-1)!.fields).not.toHaveProperty('g_coverNoteNo');
    expect((await gateway.store.getRequest(no))!.coverNote).toBeUndefined();
  });

  it('saves the creator\'s EPF on new requests', async () => {
    const { app, client } = setup();
    const partner = await signIn(app, client, 'FU-01');
    const no = (await request(app).post('/api/requests').set(auth(partner)).send(submitBody())).body.requestNo;
    expect((await request(app).get(`/api/requests/${no}`).set(auth(partner))).body.createdBy).toEqual({ userCode: 'FU-01', name: 'Nadeesha Fernando', epfNo: 'BOC-10482' });
  });

  it('management users (All branches) see every branch and the dashboard but cannot quote', async () => {
    const { app, client } = setup();
    const colombo = await signIn(app, client, 'FU-01');
    const kandy = await signIn(app, client, 'FU-02');
    await request(app).post('/api/requests').set(auth(colombo)).send(submitBody());
    await request(app).post('/api/requests').set(auth(kandy)).send(submitBody());
    const manager = await signIn(app, client, 'FU-03');
    const price = await request(app).post('/api/quotes/price').set(auth(manager)).send(quote);
    expect(price.status).toBe(403);
    expect(price.body.error.code).toBe('NOT_AUTHORISED');
    expect((await request(app).post('/api/requests').set(auth(manager)).send(submitBody())).status).toBe(403);
    expect((await request(app).get('/api/requests').set(auth(manager))).body.map((r: any) => r.branch).sort()).toEqual(['Colombo 02', 'Kandy City']);
    const dash = await request(app).get('/api/partner/dashboard?period=month').set(auth(manager));
    expect(dash.status).toBe(200);
    expect(dash.body).toMatchObject({ period: 'month', scope: { partnerCode: 'FP-01', allBranches: true }, kpis: { policiesPending: 2, policiesCompleted: 0 } });
    expect(dash.body.branches.map((b: any) => b.branch)).toEqual(['Colombo 02', 'Kandy City']);
    // A branch user's dashboard is their branch only.
    const own = await request(app).get('/api/partner/dashboard').set(auth(kandy));
    expect(own.body.kpis.policiesPending).toBe(1);
    expect(own.body.branches.map((b: any) => b.branch)).toEqual(['Kandy City']);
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
    // WF-03 first, then the result goes back on the WF-01 card (with the loaded premium) and WF-01 moves on.
    expect(store.tasks.slice(-2)).toMatchObject([
      { workflow: 'WF-03', taskName: 'Underwriter Review', action: 'DONE', fields: { result: 'Approved with loading', loadingPct: 15 } },
      { workflow: 'WF-01', ref: no, taskName: 'Awaiting Referral Decision', action: 'DONE', fields: { referralResult: 'Approved with loading', d_premium: 276_649.75 }, waitMs: 8_000 }
    ]);
    expect((await request(app).post(`/api/insurer/requests/${no}/referral-decision`).set(auth(insurer)).send({ decision: 'Declined', reason: 'again' })).status).toBe(409);

    // A partner cannot use insurer endpoints.
    expect((await request(app).post(`/api/insurer/requests/${no}/binding`).set(auth(partner)).send({ decision: 'approve', coverStart: '2026-12-10' })).status).toBe(403);
  });

  it('rules referral (WF-01 order): referred at submit, insurer decides first, then consent goes to binding', async () => {
    const { app, client, store } = setup();
    const partner = await signIn(app, client, 'FU-01');
    const submit = await request(app).post('/api/requests').set(auth(partner)).send(submitBody({ quote: { ...quote, prequal: [true, true, true, false, true] } }));
    expect(submit.body.status).toBe('Referred');
    const no = submit.body.requestNo;
    // No consent code while the referral is open: WF-01 has "Awaiting Referral Decision" open, not the consent send.
    expect((await request(app).post(`/api/requests/${no}/consent/send`).set(auth(partner))).status).toBe(409);
    expect(store.tasks.filter((t) => t.ref === no)).toEqual([]);

    const insurer = await signIn(app, client, 'IU-01');
    expect((await request(app).get('/api/insurer/queue?type=referrals').set(auth(insurer))).body.map((r: any) => r.requestNo)).toEqual([no]);
    const decided = await request(app).post(`/api/insurer/requests/${no}/referral-decision`).set(auth(insurer)).send({ decision: 'Approved', reason: 'Young driver accepted' });
    expect(decided.body.status).toBe('Awaiting consent');

    const sent = await request(app).post(`/api/requests/${no}/consent/send`).set(auth(partner));
    expect(sent.status).toBe(200);
    expect(store.tasks.at(-1)).toMatchObject({ workflow: 'WF-01', ref: no, taskName: 'Awaiting Consent Send', action: 'DONE' });
    const ok = await request(app).post(`/api/requests/${no}/consent/verify`).set(auth(partner)).send({ code: CONSENT_CODE });
    expect(ok.body).toMatchObject({ result: 'verified', status: 'Binding' });
    const detail = await request(app).get(`/api/requests/${no}`).set(auth(partner));
    expect(detail.body.timeline.map((e: any) => e.key)).toEqual(expect.arrayContaining(['referred', 'referral-decided', 'consent-verified']));
  });

  it('a referred request saved as Awaiting consent before the order change shows in Referrals; the decision restarts consent', async () => {
    const { app, client, store } = setup();
    const partner = await signIn(app, client, 'FU-01');
    const no = (await request(app).post('/api/requests').set(auth(partner)).send(submitBody({ quote: { ...quote, prequal: [true, true, true, false, true] } }))).body.requestNo;
    const old = (await store.getRequest(no))!;
    await store.saveRequest({ ...old, status: 'Awaiting consent', timeline: old.timeline.filter((e) => e.key !== 'referred'), consent: { ...old.consent, rounds: 1, sentAt: NOW.toISOString() } });
    expect((await request(app).post(`/api/requests/${no}/consent/send`).set(auth(partner))).status).toBe(409);

    const insurer = await signIn(app, client, 'IU-01');
    expect((await request(app).get('/api/insurer/queue?type=referrals').set(auth(insurer))).body.map((r: any) => r.requestNo)).toEqual([no]);
    expect((await request(app).post(`/api/insurer/requests/${no}/referral-decision`).set(auth(insurer)).send({ decision: 'Approved', reason: 'Accepted' })).body.status).toBe('Awaiting consent');
    expect((await store.getRequest(no))!.consent).toMatchObject({ rounds: 0, attemptsLeft: 3 });
    // The first code after the decision completes "Awaiting Consent Send", so WorkHub24 sends the SMS.
    expect((await request(app).post(`/api/requests/${no}/consent/send`).set(auth(partner))).status).toBe(200);
    expect(store.tasks.at(-1)).toMatchObject({ ref: no, taskName: 'Awaiting Consent Send' });
  });

  it.each([
    ['Approved', undefined, 'Awaiting consent', {}],
    ['Declined', undefined, 'Declined', {}]
  ] as const)('referral %s: referralResult goes on the WF-01 card, then "Awaiting Referral Decision" is completed', async (decision, loadingPct, status, extraFields) => {
    const { app, client, store } = setup();
    const partner = await signIn(app, client, 'FU-01');
    const no = (await request(app).post('/api/requests').set(auth(partner)).send(submitBody({ agreement: 'No', disagreement: 'Too high' }))).body.requestNo;
    const insurer = await signIn(app, client, 'IU-01');
    const res = await request(app).post(`/api/insurer/requests/${no}/referral-decision`).set(auth(insurer)).send({ decision, loadingPct, reason: 'Checked' });
    expect(res.body.status).toBe(status);
    const [review, result] = store.tasks.slice(-2);
    expect(review).toMatchObject({ workflow: 'WF-03', taskName: 'Underwriter Review', fields: { result: decision } });
    expect(result).toEqual({ workflow: 'WF-01', ref: no, taskName: 'Awaiting Referral Decision', action: 'DONE', comment: 'Dilani Wickramasinghe', fields: { referralResult: decision, ...extraFields }, waitMs: 8_000 });
    // No loading: d_premium is left as it was.
    expect(result.fields).not.toHaveProperty('d_premium');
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
    expect(overview.body).toMatchObject({
      openSubmissions: 2, quotesToday: 2, pipeline: { awaitingConsent: { count: 2 }, documentsPending: { count: 0 }, awaitingPolicy: { count: 0 } },
      // Fake directory: Bank of Ceylon Colombo 02, Kandy City and Head office.
      branches: { count: 3, note: 'Across 1 partner' },
      averageTurnaround: { minutes: null, label: '—' }
    });
    const queue = await request(app).get('/api/asib/queue').set(auth(asib));
    expect(queue.body[0].pathway).toBe('Macro');

    const patched = await request(app).put('/api/asib/insurers/INS-B').set(auth(asib)).send({ pricingMethod: 'API' });
    expect(patched.body).toMatchObject({ code: 'INS-B', pricingMethod: 'API' });
    const priced = await request(app).post('/api/quotes/price').set(auth(partner)).send(quote);
    expect(priced.body.quotes).toHaveLength(6);
    expect(priced.body.unavailable).toEqual([{ insurerCode: 'INS-B', insurerName: 'Orient Insurance', reason: 'Orient Insurance pricing API is not configured.' }]);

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
    expect(priced.body.unavailable).toContainEqual({ insurerCode: 'INS-A', insurerName: 'Fairfirst Insurance', reason: 'Insurer workbook could not price this vehicle.' });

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
    expect(store.tasks.at(-1)).toMatchObject({ workflow: 'WF-04', taskName: 'Approve Version', action: 'DONE', comment: 'Ravindu Kumarasinghe', fields: { approvalResult: 'Approved' } });

    const partner = await signIn(app, client, 'FU-01');
    const priced = await request(app).post('/api/quotes/price').set(auth(partner)).send(quote);
    const a = priced.body.quotes.find((q: any) => q.insurerCode === 'INS-A' && q.plan === 'COMP');
    expect(a.pricingVersion).toBe('INS-A-v2');
    expect(a.base).toBe(200_000);
    const motorcycle = await request(app).post('/api/quotes/price').set(auth(partner)).send({ ...quote, category: 'Motorcycle', value: 1_000_000, addOns: [] });
    expect(motorcycle.body.quotes.find((q: any) => q.insurerCode === 'INS-A' && q.plan === 'COMP').base).toBe(36_000);
  });
});

/** Takes one Fairfirst (INS-A) request to Policy issued; returns the tokens used and the policy number. */
async function issuedPolicy(app: any, client: FakeWorkHub24Client) {
  const partner = await signIn(app, client, 'FU-01');
  const no = (await request(app).post('/api/requests').set(auth(partner)).send(submitBody())).body.requestNo;
  await request(app).post(`/api/requests/${no}/consent/send`).set(auth(partner));
  expect((await request(app).post(`/api/requests/${no}/consent/verify`).set(auth(partner)).send({ code: CONSENT_CODE })).body.status).toBe('Binding');
  const insurer = await signIn(app, client, 'IU-01');
  await request(app).post(`/api/insurer/requests/${no}/binding`).set(auth(insurer)).send({ decision: 'approve', coverStart: '2026-12-10' });
  const asib = await signIn(app, client, 'AU-01');
  await request(app).post(`/api/asib/requests/${no}/documents`).set(auth(asib)).send({ photos: true, valuation: true, proposal: true });
  const upload = await request(app).post(`/api/insurer/requests/${no}/policy`).set(auth(insurer))
    .field('policyNo', 'A/MV/26/000101').field('startDate', '2026-12-10').field('endDate', '2027-12-09')
    .attach('policyPdf', Buffer.from('%PDF-1.4'), { filename: 'policy.pdf', contentType: 'application/pdf' });
  expect(upload.body.status).toBe('Policy issued');
  return { partner, insurer, asib, policyNo: 'A/MV/26/000101', path: '/api/insurer/policies/A%2FMV%2F26%2F000101/update' };
}

describe('Policy updates from insurers (portal)', () => {
  it('a new policy is Active, issued, with no changes', async () => {
    const { app, client } = setup();
    const { partner, policyNo } = await issuedPolicy(app, client);
    const p = (await request(app).get(`/api/policies/${encodeURIComponent(policyNo)}`).set(auth(partner))).body;
    expect(p).toMatchObject({ policyStatus: 'Active', updateSource: 'Issued', lastUpdatedBy: 'Dilani Wickramasinghe', lastUpdatedAt: NOW.toISOString(), history: [] });
  });

  it('Renewal needs new dates and sets Renewed; the ds_policy row, history and audit are updated', async () => {
    const { app, client, store } = setup();
    const { insurer, partner, asib, policyNo, path } = await issuedPolicy(app, client);
    const missing = await request(app).post(path).set(auth(insurer)).field('change', 'Renewal').field('note', 'Renewed for 2028');
    expect(missing.status).toBe(422);
    expect(missing.body.error.fields).toMatchObject({ startDate: 'Enter the renewed start date.', endDate: 'Enter the renewed end date.' });

    const res = await request(app).post(path).set(auth(insurer))
      .field('change', 'Renewal').field('startDate', '2027-12-10').field('endDate', '2028-12-09').field('premium', '255000').field('note', 'Renewed for another year')
      .attach('document', Buffer.from('%PDF-1.4 renewal'), { filename: 'renewal.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ policyStatus: 'Renewed', startDate: '2027-12-10', endDate: '2028-12-09', premium: 255_000, updateSource: 'Portal', lastUpdatedBy: 'Dilani Wickramasinghe' });
    expect(res.body.history).toEqual([expect.objectContaining({ change: 'Renewal', source: 'Portal', fromStatus: 'Active', toStatus: 'Renewed', by: 'Dilani Wickramasinghe', note: 'Renewed for another year', documentUrl: expect.stringMatching(/^http:\/\/localhost:4000\/uploads\/gateway\//) })]);
    const stored = await store.getPolicy(policyNo);
    expect(stored).toMatchObject({ policyStatus: 'Renewed', endDate: '2028-12-09', premium: 255_000 });
    // Partner and ASIB see the change.
    expect((await request(app).get(`/api/policies/${encodeURIComponent(policyNo)}`).set(auth(partner))).body.history).toHaveLength(1);
    expect((await request(app).get(`/api/policies/${encodeURIComponent(policyNo)}`).set(auth(asib))).body.policyStatus).toBe('Renewed');
    expect((await store.listAudit())[0]).toMatchObject({ action: 'Policy renewal', record: policyNo, role: 'Insurer', who: 'Dilani Wickramasinghe' });
  });

  it('Endorsement sets Endorsed and may change only the premium', async () => {
    const { app, client } = setup();
    const { insurer, path } = await issuedPolicy(app, client);
    const res = await request(app).post(path).set(auth(insurer)).field('change', 'Endorsement').field('premium', '260000').field('note', 'Named driver added');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ policyStatus: 'Endorsed', premium: 260_000, startDate: '2026-12-10', endDate: '2027-12-09' });
    expect(res.body.history[0]).toMatchObject({ change: 'Endorsement', fromStatus: 'Active', toStatus: 'Endorsed' });
    expect(res.body.history[0]).not.toHaveProperty('documentUrl');
  });

  it('Cancellation sets Cancelled; a cancelled policy cannot be changed again', async () => {
    const { app, client } = setup();
    const { insurer, path } = await issuedPolicy(app, client);
    expect((await request(app).post(path).set(auth(insurer)).field('change', 'Cancellation').field('premium', '1').field('note', 'x')).status).toBe(422);
    const res = await request(app).post(path).set(auth(insurer)).field('change', 'Cancellation').field('note', 'Vehicle sold');
    expect(res.body).toMatchObject({ policyStatus: 'Cancelled', premium: 240_565 });
    const again = await request(app).post(path).set(auth(insurer)).field('change', 'Endorsement').field('note', 'late');
    expect(again.status).toBe(409);
  });

  it('validates the change type, note, dates, premium and document type', async () => {
    const { app, client } = setup();
    const { insurer, path } = await issuedPolicy(app, client);
    expect((await request(app).post(path).set(auth(insurer)).field('change', 'Transfer').field('note', 'x')).status).toBe(422);
    const noNote = await request(app).post(path).set(auth(insurer)).field('change', 'Endorsement');
    expect(noNote.body.error.fields.note).toBe('Describe the change.');
    const badDates = await request(app).post(path).set(auth(insurer)).field('change', 'Endorsement').field('endDate', '2026-12-01').field('note', 'x');
    expect(badDates.body.error.fields.endDate).toBe('Must be after the start date');
    const early = await request(app).post(path).set(auth(insurer)).field('change', 'Renewal').field('startDate', '2026-12-10').field('endDate', '2027-12-09').field('note', 'x');
    expect(early.body.error.fields.startDate).toBe('The renewal must start after the current start date.');
    expect((await request(app).post(path).set(auth(insurer)).field('change', 'Endorsement').field('premium', '-5').field('note', 'x')).body.error.fields.premium).toBe('Enter a premium above zero.');
    const png = await request(app).post(path).set(auth(insurer)).field('change', 'Endorsement').field('note', 'x')
      .attach('document', Buffer.from('png'), { filename: 'e.png', contentType: 'image/png' });
    expect(png.status).toBe(422);
  });

  it('only the policy\'s own insurer can update it: another insurer gets not found; partner and ASIB are refused', async () => {
    const { app, client, store } = setup();
    const { partner, asib, path, policyNo } = await issuedPolicy(app, client);
    const orient = await signIn(app, client, 'IU-02');
    const other = await request(app).post(path).set(auth(orient)).field('change', 'Endorsement').field('note', 'x');
    expect(other.status).toBe(404);
    expect((await request(app).post(path).set(auth(partner)).field('change', 'Endorsement').field('note', 'x')).status).toBe(403);
    expect((await request(app).post(path).set(auth(asib)).field('change', 'Endorsement').field('note', 'x')).status).toBe(403);
    expect((await store.getPolicy(policyNo))!.policyStatus).toBe('Active');
  });

  it('a policy past its end date reads as Expired', async () => {
    const { app, client, gateway } = setup();
    const { partner, policyNo } = await issuedPolicy(app, client);
    (gateway as unknown as { now: () => Date }).now = () => new Date('2027-12-20T04:00:00Z');
    expect((await request(app).get(`/api/policies/${encodeURIComponent(policyNo)}`).set(auth(partner))).body.policyStatus).toBe('Expired');
  });

  it('dashboard commission is net premium x the insurer rate (Fairfirst 10%)', async () => {
    const { app, client } = setup();
    const { partner } = await issuedPolicy(app, client);
    const [policy] = (await request(app).get('/api/policies').set(auth(partner))).body;
    const req = (await request(app).get(`/api/requests/${policy.requestNo}`).set(auth(partner))).body;
    expect(req.quote.net).toBeLessThan(policy.premium);
    const dash = (await request(app).get('/api/partner/dashboard?period=month').set(auth(partner))).body;
    expect(dash.kpis.premiumEarned).toBe(policy.premium);
    expect(dash.kpis.commissionEarned).toBe(Math.round(req.quote.net * 10) / 100);
    expect(dash.insurers.find((i: any) => i.insurerCode === 'INS-A').commission).toBe(dash.kpis.commissionEarned);
  });

  it('system audit rows use the WorkHub24 role option System', async () => {
    const { app, client, store } = setup();
    await issuedPolicy(app, client);
    const system = (await store.listAudit()).filter((a) => a.who === 'System');
    expect(system.length).toBeGreaterThan(0);
    expect(system.every((a) => a.role === 'System')).toBe(true);
    // Every row has a recordType; user rows carry the user code.
    const rows = await store.listAudit();
    expect(rows.find((a) => a.action === 'Created quote')).toMatchObject({ userCode: 'FU-01', recordType: 'Quote' });
    expect(rows.find((a) => a.action === 'Uploaded policy')).toMatchObject({ userCode: 'IU-01', recordType: 'Policy' });
    expect(rows.find((a) => a.action === 'Cover note issued')).toMatchObject({ recordType: 'Request' });
    expect(rows.find((a) => a.action === 'Cover note issued')).not.toHaveProperty('userCode');
  });
});
