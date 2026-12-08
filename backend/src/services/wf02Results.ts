import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { ApiError } from '../errors.js';
import type { WorkHub24Client } from '../wh24/client.js';
import { updateWf02Result, type Wf02Result } from './signInCodes.js';

/**
 * Every WF-02 sign-in card must end with "Awaiting Verification" completed and an oTPResult:
 * Verified, Failed, or Expired (code ran out, or was replaced by a resend). Both sign-ins (email
 * link and /login) report through this one tracker.
 *
 * WorkHub24 opens "Awaiting Verification" only after its "Send OTP Code" step, which can take
 * longer than the 8-second task wait, so a completion is retried until it succeeds (up to
 * `retryForMs`). Waiting cards are kept in a JSON file, so a backend restart neither forgets a
 * card nor its expiry: `sweep()` on start completes the leftovers.
 */

export interface PendingWf02Card {
  cardId: string;
  /** When the code stops working (5 minutes after it was sent). */
  expiresAt: number;
  /** Set once the outcome is known; the card stays pending until WorkHub24 accepted it. */
  result?: Wf02Result;
  attempts?: number;
  lastError?: string;
}

export interface Wf02PendingStore {
  load(): Promise<PendingWf02Card[]>;
  save(cards: PendingWf02Card[]): Promise<void>;
}

export class MemoryWf02PendingStore implements Wf02PendingStore {
  private cards: PendingWf02Card[] = [];
  async load() {
    return this.cards.map((card) => ({ ...card }));
  }
  async save(cards: PendingWf02Card[]) {
    this.cards = cards.map((card) => ({ ...card }));
  }
}

export class JsonWf02PendingStore implements Wf02PendingStore {
  constructor(private readonly path: string) {}

  async load(): Promise<PendingWf02Card[]> {
    try {
      const data: unknown = JSON.parse(await readFile(this.path, 'utf8'));
      if (!Array.isArray(data)) throw new Error(`${this.path} must contain a JSON array.`);
      return data.filter((row): row is PendingWf02Card =>
        typeof row === 'object' && row !== null && typeof row.cardId === 'string' && typeof row.expiresAt === 'number');
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return [];
      throw error;
    }
  }

  async save(cards: PendingWf02Card[]): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.tmp`;
    await writeFile(temporary, `${JSON.stringify(cards, null, 2)}\n`, 'utf8');
    await rename(temporary, this.path);
  }
}

export interface Wf02ResultTrackerOptions {
  store?: Wf02PendingStore;
  /** Keep retrying a completion this long after the first try (default 3 minutes). */
  retryForMs?: number;
  /** Pause between tries (default 10 seconds; each try also waits up to 8 s for the task). */
  retryEveryMs?: number;
  /** Margin after expiresAt before an unused code's card is marked Expired. */
  expiryGraceMs?: number;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Wf02ResultTracker {
  private readonly store: Wf02PendingStore;
  private readonly retryForMs: number;
  private readonly retryEveryMs: number;
  private readonly expiryGraceMs: number;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly running = new Map<string, Promise<void>>();

  constructor(private readonly client: WorkHub24Client, options: Wf02ResultTrackerOptions = {}) {
    this.store = options.store ?? new MemoryWf02PendingStore();
    this.retryForMs = options.retryForMs ?? 3 * 60 * 1000;
    this.retryEveryMs = options.retryEveryMs ?? 10_000;
    this.expiryGraceMs = options.expiryGraceMs ?? 1_000;
  }

  /** A code was just sent on this card: remember it, and mark it Expired if nobody uses it in time. */
  async track(cardId: string, expiresAt: number): Promise<void> {
    await this.update((cards) => [...cards.filter((card) => card.cardId !== cardId), { cardId, expiresAt }]);
    this.scheduleExpiry(cardId, expiresAt);
  }

  /**
   * The outcome of a code. The first outcome wins (a late "Expired" never overwrites "Verified").
   * Returns once WorkHub24 accepted it or the retries ran out; callers may leave it running.
   */
  resolve(cardId: string, result: Wf02Result): Promise<void> {
    const work = (async () => {
      let accepted = false;
      await this.update((cards) => {
        const existing = cards.find((card) => card.cardId === cardId);
        if (existing?.result) return cards;
        accepted = true;
        if (existing) return cards.map((card) => (card.cardId === cardId ? { ...card, result } : card));
        // Not tracked (e.g. sent before a restart without a store): still complete it.
        return [...cards, { cardId, expiresAt: Date.now(), result }];
      });
      if (!accepted) return this.running.get(cardId) ?? Promise.resolve();
      this.clearTimer(cardId);
      return this.complete(cardId, result);
    })();
    return work;
  }

  /** On backend start: finish every card left waiting (expired codes -> Expired, known outcomes -> retried). */
  async sweep(): Promise<void> {
    const cards = await this.store.load();
    const now = Date.now();
    const work: Promise<void>[] = [];
    for (const card of cards) {
      if (card.result) work.push(this.complete(card.cardId, card.result));
      else if (card.expiresAt <= now) work.push(this.resolve(card.cardId, 'Expired'));
      else this.scheduleExpiry(card.cardId, card.expiresAt);
    }
    if (cards.length) console.info('WF-02 sweep on start', { waiting: cards.length });
    await Promise.all(work);
  }

  /** Cards not yet completed in WorkHub24 (tests and diagnostics). */
  pending(): Promise<PendingWf02Card[]> {
    return this.store.load();
  }

  /** Stop timers (tests). */
  stop(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private scheduleExpiry(cardId: string, expiresAt: number): void {
    this.clearTimer(cardId);
    const timer = setTimeout(() => {
      this.timers.delete(cardId);
      void this.resolve(cardId, 'Expired');
    }, Math.max(0, expiresAt - Date.now()) + this.expiryGraceMs);
    timer.unref?.();
    this.timers.set(cardId, timer);
  }

  private clearTimer(cardId: string): void {
    const timer = this.timers.get(cardId);
    if (timer) clearTimeout(timer);
    this.timers.delete(cardId);
  }

  private complete(cardId: string, result: Wf02Result): Promise<void> {
    const existing = this.running.get(cardId);
    if (existing) return existing;
    const run = this.completeWithRetry(cardId, result).finally(() => this.running.delete(cardId));
    this.running.set(cardId, run);
    return run;
  }

  private async completeWithRetry(cardId: string, result: Wf02Result): Promise<void> {
    const deadline = Date.now() + this.retryForMs;
    let attempt = 0;
    for (;;) {
      attempt += 1;
      try {
        await updateWf02Result(this.client, cardId, result);
        await this.update((cards) => cards.filter((card) => card.cardId !== cardId));
        if (attempt > 1) console.info('WF-02 result recorded after retrying.', { cardId, result, attempts: attempt });
        return;
      } catch (error) {
        const notOpenYet = error instanceof ApiError && error.code === 'ALREADY_SUBMITTED';
        await this.update((cards) => cards.map((card) =>
          card.cardId === cardId ? { ...card, attempts: attempt, lastError: errorText(error) } : card));
        if (Date.now() + this.retryEveryMs > deadline) {
          // Logged, not swallowed: the card stays in the pending list and the next start retries it.
          console.error('WF-02 result could not be recorded; "Awaiting Verification" is still open.', {
            cardId,
            result,
            attempts: attempt,
            error: notOpenYet ? 'Awaiting Verification task not found (not opened yet, or already done)' : errorText(error)
          });
          return;
        }
        if (attempt === 1) {
          console.warn('WF-02 result not recorded yet; retrying.', {
            cardId,
            result,
            error: notOpenYet ? 'Awaiting Verification task not open yet' : errorText(error)
          });
        }
        await new Promise((resolve) => setTimeout(resolve, this.retryEveryMs).unref?.());
      }
    }
  }

  /** Serialised read-modify-write of the pending list. */
  private update(change: (cards: PendingWf02Card[]) => PendingWf02Card[]): Promise<void> {
    const run = this.queue.then(async () => this.store.save(change(await this.store.load())));
    this.queue = run.catch(() => undefined);
    return run;
  }
}
