/**
 * Gateway v2 end-to-end run, through the real Express routes and GatewayService (round 2 flow):
 *   1. Partner signs in (/login, User ID)          7. Policy upload refused while documents are pending
 *   2. POST /api/quotes/price (every insurer)       8. ASIB marks photos, valuation, proposal received
 *   3. POST /api/requests (chosen quote)               (Documents pending until the third; then the
 *   4. Consent code sent                               "Awaiting Documents" task is done: Awaiting policy)
 *   5. Customer consent verified -> Binding         9. Insurer uploads policy PDF (Awaiting Policy Upload)
 *   6. Insurer approves binding (Input task,       10. Request status is "Policy issued", policy visible
 *      f_bindingResult, DONE): cover note issued,  11. Management user (All branches) opens the dashboard
 *      status Documents pending                        and cannot quote
 *
 *   Round 3:
 *  12. Insurer updates the issued policy on the portal (Endorsement: premium, note, PDF) -> Endorsed
 *
 *  14. Referral stage: a quote the rating rules refer (2008, driver 22, 2 claims): consent -> Referred ->
 *      underwriter approves with a 15% loading -> the request continues to binding
 *  15. Pricing stage: AU-01 uploads docs/pricing/Fairfirst_Motor_Pricing_2027.01.xlsx as INS-A-2027.01 (12 of 12,
 *      positive change), AU-02 approves, the version is Live and the standard INS-A COMP quote is 263,771
 *
 *   E2E_STOP_AFTER=consent|binding|documents|policy|referral|pricing stops the run after that stage (pricing,
 *   the last, is the full run). E2E_ONLY=referral|pricing runs only that stage (no main flow).
 *   On a failure (live mode) the step, our endpoint and the WorkHub24 call that failed (method, path with the
 *   tenant masked, HTTP status, first 500 characters of the body with mobiles, codes and tokens masked) are
 *   printed, then the run stops.
 *
 *   Users: E2E_PARTNER (FU-01), E2E_INSURER (IU-01), E2E_ASIB_DOCS (AU-01), E2E_MANAGER (FU-03).
 *
 *   npm run e2e                  mock mode (default): in-memory store, fake user directory. Writes nothing.
 *   GATEWAY_MODE=wh24 npm run e2e -- --live
 *                                WorkHub24 mode: real WF-02 sign-ins, WF-01 card, ds_quote, tasks.
 *                                Refuses to start until backend/config/gateway-wh24.json has no
 *                                TODO_FROM_REN left, and needs --live so it is never run by accident.
 *
 * Never prints secrets, sign-in or consent codes, or full mobile numbers.
 */
import request from 'supertest';
import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { config } from '../src/config.js';
import { loadGatewayWh24Config, placeholdersLeft } from '../src/gateway/wh24/gatewayConfig.js';

const live = config.GATEWAY_MODE === 'wh24';
if (live) {
  const left = placeholdersLeft(loadGatewayWh24Config());
  if (left.length) {
    console.error(`GATEWAY_MODE=wh24: ${left.length} TODO_FROM_REN placeholders left in backend/config/gateway-wh24.json. Nothing was sent.`);
    for (const path of left) console.error(`  TODO_FROM_REN  ${path}`);
    process.exit(2);
  }
  // Real SMS go to the customer mobile: only the number in backend/.env.local, never a default.
  if (!process.env.E2E_CUSTOMER_MOBILE?.trim()) {
    console.error('GATEWAY_MODE=wh24: set E2E_CUSTOMER_MOBILE in backend/.env.local (the only number the live run may send SMS to). Nothing was sent.');
    process.exit(2);
  }
  if (!process.argv.includes('--live')) {
    console.error('GATEWAY_MODE=wh24 writes to WorkHub24. Re-run with --live to confirm. Nothing was sent.');
    process.exit(2);
  }
}

// Imported only after the WorkHub24 check: src/app.ts builds its default app (and store) when loaded.
const { createApp, createGatewayStore } = await import('../src/app.js');
const { DEFAULT_PRICING_WORKBOOK, InsurerRegistry } = await import('../src/gateway/insurers/registry.js');
const { CoverNoteStore } = await import('../src/gateway/coverNote.js');
const { GatewayService } = await import('../src/gateway/service.js');
const { Wh24Rest, wh24Trace } = await import('../src/gateway/wh24/rest.js');
const { maskSecrets } = await import('../src/gateway/wh24/probeViews.js');
const { FakeWorkHub24Client } = await import('../src/wh24/fakeClient.js');
const { HttpWorkHub24Client } = await import('../src/wh24/httpClient.js');
const { MemoryOffersRepository, MemoryOtpAttemptsRepository } = await import('../src/services/offersStore.js');
const { getChallengeCardId } = await import('../src/auth/loginChallenges.js');

const PARTNER = process.env.E2E_PARTNER ?? 'FU-01';
const INSURER = process.env.E2E_INSURER ?? 'IU-01';
const INSURER_CODE = process.env.E2E_INSURER_CODE ?? 'INS-A';
const ASIB_DOCS = process.env.E2E_ASIB_DOCS ?? 'AU-01';
const MANAGER = process.env.E2E_MANAGER ?? 'FU-03';
/** Live: only E2E_CUSTOMER_MOBILE (checked above). Mock: a test number; nothing is sent. */
const CUSTOMER_MOBILE = process.env.E2E_CUSTOMER_MOBILE?.trim() || (live ? '' : '0770000099');
const PRICING_UPLOADER = process.env.E2E_ASIB_UPLOADER ?? 'AU-01';
const PRICING_APPROVER = process.env.E2E_ASIB_APPROVER ?? 'AU-02';
const PRICING_VERSION = process.env.E2E_PRICING_VERSION ?? 'INS-A-2027.01';
const FAIRFIRST_2027 = fileURLToPath(new URL('../../docs/pricing/Fairfirst_Motor_Pricing_2027.01.xlsx', import.meta.url));

// Mock mode keeps the consent code in memory for the script; it is never printed.
let lastConsentCode = '';
const directory = live ? new HttpWorkHub24Client() : new FakeWorkHub24Client();
const store = createGatewayStore();
// Mock mode writes cover notes to a temporary folder; WorkHub24 mode keeps them in backend/data/cover-notes.
const gateway = new GatewayService(store, new InsurerRegistry(), live ? {} : {
  codeGenerator: () => (lastConsentCode = String(Math.floor(100000 + Math.random() * 900000))),
  coverNotes: new CoverNoteStore(mkdtempSync(join(tmpdir(), 'ibg-e2e-cover-notes-')), config.BACKEND_PUBLIC_URL, 'e2e-mock-secret')
});
const makeApp = () => createApp({ wh24Client: directory, offersRepository: new MemoryOffersRepository(), otpAttemptsRepository: new MemoryOtpAttemptsRepository(), gateway });
const app = makeApp();
// /login allows 5 sign-ins a minute per client: every 4 sign-ins go through a new app instance (same gateway,
// directory and session store), so the limit stays as it is.
const signInApps = [app];
let signIns = 0;
const rest = live ? new Wh24Rest({ baseUrl: config.WH24_BASE_URL, tenant: config.WH24_TENANT_ID, clientId: config.WH24_CLIENT_ID, clientSecret: config.WH24_CLIENT_SECRET, grantType: config.WH24_GRANT_TYPE }) : null;

interface Row { step: string; result: 'PASS' | 'FAIL' | 'STOP'; detail: string }
const rows: Row[] = [];

class StepFailure extends Error {}
class StopAfter extends Error {}

/** Stages in run order: the main flow (consent .. policy), then referral, then pricing. */
const STAGES = ['consent', 'binding', 'documents', 'policy', 'referral', 'pricing'] as const;
const STOP_AFTER = (process.env.E2E_STOP_AFTER ?? 'pricing').trim().toLowerCase();
/** E2E_ONLY=referral|pricing runs just that stage (after the partner signs in), without the main flow. */
const ONLY = (process.env.E2E_ONLY ?? '').trim().toLowerCase();
if (!(STAGES as readonly string[]).includes(STOP_AFTER) || (ONLY && ONLY !== 'referral' && ONLY !== 'pricing')) {
  console.error(`E2E_STOP_AFTER must be one of ${STAGES.join(', ')}; E2E_ONLY must be referral or pricing. Nothing was sent.`);
  process.exit(2);
}
/** Ends the run after this stage when E2E_STOP_AFTER names it ("pricing", the last, runs everything). */
function stage(name: (typeof STAGES)[number]) {
  if (STOP_AFTER === name && name !== 'pricing') throw new StopAfter(name);
}

const mask = (text: string) => maskSecrets(text, config.WH24_TENANT_ID || undefined);
/** The request the run is on, printed with every passed step. */
const progress: { requestNo?: string; status?: string } = {};
/** Our last endpoint call (method and path), printed when a step fails. */
let lastEndpoint = '';

async function step(name: string, fn: () => Promise<string>) {
  wh24Trace.error = undefined;
  lastEndpoint = '';
  try {
    const detail = await fn();
    rows.push({ step: name, result: 'PASS', detail });
    const where = progress.requestNo ? `  [${progress.requestNo} · ${progress.status ?? '?'}]` : '';
    console.log(`PASS  ${name}${where}  ${mask(detail)}`);
  } catch (error) {
    const detail = mask(error instanceof Error ? error.message : String(error));
    rows.push({ step: name, result: 'FAIL', detail });
    console.log(`FAIL  ${name}  ${detail}`);
    console.log(`      our endpoint:  ${lastEndpoint || '(none called)'}`);
    if (progress.requestNo) console.log(`      request:       ${progress.requestNo} · ${progress.status ?? '?'}`);
    const failed = wh24Trace.error;
    if (failed) {
      console.log(`      WorkHub24 call: ${failed.method} ${mask(failed.path)} -> HTTP ${failed.status}`);
      console.log(`      WorkHub24 body: ${mask(failed.body) || '(empty)'}`);
    } else if (live) {
      console.log(`      WorkHub24 call: no failed WorkHub24 REST call recorded${wh24Trace.path ? ` (last call ${wh24Trace.method} ${mask(wh24Trace.path)})` : ''}`);
    }
    throw new StepFailure(detail);
  }
}

function expectStatus(res: request.Response, status: number, what: string) {
  const req = (res as unknown as { req?: { method?: string; path?: string } }).req;
  if (req?.method) lastEndpoint = `${req.method} ${req.path ?? ''}`;
  if (res.status !== status) throw new Error(`${what}: HTTP ${res.status} ${JSON.stringify(res.body?.error ?? res.body).slice(0, 300)}`);
}

/** The sign-in code, read back from the WF-02 card the backend created (what the SMS carries). */
async function wf02Code(challengeId: string): Promise<string> {
  const cardId = getChallengeCardId(challengeId);
  if (!cardId) throw new Error('WF-02 card id is unavailable for this sign-in challenge.');
  if (directory instanceof FakeWorkHub24Client) {
    const card = (directory as unknown as { items: Map<string, { workflow: string; fields: Record<string, unknown> }> }).items.get(cardId);
    if (!card || card.workflow !== 'WF-02') throw new Error('WF-02 sign-in card was not found.');
    return String(card.fields.oTPCode ?? '');
  }
  const card = await rest!.getCard(config.WH24_WF02_ID, cardId);
  return String(card.oTPCode ?? '');
}

/** Each user signs in once per run; the token is reused by later stages. */
const tokens = new Map<string, string>();
async function tokenFor(userCode: string, next: string): Promise<string> {
  const known = tokens.get(userCode);
  if (known) return known;
  const n = Math.floor(signIns++ / 4);
  while (signInApps.length <= n) signInApps.push(makeApp());
  const token = await signIn(userCode, next, signInApps[n]!);
  tokens.set(userCode, token);
  return token;
}

async function signIn(userCode: string, next: string, via: typeof app = app): Promise<string> {
  const sent = await request(via).post('/api/auth/request-otp').send({ mode: 'emp', value: userCode, next });
  expectStatus(sent, 200, 'request-otp');
  const verified = await request(via).post('/api/auth/verify-otp').send({ challengeId: sent.body.challengeId, code: await wf02Code(sent.body.challengeId) });
  expectStatus(verified, 200, 'verify-otp');
  return verified.body.token as string;
}

/** The consent code: in memory (mock) or from the WF-01 card field WorkHub24 sends by SMS (live). */
async function consentCode(requestNo: string): Promise<string> {
  if (!live) return lastConsentCode;
  const cfg = loadGatewayWh24Config();
  const r = await store.getRequest(requestNo);
  const card = await rest!.getCard(cfg.workflows['WF-01'], String(r?.cardId));
  return String(card[cfg.fields['WF-01'].e_consentCode] ?? '');
}

const quote = {
  policyType: 'Individual', category: 'Motor car', make: 'Toyota', model: 'Aqua', year: 2019, value: 8_000_000,
  driverAge: 34, usage: 'Private', claimsLast3Years: 0, addOns: ['SRCC', 'TERR', 'PA'], prequal: [true, true, true, true, true]
};

async function main() {
  console.log(`Gateway e2e · ${live ? 'WorkHub24 mode' : 'mock mode'} · partner ${PARTNER} · insurer ${INSURER} (${INSURER_CODE})\n`);
  let partner = '';
  let insurer = '';
  let requestNo = '';
  let asib = '';
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  await step('Partner signs in (/login)', async () => {
    partner = await tokenFor(PARTNER, '/p/home');
    return `${PARTNER} signed in`;
  });

  await step('Price (POST /api/quotes/price)', async () => {
    let uploadedVersion = '';
    if (!live) {
      const uploader = await tokenFor(PRICING_UPLOADER, '/a/pricing');
      const workbook = await readFile(DEFAULT_PRICING_WORKBOOK);
      const upload = await request(app).post('/api/pricing-versions').set(auth(uploader))
        .field('insurerCode', 'INS-A')
        .field('version', `INS-A-e2e-${Date.now()}`)
        .attach('file', workbook, { filename: 'Insurer_A_Motor_Pricing.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      expectStatus(upload, 200, 'pricing workbook upload');
      if (upload.body.status !== 'Testing' || upload.body.test.failed !== 0) throw new Error('Fairfirst Insurance workbook did not pass all 12 tests.');
      uploadedVersion = upload.body.version;

      const approver = await tokenFor(PRICING_APPROVER, '/a/pricing');
      const approval = await request(app).post(`/api/pricing-versions/${upload.body.id}/approve`).set(auth(approver)).send({ decision: 'approve' });
      expectStatus(approval, 200, 'pricing workbook approval');
      if (approval.body.status !== 'Live') throw new Error('Fairfirst Insurance workbook did not become Live.');
    }

    const res = await request(app).post('/api/quotes/price').set(auth(partner)).send(quote);
    expectStatus(res, 200, 'price');
    const mine = res.body.quotes.find((q: { insurerCode: string; plan: string }) => q.insurerCode === INSURER_CODE && q.plan === 'COMP');
    if (!mine) throw new Error(`no ${INSURER_CODE} Comprehensive quote`);
    if (uploadedVersion && mine.pricingVersion !== uploadedVersion) throw new Error('Price did not use the newly approved workbook version.');
    return `${res.body.quotes.length} quotes; ${mine.insurerName} Comprehensive LKR ${mine.final.toLocaleString('en-US')} (${mine.pricingVersion})${uploadedVersion ? ' · uploaded and approved in this run' : ''}`;
  });

  if (!ONLY) {
    await step('Submit (POST /api/requests)', async () => {
      const res = await request(app).post('/api/requests').set(auth(partner)).send({
        quote,
        choice: { insurerCode: INSURER_CODE, plan: 'COMP' },
        customer: { name: 'E2E Test Customer', nic: '199012345678', mobile: CUSTOMER_MOBILE, address: 'Test address, Colombo' },
        vehicle: { registrationNo: 'E2E-0001', chassisNo: `E2E-${Date.now()}`, engineNo: 'E2E-ENG-1' },
        finance: { reference: 'E2E/REF/1' },
        agreement: 'Yes'
      });
      expectStatus(res, 200, 'submit');
      requestNo = res.body.requestNo;
      Object.assign(progress, { requestNo, status: res.body.status });
      if (res.body.status !== 'Awaiting consent') throw new Error(`status ${res.body.status}`);
      return `${requestNo} · Awaiting consent`;
    });

    await step('Customer OTP sent', async () => {
      const res = await request(app).post(`/api/requests/${requestNo}/consent/send`).set(auth(partner));
      expectStatus(res, 200, 'consent/send');
      return `to ${res.body.maskedMobile}, round ${res.body.round}`;
    });

    await step('Customer OTP verified', async () => {
      const code = await consentCode(requestNo);
      if (!/^\d{6}$/.test(code)) throw new Error('no 6-digit consent code (value not shown)');
      const res = await request(app).post(`/api/requests/${requestNo}/consent/verify`).set(auth(partner)).send({ code });
      expectStatus(res, 200, 'consent/verify');
      progress.status = res.body.status;
      if (res.body.result !== 'verified' || res.body.status !== 'Binding') throw new Error(`${res.body.result} / ${res.body.status}`);
      return 'Awaiting OTP Verification DONE (Verified) · status Binding';
    });

    stage('consent');

    await step('Insurer approves binding: cover note issued', async () => {
      insurer = await tokenFor(INSURER, '/i/bindings');
      const queue = await request(app).get('/api/insurer/queue?type=bindings').set(auth(insurer));
      expectStatus(queue, 200, 'queue');
      if (!queue.body.some((r: { requestNo: string }) => r.requestNo === requestNo)) throw new Error('request not in the insurer binding queue');
      const res = await request(app).post(`/api/insurer/requests/${requestNo}/binding`).set(auth(insurer)).send({ decision: 'approve', coverStart: new Date().toISOString().slice(0, 10), note: 'e2e' });
      expectStatus(res, 200, 'binding');
      progress.status = res.body.status;
      if (res.body.status !== 'Documents pending') throw new Error(`status ${res.body.status}`);
      const note = res.body.coverNote as { no: string; url: string } | undefined;
      if (!note || note.no !== `CN-${requestNo}`) throw new Error('no cover note in the binding response');
      const url = new URL(note.url);
      const pdf = await request(app).get(`${url.pathname}${url.search}`);
      expectStatus(pdf, 200, 'cover note download');
      if (!Buffer.isBuffer(pdf.body) || pdf.body.subarray(0, 5).toString() !== '%PDF-') throw new Error('cover note is not a PDF');
      return `Binding Approval DONE (f_bindingResult Approved) · ${note.no} (${pdf.body.length} bytes, signed link) · Documents pending`;
    });

    stage('binding');

    await step('Policy upload refused before documents', async () => {
      const start = new Date().toISOString().slice(0, 10);
      const res = await request(app).post(`/api/insurer/requests/${requestNo}/policy`).set(auth(insurer))
        .field('policyNo', `E2E/${requestNo}`).field('startDate', start).field('endDate', start)
        .attach('policyPdf', Buffer.from('%PDF-1.4 e2e'), { filename: 'e2e-policy.pdf', contentType: 'application/pdf' });
      if (res.status !== 409 || res.body?.error?.code !== 'NOT_READY') throw new Error(`expected 409 NOT_READY, got HTTP ${res.status}`);
      const uploads = await request(app).get('/api/insurer/queue?type=uploads').set(auth(insurer));
      if (uploads.body.some((r: { requestNo: string }) => r.requestNo === requestNo)) throw new Error('request is in the upload queue too early');
      return '409 NOT_READY · not in the upload queue';
    });

    await step('ASIB marks documents received', async () => {
      asib = await tokenFor(ASIB_DOCS, '/a/queue');
      const seen: string[] = [];
      for (const key of ['photos', 'valuation', 'proposal'] as const) {
        const res = await request(app).post(`/api/asib/requests/${requestNo}/documents`).set(auth(asib)).send({ [key]: true });
        expectStatus(res, 200, `documents ${key}`);
        const expected = key === 'proposal' ? 'Awaiting policy' : 'Documents pending';
        if (res.body.status !== expected) throw new Error(`after ${key}: status ${res.body.status}, expected ${expected}`);
        progress.status = res.body.status;
        seen.push(`${key} -> ${res.body.status}`);
      }
      return `${seen.join(' · ')} (Awaiting Documents DONE)`;
    });

    stage('documents');

    await step('Insurer uploads policy', async () => {
      const uploads = await request(app).get('/api/insurer/queue?type=uploads').set(auth(insurer));
      if (!uploads.body.some((r: { requestNo: string }) => r.requestNo === requestNo)) throw new Error('request not in the upload queue');
      const start = new Date().toISOString().slice(0, 10);
      const end = new Date(Date.now() + 364 * 86_400_000).toISOString().slice(0, 10);
      const res = await request(app).post(`/api/insurer/requests/${requestNo}/policy`).set(auth(insurer))
        .field('policyNo', `E2E/${requestNo}`).field('startDate', start).field('endDate', end)
        .attach('policyPdf', Buffer.from('%PDF-1.4 e2e'), { filename: 'e2e-policy.pdf', contentType: 'application/pdf' });
      expectStatus(res, 200, 'policy upload');
      progress.status = res.body.status;
      return `Awaiting Policy Upload DONE · policy ${res.body.policyNo}`;
    });

    await step('Status is Policy issued', async () => {
      const res = await request(app).get(`/api/requests/${requestNo}`).set(auth(partner));
      expectStatus(res, 200, 'request detail');
      if (res.body.status !== 'Policy issued') throw new Error(`status ${res.body.status}`);
      const labels = (res.body.timeline as { label: string }[]).map((e) => e.label);
      for (const label of ['Cover note issued', 'Vehicle photos received', 'Valuation report received', 'Signed proposal received', 'Policy issued']) {
        if (!labels.includes(label)) throw new Error(`timeline has no "${label}"`);
      }
      const policies = await request(app).get('/api/policies').set(auth(partner));
      if (!policies.body.some((p: { requestNo: string }) => p.requestNo === requestNo)) throw new Error('policy not listed for the partner');
      return `${requestNo} · Policy issued · timeline complete · policy visible to the partner`;
    });

    await step('Insurer updates the policy (portal endorsement)', async () => {
      const policyNo = `E2E/${requestNo}`;
      const res = await request(app).post(`/api/insurer/policies/${encodeURIComponent(policyNo)}/update`).set(auth(insurer))
        .field('change', 'Endorsement').field('premium', '250000').field('note', 'e2e endorsement: named driver added')
        .attach('document', Buffer.from('%PDF-1.4 e2e endorsement'), { filename: 'e2e-endorsement.pdf', contentType: 'application/pdf' });
      expectStatus(res, 200, 'policy update');
      if (res.body.policyStatus !== 'Endorsed' || res.body.updateSource !== 'Portal') throw new Error(`policy ${res.body.policyStatus} / ${res.body.updateSource}`);
      const seen = await request(app).get(`/api/policies/${encodeURIComponent(policyNo)}`).set(auth(partner));
      expectStatus(seen, 200, 'policy detail');
      const last = seen.body.history?.at(-1);
      if (seen.body.policyStatus !== 'Endorsed' || last?.change !== 'Endorsement' || !last?.documentUrl) throw new Error('the partner does not see the endorsement in the policy history');
      return `${policyNo}: Active -> Endorsed · premium LKR ${seen.body.premium.toLocaleString('en-US')} · history and document visible to the partner`;
    });

    await step('Management user: dashboard, no quoting', async () => {
      const manager = await tokenFor(MANAGER, '/p/dashboard');
      const dash = await request(app).get('/api/partner/dashboard?period=month').set(auth(manager));
      expectStatus(dash, 200, 'dashboard');
      if (!dash.body.scope?.allBranches) throw new Error(`${MANAGER} is not an All branches user`);
      const price = await request(app).post('/api/quotes/price').set(auth(manager)).send(quote);
      if (price.status !== 403 || price.body?.error?.code !== 'NOT_AUTHORISED') throw new Error(`price: expected 403 NOT_AUTHORISED, got HTTP ${price.status}`);
      const k = dash.body.kpis;
      return `${MANAGER}: ${k.policiesCompleted} completed, ${k.policiesPending} pending, turnaround ${k.averageTurnaround.label} · price refused (403)`;
    });

    stage('policy');
  }

  // ---------- Referral stage: a quote the rating rules refer, approved with a loading ----------
  if (!ONLY || ONLY === 'referral') {
    let referredNo = '';
    await step('Referral: submit a quote the rules refer (2008, driver 22, 2 claims)', async () => {
      const referQuote = { ...quote, year: 2008, driverAge: 22, claimsLast3Years: 2, addOns: [] };
      const res = await request(app).post('/api/requests').set(auth(partner)).send({
        quote: referQuote,
        choice: { insurerCode: INSURER_CODE, plan: 'COMP' },
        customer: { name: 'E2E Referral Customer', nic: '199112345678', mobile: CUSTOMER_MOBILE, address: 'Test address, Colombo' },
        vehicle: { registrationNo: 'E2E-0002', chassisNo: `E2E-R-${Date.now()}`, engineNo: 'E2E-ENG-2' },
        finance: { reference: 'E2E/REF/2' },
        agreement: 'Yes'
      });
      expectStatus(res, 200, 'submit');
      referredNo = res.body.requestNo;
      Object.assign(progress, { requestNo: referredNo, status: res.body.status });
      if (res.body.status !== 'Awaiting consent') throw new Error(`status ${res.body.status}`);
      return `${referredNo} · Awaiting consent (referral after consent)`;
    });

    await step('Referral: customer consent -> Referred', async () => {
      expectStatus(await request(app).post(`/api/requests/${referredNo}/consent/send`).set(auth(partner)), 200, 'consent/send');
      const code = await consentCode(referredNo);
      if (!/^\d{6}$/.test(code)) throw new Error('no 6-digit consent code (value not shown)');
      const res = await request(app).post(`/api/requests/${referredNo}/consent/verify`).set(auth(partner)).send({ code });
      expectStatus(res, 200, 'consent/verify');
      progress.status = res.body.status;
      if (res.body.status !== 'Referred') throw new Error(`after consent: ${res.body.status}, expected Referred`);
      return 'Awaiting OTP Verification DONE (Verified) · Referred to the underwriter';
    });

    await step('Referral: underwriter approves with a 15% loading', async () => {
      insurer = await tokenFor(INSURER, '/i/referrals');
      const queue = await request(app).get('/api/insurer/queue?type=referrals').set(auth(insurer));
      expectStatus(queue, 200, 'referral queue');
      if (!queue.body.some((r: { requestNo: string }) => r.requestNo === referredNo)) throw new Error('request not in the insurer referral queue');
      const res = await request(app).post(`/api/insurer/requests/${referredNo}/referral-decision`).set(auth(insurer)).send({ decision: 'Approved with loading', loadingPct: 15, reason: 'e2e: young driver, older vehicle' });
      expectStatus(res, 200, 'referral decision');
      progress.status = res.body.status;
      if (!['Binding', 'Awaiting consent'].includes(res.body.status)) throw new Error(`status ${res.body.status}`);
      return `Underwriter Review DONE · referralResult Approved with loading · d_premium LKR ${Number(res.body.revisedPremium).toLocaleString('en-US')} · Awaiting Referral Decision DONE · ${res.body.status}`;
    });

    await step('Referral: the request continues to binding', async () => {
      let detail = await request(app).get(`/api/requests/${referredNo}`).set(auth(partner));
      expectStatus(detail, 200, 'request detail');
      if (detail.body.status === 'Awaiting consent') {
        expectStatus(await request(app).post(`/api/requests/${referredNo}/consent/send`).set(auth(partner)), 200, 'consent/send');
        const res = await request(app).post(`/api/requests/${referredNo}/consent/verify`).set(auth(partner)).send({ code: await consentCode(referredNo) });
        expectStatus(res, 200, 'consent/verify');
        detail = await request(app).get(`/api/requests/${referredNo}`).set(auth(partner));
      }
      progress.status = detail.body.status;
      if (detail.body.status !== 'Binding') throw new Error(`status ${detail.body.status}, expected Binding`);
      const bindings = await request(app).get('/api/insurer/queue?type=bindings').set(auth(insurer));
      expectStatus(bindings, 200, 'binding queue');
      if (!bindings.body.some((r: { requestNo: string }) => r.requestNo === referredNo)) throw new Error('request not in the insurer binding queue');
      return `${referredNo}: Binding · premium LKR ${Number(detail.body.referral?.revisedPremium).toLocaleString('en-US')} · in the binding queue`;
    });

    stage('referral');
  }

  // ---------- Pricing stage: Fairfirst 2027.01 uploaded, tested, approved by a second person, live ----------
  if (!ONLY || ONLY === 'pricing') {
    let versionId = '';
    await step('Pricing: AU-01 uploads Fairfirst 2027.01 (12/12, price change)', async () => {
      const uploader = await tokenFor(PRICING_UPLOADER, '/a/pricing');
      const res = await request(app).post('/api/pricing-versions').set(auth(uploader))
        .field('insurerCode', 'INS-A').field('version', PRICING_VERSION)
        .attach('file', await readFile(FAIRFIRST_2027), { filename: 'Fairfirst_Motor_Pricing_2027.01.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      expectStatus(res, 200, 'pricing workbook upload');
      versionId = res.body.id;
      const t = res.body.test;
      if (res.body.status !== 'Testing' || t.passed !== 12 || t.total !== 12) throw new Error(`${t.passed} of ${t.total} passed, status ${res.body.status}`);
      const standard = t.cases?.[0];
      if (!(standard?.changePct > 0)) throw new Error(`no positive change on the standard case (${t.largestChange})`);
      return `${PRICING_VERSION}: 12 of 12 passed · standard case LKR ${standard.currentFinal?.toLocaleString('en-US')} -> ${standard.final.toLocaleString('en-US')} (+${standard.changePct}%) · largest ${t.largestChange}`;
    });

    await step('Pricing: AU-02 approves; the version is Live and prices 263,771', async () => {
      const approver = await tokenFor(PRICING_APPROVER, '/a/pricing');
      const res = await request(app).post(`/api/pricing-versions/${versionId}/approve`).set(auth(approver)).send({ decision: 'approve' });
      expectStatus(res, 200, 'pricing version approval');
      if (res.body.status !== 'Live') throw new Error(`status ${res.body.status}`);
      const priced = await request(app).post('/api/quotes/price').set(auth(partner)).send(quote);
      expectStatus(priced, 200, 'price');
      const mine = priced.body.quotes.find((q: { insurerCode: string; plan: string }) => q.insurerCode === 'INS-A' && q.plan === 'COMP');
      if (!mine) throw new Error('no INS-A Comprehensive quote');
      if (mine.final !== 263_771) throw new Error(`INS-A COMP standard quote is LKR ${mine.final}, expected 263,771 (${mine.pricingVersion})`);
      return `${PRICING_VERSION} Live (WF-04 Approve Version DONE, approvalResult Approved) · INS-A Comprehensive LKR 263,771`;
    });

    stage('pricing');
  }
}

main()
  .catch((error) => {
    if (error instanceof StopAfter) rows.push({ step: `Stopped after ${error.message} (E2E_STOP_AFTER)`, result: 'STOP', detail: progress.requestNo ? `${progress.requestNo} · ${progress.status}` : '' });
    else if (!(error instanceof StepFailure)) rows.push({ step: 'Unexpected error', result: 'FAIL', detail: mask(error instanceof Error ? error.message : String(error)) });
  })
  .finally(() => {
    console.log('\nStep | Result | Detail\n--- | --- | ---');
    for (const r of rows) console.log(`${r.step} | ${r.result} | ${mask(r.detail)}`);
    const failed = rows.some((r) => r.result === 'FAIL');
    const stopped = rows.find((r) => r.result === 'STOP');
    const steps = rows.filter((r) => r.result !== 'STOP');
    console.log(`\n${failed ? 'FAILED' : 'ALL PASSED'} (${steps.filter((r) => r.result === 'PASS').length}/${steps.length})${stopped ? ` · ${stopped.step}` : ''}`);
    process.exit(failed ? 1 : 0);
  });
