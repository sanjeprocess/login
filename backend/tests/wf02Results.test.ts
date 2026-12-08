import request from 'supertest';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApp } from '../src/app.js';
import { clearLoginChallenges } from '../src/auth/loginChallenges.js';
import { clearOtpStore } from '../src/auth/otpService.js';
import { ApiError } from '../src/errors.js';
import { FakeWorkHub24Client } from '../src/wh24/fakeClient.js';
import { MemoryOffersRepository, MemoryOtpAttemptsRepository } from '../src/services/offersStore.js';
import { JsonWf02PendingStore, MemoryWf02PendingStore, Wf02ResultTracker } from '../src/services/wf02Results.js';

const directories: string[] = [];
afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});
afterEach(() => {
  vi.useRealTimers();
  // Codes from one test must not be "replaced" (and expired) by the next test's sign-in.
  clearLoginChallenges();
  clearOtpStore();
});

function tempDir() {
  const directory = mkdtempSync(join(tmpdir(), 'insurance-brokers-wf02-'));
  directories.push(directory);
  return directory;
}

function setup(client = new FakeWorkHub24Client(), tracker?: Wf02ResultTracker) {
  const wf02Results = tracker ?? new Wf02ResultTracker(client, { retryEveryMs: 10, retryForMs: 200 });
  const app = createApp({
    wh24Client: client,
    offersRepository: new MemoryOffersRepository(),
    otpAttemptsRepository: new MemoryOtpAttemptsRepository(),
    uploadDirectory: tempDir(),
    wf02Results
  });
  return { app, client, wf02Results };
}

const wf02Cards = (client: FakeWorkHub24Client) =>
  Array.from((client as any).items.values()).filter((item: any) => item.workflow === 'WF-02') as any[];
const wf02Completions = (client: FakeWorkHub24Client, cardId: string) =>
  client.completedTasks.filter((task) => task.cardId === cardId && task.taskName === 'Awaiting Verification');

describe('WF-02 sign-in cards always get a result', () => {
  it('/login verify completes "Awaiting Verification" with Verified on the challenge\'s own card, not the latest', async () => {
    const { app, client, wf02Results } = setup();
    const finance = await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'FU-01' });
    const financeCard = wf02Cards(client).at(-1);
    // A later card for someone else: "the latest card" is now the insurer's.
    await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'IU-01' });
    const insurerCard = wf02Cards(client).at(-1);
    expect(insurerCard.itemId).not.toBe(financeCard.itemId);

    const verified = await request(app).post('/api/auth/verify-otp')
      .send({ challengeId: finance.body.challengeId, code: financeCard.fields.oTPCode });
    expect(verified.status).toBe(200);

    await vi.waitFor(() => expect(financeCard.fields.oTPResult).toBe('Verified'));
    expect(wf02Completions(client, financeCard.itemId)).toHaveLength(1);
    expect(insurerCard.fields.oTPResult).toBeUndefined();
    expect(wf02Completions(client, insurerCard.itemId)).toHaveLength(0);
    // Only the insurer's (unused) card is still waiting.
    await vi.waitFor(async () => expect((await wf02Results.pending()).map((card) => card.cardId)).toEqual([insurerCard.itemId]));
    wf02Results.stop();
  });

  it('/login completes the card with Failed after 3 wrong codes, like the email sign-in', async () => {
    const { app, client, wf02Results } = setup();
    const sent = await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'FU-01' });
    const card = wf02Cards(client).at(-1);
    const wrong = card.fields.oTPCode === '111111' ? '222222' : '111111';
    for (let i = 0; i < 3; i += 1) {
      await request(app).post('/api/auth/verify-otp').send({ challengeId: sent.body.challengeId, code: wrong });
    }
    await vi.waitFor(() => expect(card.fields.oTPResult).toBe('Failed'));
    expect(wf02Completions(client, card.itemId)).toHaveLength(1);
    await vi.waitFor(async () => expect(await wf02Results.pending()).toEqual([]));
    wf02Results.stop();
  });

  it('a resend expires the old card, on /login and on the email sign-in', async () => {
    const { app, client, wf02Results } = setup();

    await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'FU-01' });
    const loginOld = wf02Cards(client).at(-1);
    await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'FU-01' });
    await vi.waitFor(() => expect(loginOld.fields.oTPResult).toBe('Expired'));
    expect(wf02Completions(client, loginOld.itemId)).toHaveLength(1);

    const email = 'nadeesha.fernando@northgate.lk';
    await request(app).post('/api/auth/otp/request').send({ email, purpose: 'finance_signin' });
    const emailOld = wf02Cards(client).at(-1);
    await request(app).post('/api/auth/otp/request').send({ email, purpose: 'finance_signin' });
    await vi.waitFor(() => expect(emailOld.fields.oTPResult).toBe('Expired'));
    expect(wf02Completions(client, emailOld.itemId)).toHaveLength(1);

    // Only the two newest codes are still waiting.
    await vi.waitFor(async () => expect(await wf02Results.pending()).toHaveLength(2));
    wf02Results.stop();
  });

  it('an unused code expires after 5 minutes and its card is completed with Expired', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { app, client, wf02Results } = setup();
    await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'FU-01' });
    const loginCard = wf02Cards(client).at(-1);
    const email = 'dilani.w@insurer-a.lk';
    await request(app).post('/api/auth/otp/request').send({ email, purpose: 'insurer_signin' });
    const emailCard = wf02Cards(client).at(-1);

    await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
    expect(loginCard.fields.oTPResult).toBeUndefined();

    await vi.advanceTimersByTimeAsync(60 * 1000 + 2_000);
    await vi.waitFor(() => {
      expect(loginCard.fields.oTPResult).toBe('Expired');
      expect(emailCard.fields.oTPResult).toBe('Expired');
    });
    expect(wf02Completions(client, loginCard.itemId)).toHaveLength(1);
    await vi.waitFor(async () => expect(await wf02Results.pending()).toEqual([]));
    wf02Results.stop();
  });

  it('keeps retrying until WorkHub24 opens "Awaiting Verification"', async () => {
    class SlowSmsClient extends FakeWorkHub24Client {
      notOpenFor = 3;
      override async updateAndCompleteTaskForWorkflow(...args: Parameters<FakeWorkHub24Client['updateAndCompleteTaskForWorkflow']>) {
        if (args[0] === 'WF-02' && this.notOpenFor > 0) {
          this.notOpenFor -= 1;
          throw new ApiError('ALREADY_SUBMITTED', 'This step has already been submitted.');
        }
        return super.updateAndCompleteTaskForWorkflow(...args);
      }
    }
    const client = new SlowSmsClient();
    const { app, wf02Results } = setup(client);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const sent = await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'FU-01' });
      const card = wf02Cards(client).at(-1);
      await request(app).post('/api/auth/verify-otp').send({ challengeId: sent.body.challengeId, code: card.fields.oTPCode });
      await vi.waitFor(() => expect(card.fields.oTPResult).toBe('Verified'));
      expect(warn).toHaveBeenCalledWith('WF-02 result not recorded yet; retrying.', expect.objectContaining({ cardId: card.itemId, result: 'Verified' }));
      await vi.waitFor(async () => expect(await wf02Results.pending()).toEqual([]));
    } finally {
      warn.mockRestore();
      wf02Results.stop();
    }
  });

  it('logs a completion that keeps failing (no codes in the log) and keeps the card for the next start', async () => {
    class BrokenClient extends FakeWorkHub24Client {
      override async updateAndCompleteTaskForWorkflow(): Promise<void> {
        throw new Error('WorkHub24 unavailable');
      }
    }
    const client = new BrokenClient();
    const { app, wf02Results } = setup(client);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const sent = await request(app).post('/api/auth/request-otp').send({ mode: 'emp', value: 'FU-01' });
      const card = wf02Cards(client).at(-1);
      await request(app).post('/api/auth/verify-otp').send({ challengeId: sent.body.challengeId, code: card.fields.oTPCode });
      await vi.waitFor(() => expect(error).toHaveBeenCalledWith(
        'WF-02 result could not be recorded; "Awaiting Verification" is still open.',
        expect.objectContaining({ cardId: card.itemId, result: 'Verified', error: 'WorkHub24 unavailable' })
      ));
      expect(JSON.stringify(error.mock.calls)).not.toContain(String(card.fields.oTPCode));
      await vi.waitFor(async () => expect(await wf02Results.pending()).toEqual([expect.objectContaining({ cardId: card.itemId, result: 'Verified', lastError: 'WorkHub24 unavailable' })]));
    } finally {
      error.mockRestore();
      warn.mockRestore();
      wf02Results.stop();
    }
  });

  it('sweeps on start: expired codes -> Expired, known results retried, fresh codes keep their timer', async () => {
    const client = new FakeWorkHub24Client();
    const path = join(tempDir(), 'wf02-pending.json');
    const make = (purpose: string) => client.createItem('WF-02', { purpose, oTPCode: '000000' });
    const stale = await make('Finance User Sign-in');
    const verifiedBeforeRestart = await make('Insurer Sign-in');
    const fresh = await make('Finance User Sign-in');

    // State left by a backend that stopped: one code older than 5 minutes, one verified but not
    // recorded in WorkHub24, one still valid.
    await new JsonWf02PendingStore(path).save([
      { cardId: stale.itemId, expiresAt: Date.now() - 60_000 },
      { cardId: verifiedBeforeRestart.itemId, expiresAt: Date.now() - 60_000, result: 'Verified' },
      { cardId: fresh.itemId, expiresAt: Date.now() + 60_000 }
    ]);

    const restarted = new Wf02ResultTracker(client, { store: new JsonWf02PendingStore(path), retryEveryMs: 10, retryForMs: 200 });
    await restarted.sweep();

    const fields = async (id: string) => (await client.getItem(id)).fields;
    expect((await fields(stale.itemId)).oTPResult).toBe('Expired');
    expect((await fields(verifiedBeforeRestart.itemId)).oTPResult).toBe('Verified');
    expect((await fields(fresh.itemId)).oTPResult).toBeUndefined();
    expect((await new JsonWf02PendingStore(path).load()).map((card) => card.cardId)).toEqual([fresh.itemId]);
    restarted.stop();
  });

  it('records the first outcome only: a late Expired never overwrites Verified', async () => {
    const client = new FakeWorkHub24Client();
    const card = await client.createItem('WF-02', { purpose: 'Finance User Sign-in', oTPCode: '000000' });
    const tracker = new Wf02ResultTracker(client, { store: new MemoryWf02PendingStore(), retryEveryMs: 10, retryForMs: 100 });
    await tracker.track(card.itemId, Date.now() + 60_000);
    await Promise.all([tracker.resolve(card.itemId, 'Verified'), tracker.resolve(card.itemId, 'Expired')]);
    expect((await client.getItem(card.itemId)).fields.oTPResult).toBe('Verified');
    expect(wf02Completions(client, card.itemId)).toHaveLength(1);
    tracker.stop();
  });
});
