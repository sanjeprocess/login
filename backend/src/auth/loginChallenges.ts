import crypto from 'node:crypto';

import type { DirectoryUser } from '../services/users.js';
import { OTP_ATTEMPTS_LIMIT, OTP_WINDOW_MS } from './otpService.js';

/**
 * Sign-in codes for /login. The browser holds only the challengeId, never the user ID it did not
 * type; the code itself is stored hashed with a salt (5 minutes, 3 attempts).
 */
interface Challenge {
  hash: string;
  salt: string;
  expiresAt: number;
  attempts: number;
  user: DirectoryUser;
  userKey: string;
  wf02CardId?: string;
}

const challenges = new Map<string, Challenge>();
/** Newest challenge per user, so a resend expires the previous code. */
const latestByUser = new Map<string, string>();

const hashCode = (salt: string, code: string) => crypto.createHash('sha256').update(`${salt}:${code}`).digest('hex');

function userKeyOf(user: DirectoryUser) {
  return `${user.role}|${user.userCode.toUpperCase()}`;
}

export function createChallenge(user: DirectoryUser): { challengeId: string; code: string; expiresAt: number; replaced?: Challenge } {
  const userKey = userKeyOf(user);
  const previousId = latestByUser.get(userKey);
  const replaced = previousId ? challenges.get(previousId) : undefined;
  if (previousId) challenges.delete(previousId);

  const code = String(crypto.randomInt(100000, 1_000_000));
  const salt = crypto.randomBytes(16).toString('hex');
  const challengeId = crypto.randomBytes(16).toString('hex');
  const expiresAt = Date.now() + OTP_WINDOW_MS;
  challenges.set(challengeId, { hash: hashCode(salt, code), salt, expiresAt, attempts: 0, user, userKey });
  latestByUser.set(userKey, challengeId);
  return { challengeId, code, expiresAt, replaced };
}

export function setChallengeCard(challengeId: string, cardId: string): void {
  const challenge = challenges.get(challengeId);
  if (challenge) challenge.wf02CardId = cardId;
}

export function getChallenge(challengeId: string): Challenge | undefined {
  return challenges.get(challengeId);
}

export function getChallengeCardId(challengeId: string): string | undefined {
  return challenges.get(challengeId)?.wf02CardId;
}

export function dropChallenge(challengeId: string): void {
  const challenge = challenges.get(challengeId);
  challenges.delete(challengeId);
  if (challenge && latestByUser.get(challenge.userKey) === challengeId) latestByUser.delete(challenge.userKey);
}

export type CheckResult =
  | { status: 'verified'; user: DirectoryUser; wf02CardId?: string }
  | { status: 'incorrect'; attemptsLeft: number }
  | { status: 'locked'; wf02CardId?: string; justLocked: boolean }
  | { status: 'expired'; wf02CardId?: string };

export function checkChallenge(challengeId: string, code: string): CheckResult {
  const challenge = challenges.get(challengeId);
  if (!challenge) return { status: 'expired' };
  if (Date.now() > challenge.expiresAt) {
    dropChallenge(challengeId);
    return { status: 'expired', wf02CardId: challenge.wf02CardId };
  }
  if (challenge.attempts >= OTP_ATTEMPTS_LIMIT) return { status: 'locked', wf02CardId: challenge.wf02CardId, justLocked: false };

  const ok = /^\d{6}$/.test(code) &&
    crypto.timingSafeEqual(Buffer.from(challenge.hash, 'hex'), Buffer.from(hashCode(challenge.salt, code), 'hex'));
  if (ok) {
    dropChallenge(challengeId);
    return { status: 'verified', user: challenge.user, wf02CardId: challenge.wf02CardId };
  }
  challenge.attempts += 1;
  const attemptsLeft = OTP_ATTEMPTS_LIMIT - challenge.attempts;
  if (attemptsLeft > 0) return { status: 'incorrect', attemptsLeft };
  // The card gets its result (Failed) now, so the expiry timer must not mark it Expired later.
  const wf02CardId = challenge.wf02CardId;
  challenge.wf02CardId = undefined;
  return { status: 'locked', wf02CardId, justLocked: true };
}

/** For the expiry timer: the WF-02 card of a challenge that ran out unused (and drops it). */
export function takeExpiredChallengeCard(challengeId: string): string | undefined {
  const challenge = challenges.get(challengeId);
  if (!challenge || Date.now() < challenge.expiresAt) return undefined;
  dropChallenge(challengeId);
  return challenge.wf02CardId;
}

/** Tests: forget every challenge (module state is shared by the apps a test file creates). */
export function clearLoginChallenges(): void {
  challenges.clear();
  latestByUser.clear();
}
