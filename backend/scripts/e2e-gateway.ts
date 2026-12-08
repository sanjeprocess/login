/**
 * Gateway v2 end-to-end run, through the real Express routes and GatewayService:
 *   1. Partner signs in (/login, User ID)          5. Customer consent verified -> Binding
 *   2. POST /api/quotes/price (every insurer)       6. Insurer signs in, approves binding (Binding Approval)
 *   3. POST /api/requests (chosen quote)            7. Insurer uploads policy PDF (Awaiting Policy Upload)
 *   4. Consent code sent                            8. Request status is "Policy issued", policy visible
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
import { readFile } from 'node:fs/promises';

import { createApp, createGatewayStore } from '../src/app.js';
import { config } from '../src/config.js';
import { DEFAULT_PRICING_WORKBOOK, InsurerRegistry } from '../src/gateway/insurers/registry.js';
import { GatewayService } from '../src/gateway/service.js';
import { loadGatewayWh24Config, placeholdersLeft } from '../src/gateway/wh24/gatewayConfig.js';
import { Wh24Rest } from '../src/gateway/wh24/rest.js';
import { FakeWorkHub24Client } from '../src/wh24/fakeClient.js';
import { HttpWorkHub24Client } from '../src/wh24/httpClient.js';
import { MemoryOffersRepository, MemoryOtpAttemptsRepository } from '../src/services/offersStore.js';
import { getChallengeCardId } from '../src/auth/loginChallenges.js';

const live = config.GATEWAY_MODE === 'wh24';
if (live) {
  const left = placeholdersLeft(loadGatewayWh24Config());
  if (left.length) {
    console.error(`GATEWAY_MODE=wh24: ${left.length} TODO_FROM_REN placeholders left in backend/config/gateway-wh24.json (first: ${left[0]}). Nothing was sent.`);
    process.exit(2);
  }
  if (!process.argv.includes('--live')) {
    console.error('GATEWAY_MODE=wh24 writes to WorkHub24. Re-run with --live to confirm. Nothing was sent.');
    process.exit(2);
  }
}

const PARTNER = process.env.E2E_PARTNER ?? 'FU-01';
const INSURER = process.env.E2E_INSURER ?? 'IU-01';
const INSURER_CODE = process.env.E2E_INSURER_CODE ?? 'INS-A';

// Mock mode keeps the consent code in memory for the script; it is never printed.
let lastConsentCode = '';
const directory = live ? new HttpWorkHub24Client() : new FakeWorkHub24Client();
const store = createGatewayStore();
const gateway = new GatewayService(store, new InsurerRegistry(), live ? {} : { codeGenerator: () => (lastConsentCode = String(Math.floor(100000 + Math.random() * 900000))) });
const app = createApp({ wh24Client: directory, offersRepository: new MemoryOffersRepository(), otpAttemptsRepository: new MemoryOtpAttemptsRepository(), gateway });
const rest = live ? new Wh24Rest({ baseUrl: config.WH24_BASE_URL, tenant: config.WH24_TENANT_ID, clientId: config.WH24_CLIENT_ID, clientSecret: config.WH24_CLIENT_SECRET, grantType: config.WH24_GRANT_TYPE }) : null;

interface Row { step: string; result: 'PASS' | 'FAIL'; detail: string }
const rows: Row[] = [];

class StepFailure extends Error {}

async function step(name: string, fn: () => Promise<string>) {
  try {
    const detail = await fn();
    rows.push({ step: name, result: 'PASS', detail });
    console.log(`PASS  ${name}  ${detail}`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    rows.push({ step: name, result: 'FAIL', detail });
    console.log(`FAIL  ${name}  ${detail}`);
    throw new StepFailure(detail);
  }
}

function expectStatus(res: request.Response, status: number, what: string) {
  if (res.status !== status) throw new Error(`${what}: HTTP ${res.status} ${JSON.stringify(res.body?.error ?? res.body).slice(0, 200)}`);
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

async function signIn(userCode: string, next: string): Promise<string> {
  const sent = await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: userCode, next });
  expectStatus(sent, 200, 'request-otp');
  const verified = await request(app).post('/api/auth/verify-otp').send({ challengeId: sent.body.challengeId, code: await wf02Code(sent.body.challengeId) });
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
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  await step('Partner signs in (/login)', async () => {
    partner = await signIn(PARTNER, '/p/home');
    return `${PARTNER} signed in`;
  });

  await step('Price (POST /api/quotes/price)', async () => {
    let uploadedVersion = '';
    if (!live) {
      const uploader = await signIn(process.env.E2E_ASIB_UPLOADER ?? 'AU-01', '/a/pricing');
      const workbook = await readFile(DEFAULT_PRICING_WORKBOOK);
      const upload = await request(app).post('/api/pricing-versions').set(auth(uploader))
        .field('insurerCode', 'INS-A')
        .field('version', `INS-A-e2e-${Date.now()}`)
        .attach('file', workbook, { filename: 'Insurer_A_Motor_Pricing.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      expectStatus(upload, 200, 'pricing workbook upload');
      if (upload.body.status !== 'Testing' || upload.body.test.failed !== 0) throw new Error('Insurer A workbook did not pass all 12 tests.');
      uploadedVersion = upload.body.version;

      const approver = await signIn(process.env.E2E_ASIB_APPROVER ?? 'AU-02', '/a/pricing');
      const approval = await request(app).post(`/api/pricing-versions/${upload.body.id}/approve`).set(auth(approver)).send({ decision: 'approve' });
      expectStatus(approval, 200, 'pricing workbook approval');
      if (approval.body.status !== 'Live') throw new Error('Insurer A workbook did not become Live.');
    }

    const res = await request(app).post('/api/quotes/price').set(auth(partner)).send(quote);
    expectStatus(res, 200, 'price');
    const mine = res.body.quotes.find((q: { insurerCode: string; plan: string }) => q.insurerCode === INSURER_CODE && q.plan === 'COMP');
    if (!mine) throw new Error(`no ${INSURER_CODE} Comprehensive quote`);
    if (uploadedVersion && mine.pricingVersion !== uploadedVersion) throw new Error('Price did not use the newly approved workbook version.');
    return `${res.body.quotes.length} quotes; ${mine.insurerName} Comprehensive LKR ${mine.final.toLocaleString('en-US')} (${mine.pricingVersion})${uploadedVersion ? ' · uploaded and approved in this run' : ''}`;
  });

  await step('Submit (POST /api/requests)', async () => {
    const res = await request(app).post('/api/requests').set(auth(partner)).send({
      quote,
      choice: { insurerCode: INSURER_CODE, plan: 'COMP' },
      customer: { name: 'E2E Test Customer', nic: '199012345678', mobile: process.env.E2E_CUSTOMER_MOBILE ?? '0770000099', address: 'Test address, Colombo' },
      vehicle: { registrationNo: 'E2E-0001', chassisNo: `E2E-${Date.now()}`, engineNo: 'E2E-ENG-1' },
      finance: { reference: 'E2E/REF/1' },
      agreement: 'Yes'
    });
    expectStatus(res, 200, 'submit');
    requestNo = res.body.requestNo;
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
    if (res.body.result !== 'verified' || res.body.status !== 'Binding') throw new Error(`${res.body.result} / ${res.body.status}`);
    return 'Awaiting OTP Verification DONE (Verified) · status Binding';
  });

  await step('Insurer approves binding', async () => {
    insurer = await signIn(INSURER, '/i/bindings');
    const queue = await request(app).get('/api/insurer/queue?type=bindings').set(auth(insurer));
    expectStatus(queue, 200, 'queue');
    if (!queue.body.some((r: { requestNo: string }) => r.requestNo === requestNo)) throw new Error('request not in the insurer binding queue');
    const res = await request(app).post(`/api/insurer/requests/${requestNo}/binding`).set(auth(insurer)).send({ decision: 'approve', coverStart: new Date().toISOString().slice(0, 10), note: 'e2e' });
    expectStatus(res, 200, 'binding');
    return 'Binding Approval APPROVED';
  });

  await step('Insurer uploads policy', async () => {
    const start = new Date().toISOString().slice(0, 10);
    const end = new Date(Date.now() + 364 * 86_400_000).toISOString().slice(0, 10);
    const res = await request(app).post(`/api/insurer/requests/${requestNo}/policy`).set(auth(insurer))
      .field('policyNo', `E2E/${requestNo}`).field('startDate', start).field('endDate', end)
      .attach('policyPdf', Buffer.from('%PDF-1.4 e2e'), { filename: 'e2e-policy.pdf', contentType: 'application/pdf' });
    expectStatus(res, 200, 'policy upload');
    return `Awaiting Policy Upload DONE · policy ${res.body.policyNo}`;
  });

  await step('Status is Policy issued', async () => {
    const res = await request(app).get(`/api/requests/${requestNo}`).set(auth(partner));
    expectStatus(res, 200, 'request detail');
    if (res.body.status !== 'Policy issued') throw new Error(`status ${res.body.status}`);
    const policies = await request(app).get('/api/policies').set(auth(partner));
    if (!policies.body.some((p: { requestNo: string }) => p.requestNo === requestNo)) throw new Error('policy not listed for the partner');
    return `${requestNo} · Policy issued · policy visible to the partner`;
  });
}

main()
  .catch((error) => {
    if (!(error instanceof StepFailure)) rows.push({ step: 'Unexpected error', result: 'FAIL', detail: error instanceof Error ? error.message : String(error) });
  })
  .finally(() => {
    console.log('\nStep | Result | Detail\n--- | --- | ---');
    for (const r of rows) console.log(`${r.step} | ${r.result} | ${r.detail}`);
    const failed = rows.some((r) => r.result === 'FAIL');
    console.log(`\n${failed ? 'FAILED' : 'ALL PASSED'} (${rows.filter((r) => r.result === 'PASS').length}/${rows.length})`);
    process.exit(failed ? 1 : 0);
  });
