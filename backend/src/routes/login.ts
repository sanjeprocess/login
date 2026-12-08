import express, { type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';

import {
  checkChallenge,
  createChallenge,
  dropChallenge,
  setChallengeCard,
  takeExpiredChallengeCard
} from '../auth/loginChallenges.js';
import { OTP_WINDOW_MS } from '../auth/otpService.js';
import { config } from '../config.js';
import { activeSession, bearerToken, clearSession, issueSession } from '../auth/sessionService.js';
import { createSignInCodeCard } from '../services/signInCodes.js';
import type { Wf02ResultTracker } from '../services/wf02Results.js';
import {
  findActiveUserRow,
  normalizeMobile94,
  sessionUserOf,
  toDirectoryUser,
  type DirectoryUser,
  type UserView
} from '../services/users.js';
import type { WorkHub24Client } from '../wh24/client.js';
import { HttpWorkHub24Client } from '../wh24/httpClient.js';
import { gatewayViewId } from '../gateway/wh24/gatewayConfig.js';

/**
 * Front-door sign-in (the /login page): User ID or mobile, code by SMS through OUR WF-02.
 * Errors use the page's own shape and codes: { code, message, attemptsLeft? }.
 */

/** Only a relative path starting with "/" (never "//", "/\", or a full URL); anything else is ignored. */
export function safeNext(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return undefined;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return undefined;
  return value;
}

/** ASIB users can sign in with the fake directory, or once Ren's ASIB users view is configured. */
export function asibViewAvailable(client: WorkHub24Client): boolean {
  return !(client instanceof HttpWorkHub24Client) || Boolean(config.WH24_VIEW_ASIB_USERS || gatewayViewId('asibUsers'));
}

/**
 * next decides which users view to search: /insurer... or /i/... -> insurer users, /a/... -> ASIB
 * users, any other path -> finance users (Partner). No next: every list.
 */
export function viewsForNext(next: string | undefined, asib = true): UserView[] {
  const asibViews: UserView[] = asib ? ['ds_asib_user'] : [];
  if (next === undefined) return ['ds_finance_user', 'ds_insurer_user', ...asibViews];
  if (/^\/(?:insurer|i)(?:[/?#]|$)/.test(next)) return ['ds_insurer_user'];
  if (/^\/a(?:[/?#]|$)/.test(next)) return asibViews;
  return ['ds_finance_user'];
}

const requestOtpSchema = z.object({
  mode: z.enum(['emp', 'phone']),
  value: z.string().trim().min(1).max(40),
  next: z.unknown().optional()
});

const verifyOtpSchema = z.object({
  challengeId: z.string().regex(/^[a-f0-9]{32}$/),
  code: z.string()
});

function fail(res: Response, status: number, code: string, message: string, extra: { attemptsLeft?: number } = {}) {
  return res.status(status).set('cache-control', 'no-store').json({ code, message, ...extra });
}

const RATE_LIMITED = { code: 'RATE_LIMITED', message: 'Too many requests. Try again in a minute.' };

function limiter(limit: number) {
  return rateLimit({
    windowMs: 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json(RATE_LIMITED);
    }
  });
}

/** "+94 •• ••• 1234": last 4 digits only. */
export function maskedPhone(mobile: string): string {
  return `+94 •• ••• ${normalizeMobile94(mobile).slice(-4)}`;
}

function signInPurpose(role: DirectoryUser['role']) {
  return role === 'finance' ? 'finance_signin' : role === 'asib' ? 'asib_signin' : 'insurer_signin';
}

function roleFields(user: { role: DirectoryUser['role']; partner?: string; branch?: string; epfNo?: string; access?: DirectoryUser['access']; insurer?: string; department?: string; team?: string }) {
  if (user.role === 'finance') return { partner: user.partner, branch: user.branch, epfNo: user.epfNo, access: user.access ?? 'Branch' };
  if (user.role === 'insurer') return { insurer: user.insurer };
  return { team: user.team ?? user.department };
}

function publicUser(user: DirectoryUser) {
  return {
    userCode: user.userCode,
    fullName: user.name,
    role: user.role,
    name: user.name,
    email: user.email,
    ...roleFields(user)
  };
}

export function createLoginRoutes(wh24Client: WorkHub24Client, wf02Results: Wf02ResultTracker) {
  const router = express.Router();

  router.post('/request-otp', limiter(5), async (req, res) => {
    const parsed = requestOtpSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'BAD_REQUEST', 'Enter your User ID or mobile number.');
    const { mode, value } = parsed.data;
    const next = safeNext(parsed.data.next);
    try {
      const wanted = mode === 'emp' ? value.trim().toUpperCase() : normalizeMobile94(value);
      const matches = (row: Record<string, unknown>) => mode === 'emp'
        ? String(row.userCode ?? '').trim().toUpperCase() === wanted
        : Boolean(wanted) && normalizeMobile94(row.mobile) === wanted;

      const found: { view: UserView; row: Record<string, unknown> }[] = [];
      for (const view of viewsForNext(next, asibViewAvailable(wh24Client))) {
        const row = await findActiveUserRow(wh24Client, view, matches, mode === 'emp' ? 'User ID' : 'mobile');
        if (row) found.push({ view, row });
      }

      const notFound = mode === 'phone'
        ? 'This mobile number is not registered. Please contact HR or IT Support.'
        : 'This User ID is not registered. Please contact HR or IT Support.';
      if (!found.length) return fail(res, 404, 'NOT_FOUND', notFound);
      if (found.length > 1) {
        // Same person (or number) in both lists and no next to choose between them.
        return fail(res, 409, 'AMBIGUOUS', mode === 'phone'
          ? 'This number is registered more than once. Sign in with your User ID instead.'
          : 'This User ID is registered more than once. Please contact HR or IT Support.');
      }

      const user = await toDirectoryUser(wh24Client, found[0].view, found[0].row);
      if (!/^947\d{8}$/.test(normalizeMobile94(user.mobile))) {
        console.warn('Sign-in user has no valid Sri Lankan mobile; no code sent.', { role: user.role });
        return fail(res, 404, 'NOT_FOUND', notFound);
      }

      const { challengeId, code, expiresAt, replaced } = createChallenge(user);
      // A resend replaces the previous code: its WF-02 card ends as Expired.
      if (replaced?.wf02CardId) void wf02Results.resolve(replaced.wf02CardId, 'Expired');
      let cardId: string;
      try {
        cardId = await createSignInCodeCard(wh24Client, user, code);
      } catch (error) {
        dropChallenge(challengeId);
        throw error;
      }
      // The WF-02 card id is stored with THIS challenge, so verify completes this card, never "the latest".
      setChallengeCard(challengeId, cardId);
      // The tracker marks the card Expired if the code is never used (timer, plus a sweep on start).
      await wf02Results.track(cardId, expiresAt);
      // Forget the unused challenge itself once it has run out.
      const timer = setTimeout(() => takeExpiredChallengeCard(challengeId), Math.max(0, expiresAt - Date.now()) + 50);
      timer.unref();

      return res.status(200).set('cache-control', 'no-store').json({
        challengeId,
        userCode: user.userCode,
        fullName: user.name,
        maskedPhone: maskedPhone(user.mobile),
        expiresInSeconds: OTP_WINDOW_MS / 1000
      });
    } catch (error) {
      console.error('Sign-in code request failed.', { error: error instanceof Error ? error.message : String(error) });
      return fail(res, 502, 'SERVER_ERROR', 'Something went wrong. Please try again.');
    }
  });

  router.post('/verify-otp', limiter(15), async (req, res) => {
    const parsed = verifyOtpSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 410, 'OTP_EXPIRED', 'This code has expired. Please request a new code.');
    const result = checkChallenge(parsed.data.challengeId, parsed.data.code.trim());

    if (result.status === 'expired') {
      if (result.wf02CardId) void wf02Results.resolve(result.wf02CardId, 'Expired');
      return fail(res, 410, 'OTP_EXPIRED', 'This code has expired. Please request a new code.');
    }
    if (result.status === 'locked') {
      if (result.justLocked && result.wf02CardId) void wf02Results.resolve(result.wf02CardId, 'Failed');
      return fail(res, 423, 'OTP_LOCKED', 'Too many incorrect attempts. Please request a new code.', { attemptsLeft: 0 });
    }
    if (result.status === 'incorrect') {
      return fail(res, 401, 'OTP_INCORRECT', 'That code is not correct.', { attemptsLeft: result.attemptsLeft });
    }

    // Same as the email sign-in: complete "Awaiting Verification" on this challenge's own card.
    if (result.wf02CardId) void wf02Results.resolve(result.wf02CardId, 'Verified');
    // The same app-wide session the email sign-in issues.
    const session = issueSession({ user: sessionUserOf(result.user), purpose: signInPurpose(result.user.role) });
    return res.status(200).set('cache-control', 'no-store').json({
      token: session.token,
      expiresInSeconds: session.expiresInSeconds,
      expiresAt: session.expiresAt,
      user: publicUser(result.user)
    });
  });

  router.get('/me', (req, res) => {
    const session = activeSession(req.headers.authorization);
    if (!session) return fail(res, 401, 'UNAUTHENTICATED', 'Please sign in.');
    const { user } = session;
    return res.status(200).set('cache-control', 'no-store').json({
      userCode: user.userCode ?? '',
      fullName: user.name,
      role: user.role,
      name: user.name,
      email: user.email,
      ...roleFields(user),
      expiresInSeconds: Math.max(0, Math.round((session.expiresAt - Date.now()) / 1000))
    });
  });

  // Ends either kind of session (email link or /login).
  router.post('/logout', (req, res) => {
    const token = bearerToken(req.headers.authorization);
    if (token) clearSession(token);
    return res.status(200).json({ ok: true });
  });

  return router;
}
