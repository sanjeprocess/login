import crypto from 'node:crypto';

import type { SessionUser } from '../types.js';

export const SESSION_MS = 30 * 60 * 1000;

/**
 * One app-wide session per sign-in, whichever sign-in issued it (email link or /login).
 * `requestNo` only records where an email sign-in happened: sessions are NOT tied to a request.
 * Every screen route checks the request itself (services/requestAccess.ts).
 */
interface SessionRecord {
  token: string;
  user: SessionUser;
  expiresAt: number;
  purpose?: string;
  requestNo?: string;
}

const sessionStore = new Map<string, SessionRecord>();

export function issueSession({ user, purpose, requestNo }: { user: SessionUser; purpose?: string; requestNo?: string }) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + SESSION_MS;

  sessionStore.set(token, { token, user, expiresAt, purpose, requestNo });
  return { token, expiresAt: new Date(expiresAt).toISOString(), expiresInSeconds: SESSION_MS / 1000 };
}

export function verifySession(token: string): SessionRecord {
  const record = sessionStore.get(token);
  if (!record) {
    throw new Error('SESSION_EXPIRED');
  }
  if (Date.now() > record.expiresAt) {
    sessionStore.delete(token);
    throw new Error('SESSION_EXPIRED');
  }
  return record;
}

export function bearerToken(header?: string): string {
  if (!header) return '';
  return header.replace(/^Bearer\s+/i, '');
}

export function getSessionFromAuthorization(header?: string) {
  const token = bearerToken(header);
  return token ? sessionStore.get(token) : undefined;
}

/** The live session for an Authorization header, or undefined (missing or expired). */
export function activeSession(header?: string): SessionRecord | undefined {
  const token = bearerToken(header);
  if (!token) return undefined;
  try {
    return verifySession(token);
  } catch {
    return undefined;
  }
}

export function clearSession(token: string) {
  sessionStore.delete(token);
}
