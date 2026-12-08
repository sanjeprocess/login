import request from 'supertest';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApp } from '../src/app.js';
import { FakeWorkHub24Client } from '../src/wh24/fakeClient.js';
import { safeNext, viewsForNext } from '../src/routes/login.js';
import { MemoryOffersRepository, MemoryOtpAttemptsRepository } from '../src/services/offersStore.js';

const directories: string[] = [];
afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function createTestApp(client: FakeWorkHub24Client) {
  const uploadDirectory = mkdtempSync(join(tmpdir(), 'insurance-brokers-login-'));
  directories.push(uploadDirectory);
  return createApp({
    wh24Client: client,
    offersRepository: new MemoryOffersRepository(),
    otpAttemptsRepository: new MemoryOtpAttemptsRepository(),
    uploadDirectory
  });
}

function wf02Cards(client: FakeWorkHub24Client) {
  return Array.from((client as any).items.values()).filter((item: any) => item.workflow === 'WF-02') as any[];
}

/** The code is read from the WF-02 card the backend created (what WorkHub24 would send by SMS). */
function lastWf02Code(client: FakeWorkHub24Client) {
  return String(wf02Cards(client).at(-1)?.fields?.oTPCode ?? '');
}

async function loginVia(app: any, client: FakeWorkHub24Client, body: { mode: 'emp' | 'phone'; value: string; next?: string }) {
  const sent = await request(app).post('/api/auth/request-otp').send(body);
  expect(sent.status).toBe(200);
  const verified = await request(app).post('/api/auth/verify-otp').send({ challengeId: sent.body.challengeId, code: lastWf02Code(client) });
  expect(verified.status).toBe(200);
  return { sent: sent.body, verified: verified.body, token: verified.body.token as string };
}

describe('/login sign-in (User ID or mobile)', () => {
  it('signs a finance user in by User ID through WF-02, with the page contract', async () => {
    const client = new FakeWorkHub24Client();
    const app = createTestApp(client);

    const sent = await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'fu-01', next: '/start' });
    expect(sent.status).toBe(200);
    expect(Object.keys(sent.body).sort()).toEqual(['challengeId', 'expiresInSeconds', 'fullName', 'maskedPhone', 'userCode']);
    expect(sent.body).toMatchObject({ userCode: 'FU-01', fullName: 'Nadeesha Fernando', expiresInSeconds: 300 });
    // Last 4 digits only; the full mobile never leaves the backend.
    expect(sent.body.maskedPhone).toBe('+94 •• ••• 0001');
    expect(JSON.stringify(sent.body)).not.toContain('770000001');

    const card = wf02Cards(client).at(-1);
    expect(card.fields).toMatchObject({
      purpose: 'Finance User Sign-in',
      receipentEmail: 'nadeesha.fernando@northgate.lk',
      oTPMobile: '94770000001',
      mobile: '●●● ●●● 0001'
    });
    expect(card.fields.oTPCode).toMatch(/^\d{6}$/);
    expect(card.fields.sentAt).toBeTruthy();

    const verified = await request(app).post('/api/auth/verify-otp').send({ challengeId: sent.body.challengeId, code: card.fields.oTPCode });
    expect(verified.status).toBe(200);
    expect(verified.body).toMatchObject({ expiresInSeconds: 1800, user: { userCode: 'FU-01', fullName: 'Nadeesha Fernando', role: 'finance' } });
    await vi.waitFor(() => expect(card.fields.oTPResult).toBe('Verified'));

    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${verified.body.token}`);
    expect(me.body).toMatchObject({ userCode: 'FU-01', role: 'finance', partner: 'Bank of Ceylon' });
    // A /login finance session opens Screen 1's routes.
    const chassis = await request(app).get('/api/legacy/requests/chassis/NEW-1').set('Authorization', `Bearer ${verified.body.token}`);
    expect(chassis.status).toBe(200);
  });

  it('signs an insurer in by User ID with no next: the user is found only in insurer users', async () => {
    const client = new FakeWorkHub24Client();
    const app = createTestApp(client);
    const { verified, token } = await loginVia(app, client, { mode: 'emp', value: 'IU-01' });

    expect(verified.user).toMatchObject({ userCode: 'IU-01', role: 'insurer', insurer: 'Fairfirst Insurance' });
    expect(wf02Cards(client).at(-1).fields.purpose).toBe('Insurer Sign-in');
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.body).toMatchObject({ role: 'insurer', userCode: 'IU-01' });
  });

  it('refuses a mobile found in both lists unless next picks the list', async () => {
    const client = new FakeWorkHub24Client();
    // Same mobile as the insurer user (+94770000002), written differently.
    await client.insertDatastoreRow('ds_finance_user', {
      active: 'Yes', email: 'second@northgate.lk', iD: 2, mobile: '077 000 0002', name: 'Second User', partnerCode: 'FP-01', userCode: 'FU-02'
    });
    const app = createTestApp(client);

    const both = await request(app).post('/api/auth/request-otp').send({ mode: 'phone', value: '770000002' });
    expect(both.status).toBe(409);
    expect(both.body).toEqual({ code: 'AMBIGUOUS', message: 'This number is registered more than once. Sign in with your User ID instead.' });
    expect(wf02Cards(client)).toHaveLength(0);

    const asInsurer = await request(app).post('/api/auth/request-otp').send({ mode: 'phone', value: '0770000002', next: '/insurer/respond?req=MIG-2026-0148' });
    expect(asInsurer.body.userCode).toBe('IU-01');
    const asFinance = await request(app).post('/api/auth/request-otp').send({ mode: 'phone', value: '+94770000002', next: '/start' });
    expect(asFinance.body.userCode).toBe('FU-02');
  });

  it('ignores an unsafe next (//evil.com, a full URL) and searches both lists', async () => {
    expect(safeNext('//evil.com')).toBeUndefined();
    expect(safeNext('https://evil.com/insurer')).toBeUndefined();
    expect(safeNext('/\\evil.com')).toBeUndefined();
    expect(safeNext('javascript:alert(1)')).toBeUndefined();
    expect(safeNext('/insurer/respond?req=29')).toBe('/insurer/respond?req=29');
    expect(viewsForNext(safeNext('//evil.com/insurer'))).toEqual(['ds_finance_user', 'ds_insurer_user', 'ds_asib_user']);
    expect(viewsForNext(safeNext('//evil.com/insurer'), false)).toEqual(['ds_finance_user', 'ds_insurer_user']);
    expect(viewsForNext('/i/bindings')).toEqual(['ds_insurer_user']);
    expect(viewsForNext('/a/overview')).toEqual(['ds_asib_user']);
    expect(viewsForNext('/p/home')).toEqual(['ds_finance_user']);

    const client = new FakeWorkHub24Client();
    await client.insertDatastoreRow('ds_finance_user', {
      active: 'Yes', email: 'second@northgate.lk', iD: 2, mobile: '+94770000002', name: 'Second User', partnerCode: 'FP-01', userCode: 'FU-02'
    });
    const app = createTestApp(client);
    // Had the unsafe next been used, it would have picked one list; ignored, both lists match.
    for (const next of ['//evil.com', 'https://evil.com/start']) {
      const res = await request(app).post('/api/auth/request-otp').send({ mode: 'phone', value: '770000002', next });
      expect(res.body.code).toBe('AMBIGUOUS');
    }
  });

  it('enforces the request check on screen routes for a /login session', async () => {
    const client = new FakeWorkHub24Client();
    const app = createTestApp(client);
    const { token: insurerToken } = await loginVia(app, client, { mode: 'emp', value: 'IU-01' });
    const { token: financeToken } = await loginVia(app, client, { mode: 'emp', value: 'FU-01', next: '/start' });

    // Linked: request 0148 is with Fairfirst Insurance (currentInsurer) and finance partner Northgate.
    client.setOpenTask('wf-01-0148', 'Awaiting Insurer Responses');
    const linked = await request(app).get('/api/legacy/insurer/requests/MIG-2026-0148/response').set('Authorization', `Bearer ${insurerToken}`);
    expect(linked.status).toBe(200);

    // Not linked: a request with another insurer and another finance partner.
    const other = await client.createItem('WF-01', { A4: 'Other Finance PLC', G4: 'Orient Insurance', C1: 'Motor car', E1: 'Comprehensive', E2: 8500000 });
    client.setOpenTask(other.itemId, 'Awaiting Insurer Responses');
    const refused = await request(app).get(`/api/legacy/insurer/requests/${other.requestNo}/response`).set('Authorization', `Bearer ${insurerToken}`);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('NOT_AUTHORISED');
    const refusedSubmit = await request(app).post(`/api/legacy/insurer/requests/${other.requestNo}/response`)
      .set('Authorization', `Bearer ${insurerToken}`).send({ packageRefs: ['A-COMP-STD'] });
    expect(refusedSubmit.status).toBe(403);

    client.setOpenTask(other.itemId, 'Awaiting Package Selection');
    const financeRefused = await request(app).get(`/api/legacy/finance/requests/${other.requestNo}/offers`).set('Authorization', `Bearer ${financeToken}`);
    expect(financeRefused.status).toBe(403);
    // Wrong role for the screen.
    const wrongRole = await request(app).get('/api/legacy/finance/requests/MIG-2026-0148/offers').set('Authorization', `Bearer ${insurerToken}`);
    expect(wrongRole.status).toBe(403);
    // Linked but the screen's task is not open: the task check still answers.
    client.setOpenTask('wf-01-0148', 'Awaiting Package Selection');
    const done = await request(app).get('/api/legacy/insurer/requests/MIG-2026-0148/response').set('Authorization', `Bearer ${insurerToken}`);
    expect(done.body.error.code).not.toBe('NOT_AUTHORISED');
  });

  it('uses the page error codes: NOT_FOUND, OTP_INCORRECT with attemptsLeft, OTP_LOCKED, OTP_EXPIRED', async () => {
    const client = new FakeWorkHub24Client();
    await client.insertDatastoreRow('ds_finance_user', {
      active: 'No', email: 'gone@northgate.lk', iD: 3, mobile: '+94770000009', name: 'Inactive User', partnerCode: 'FP-01', userCode: 'FU-09'
    });
    const app = createTestApp(client);

    const unknown = await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'NOPE-1' });
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual({ code: 'NOT_FOUND', message: 'This User ID is not registered. Please contact HR or IT Support.' });
    const inactive = await request(app).post('/api/auth/request-otp').send({ mode: 'phone', value: '770000009' });
    expect(inactive.body.code).toBe('NOT_FOUND');
    expect(inactive.body.message).toBe('This mobile number is not registered. Please contact HR or IT Support.');

    const sent = await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'FU-01' });
    const card = wf02Cards(client).at(-1);
    const wrong = String((Number(card.fields.oTPCode) % 900000) + 100001).padStart(6, '1');
    const attempt = () => request(app).post('/api/auth/verify-otp').send({ challengeId: sent.body.challengeId, code: wrong });
    const first = await attempt();
    expect(first.status).toBe(401);
    expect(first.body).toMatchObject({ code: 'OTP_INCORRECT', attemptsLeft: 2 });
    expect((await attempt()).body).toMatchObject({ code: 'OTP_INCORRECT', attemptsLeft: 1 });
    const third = await attempt();
    expect(third.status).toBe(423);
    expect(third.body).toMatchObject({ code: 'OTP_LOCKED', attemptsLeft: 0 });
    // Even the right code is refused once locked.
    const late = await request(app).post('/api/auth/verify-otp').send({ challengeId: sent.body.challengeId, code: card.fields.oTPCode });
    expect(late.body.code).toBe('OTP_LOCKED');
    await vi.waitFor(() => expect(card.fields.oTPResult).toBe('Failed'));

    const expired = await request(app).post('/api/auth/verify-otp').send({ challengeId: 'f'.repeat(32), code: '123456' });
    expect(expired.status).toBe(410);
    expect(expired.body.code).toBe('OTP_EXPIRED');
  });

  it('expires the previous code on resend and records Expired on its WF-02 card', async () => {
    const client = new FakeWorkHub24Client();
    const app = createTestApp(client);
    const first = await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'FU-01' });
    const firstCard = wf02Cards(client).at(-1);
    await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'FU-01' });
    await vi.waitFor(() => expect(firstCard.fields.oTPResult).toBe('Expired'));
    const old = await request(app).post('/api/auth/verify-otp').send({ challengeId: first.body.challengeId, code: firstCard.fields.oTPCode });
    expect(old.body.code).toBe('OTP_EXPIRED');
  });

  it('rate-limits request-otp to 5 a minute per IP', async () => {
    const client = new FakeWorkHub24Client();
    const app = createTestApp(client);
    for (let i = 0; i < 5; i += 1) {
      expect((await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'NOPE-1' })).status).toBe(404);
    }
    const sixth = await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'NOPE-1' });
    expect(sixth.status).toBe(429);
    expect(sixth.body).toEqual({ code: 'RATE_LIMITED', message: 'Too many requests. Try again in a minute.' });
  });

  it('logs out either kind of session on the backend', async () => {
    const client = new FakeWorkHub24Client();
    const app = createTestApp(client);
    const { token } = await loginVia(app, client, { mode: 'emp', value: 'FU-01' });
    expect((await request(app).post('/api/auth/logout').set('Authorization', `Bearer ${token}`)).body).toEqual({ ok: true });
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(401);
    expect(me.body.code).toBe('UNAUTHENTICATED');
    const screen1 = await request(app).get('/api/legacy/requests/chassis/NEW-1').set('Authorization', `Bearer ${token}`);
    expect(screen1.body.error.code).toBe('SESSION_EXPIRED');
  });

  it('gives an email (OtpGate) sign-in the same app-wide session, with userCode', async () => {
    const client = new FakeWorkHub24Client();
    const app = createTestApp(client);
    client.setOpenTask('wf-01-0148', 'Awaiting Insurer Responses');
    const email = 'dilani.w@insurer-a.lk';
    await request(app).post('/api/auth/otp/request').send({ email, purpose: 'insurer_signin', requestNo: 'MIG-2026-0148', screen: 'response' });
    const verified = await request(app).post('/api/auth/otp/verify')
      .send({ email, code: lastWf02Code(client), purpose: 'insurer_signin', requestNo: 'MIG-2026-0148', screen: 'response' });
    expect(verified.body.user).toMatchObject({ userCode: 'IU-01', role: 'insurer' });
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${verified.body.token}`);
    expect(me.body).toMatchObject({ userCode: 'IU-01', role: 'insurer' });
  });

  it('uses the first of several active matches and warns without personal data', async () => {
    const client = new FakeWorkHub24Client();
    await client.insertDatastoreRow('ds_finance_user', {
      active: 'Yes', email: 'dup@northgate.lk', iD: 4, mobile: '+94770000004', name: 'Duplicate', partnerCode: 'FP-01', userCode: 'fu-01'
    });
    const app = createTestApp(client);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const sent = await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'FU-01' });
      expect(sent.body.fullName).toBe('Nadeesha Fernando');
      const call = warn.mock.calls.find(([message]) => /Several active rows/.test(String(message)));
      expect(call).toBeDefined();
      expect(JSON.stringify(call)).not.toMatch(/@|7700000|Nadeesha|FU-01/i);
    } finally {
      warn.mockRestore();
    }
  });
});
