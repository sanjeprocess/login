import express from 'express';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';

import { ApiError } from '../errors.js';
import {
  createOtp,
  getOtpState,
  setOtpWorkHubCardId,
  takeOtpWorkHubCardId,
  verifyOtp
} from '../auth/otpService.js';
import { issueSession } from '../auth/sessionService.js';
import { getItemByRequestNo } from '../services/requestService.js';
import { requireOpenTask } from '../services/taskAccess.js';
import { requireLinkedToRequest } from '../services/requestAccess.js';
import { createSignInCodeCard } from '../services/signInCodes.js';
import type { Wf02ResultTracker } from '../services/wf02Results.js';
import { findActiveUserRow, sessionUserOf, toDirectoryUser, type DirectoryUser } from '../services/users.js';
import type { WorkHub24Client } from '../wh24/client.js';

// Which linked screen the sign-in is for. Screen 2 ("response") and Screen 4 ("binding")
// both use insurer_signin, so the screen decides which WF-01 task must be open.
const screenSchema = z.enum(['response', 'compare', 'binding', 'payment']).optional();
type SignInScreen = z.infer<typeof screenSchema>;

const otpRequestSchema = z.object({
  email: z.string().email(),
  purpose: z.enum(['finance_signin', 'insurer_signin']),
  requestNo: z.string().optional(),
  screen: screenSchema
});

const otpVerifySchema = z.object({
  email: z.string().email(),
  code: z.string().regex(/^\d{6}$/),
  purpose: z.enum(['finance_signin', 'insurer_signin']),
  requestNo: z.string().optional(),
  screen: screenSchema
});

function signInTaskName(
  fields: Record<string, unknown>,
  purpose: 'finance_signin' | 'insurer_signin',
  screen: SignInScreen
): string {
  const packageSelected = Boolean(String(fields.I2 ?? '').trim());
  if (purpose === 'finance_signin') {
    if (screen && screen !== 'compare') {
      throw new ApiError('VALIDATION', 'This screen does not accept finance sign-in.');
    }
    // Screen 3 and the customer OTP step share the compare page.
    return packageSelected ? 'Awaiting OTP Verification' : 'Awaiting Package Selection';
  }
  if (screen === 'compare') throw new ApiError('VALIDATION', 'This screen does not accept insurer sign-in.');
  if (screen === 'payment') throw new ApiError('REQUEST_CLOSED', 'This request is closed.');
  if (screen === 'response') return 'Awaiting Insurer Responses';
  if (screen === 'binding') return 'Awaiting Policy Upload';
  return packageSelected ? 'Awaiting Policy Upload' : 'Awaiting Insurer Responses';
}

async function requireSignInTask(
  client: WorkHub24Client,
  card: NonNullable<Awaited<ReturnType<typeof getItemByRequestNo>>>,
  purpose: 'finance_signin' | 'insurer_signin',
  screen: SignInScreen
): Promise<void> {
  await requireOpenTask(client, card, signInTaskName(card.fields, purpose, screen));
}

/** Active user for an email in the finance users or insurer users view (by purpose), or null. */
async function resolveUserByEmail(
  client: WorkHub24Client,
  email: string,
  purpose: 'finance_signin' | 'insurer_signin'
): Promise<DirectoryUser | null> {
  const normalized = email.toLowerCase();
  const view = purpose === 'finance_signin' ? 'ds_finance_user' : 'ds_insurer_user';
  const row = await findActiveUserRow(client, view, (candidate) => String(candidate.email ?? '').toLowerCase() === normalized, 'email');
  return row ? toDirectoryUser(client, view, row) : null;
}

export function createAuthRoutes(wh24Client: WorkHub24Client, wf02Results: Wf02ResultTracker) {
  const router = express.Router();
  const limiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { code: 'VALIDATION', message: 'Too many OTP requests.' } },
    statusCode: 429
  });

  router.post('/otp/request', limiter, async (req, res, next) => {
    // No personal data in these logs: never the email, mobile or code.
    const raw = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const enumOrInvalid = (value: unknown, allowed: readonly string[]) =>
      value === undefined ? '(none)' : allowed.includes(String(value)) ? String(value) : '(invalid)';
    console.info('OTP request received', {
      screen: enumOrInvalid(raw.screen, ['response', 'compare', 'binding', 'payment']),
      purpose: enumOrInvalid(raw.purpose, ['finance_signin', 'insurer_signin'])
    });
    try {
      const body = otpRequestSchema.parse(req.body);
      if (body.requestNo) {
        const requestItem = await getItemByRequestNo(wh24Client, body.requestNo);
        if (!requestItem) {
          throw new ApiError('LINK_INVALID', 'Request link is invalid.');
        }
        // The same request check every screen route runs (services/requestAccess.ts).
        const linkedUser = await resolveUserByEmail(wh24Client, body.email, body.purpose);
        if (!linkedUser) {
          throw new ApiError('NOT_AUTHORISED', body.purpose === 'finance_signin'
            ? 'Finance user is not linked to this request.'
            : 'Insurer is not linked to this request.');
        }
        await requireLinkedToRequest(wh24Client, requestItem, linkedUser, body.screen);
        await requireSignInTask(wh24Client, requestItem, body.purpose, body.screen);
      }

      const user = await resolveUserByEmail(wh24Client, body.email, body.purpose);
      if (user) {
        const oldCardId = takeOtpWorkHubCardId(user.email, body.purpose, body.requestNo);
        // A resend replaces the previous code: its WF-02 card ends as Expired.
        if (oldCardId) void wf02Results.resolve(oldCardId, 'Expired');

        const code = createOtp({ email: user.email, purpose: body.purpose, requestNo: body.requestNo });
        const cardId = await createSignInCodeCard(wh24Client, user, code, body.requestNo ?? '');
        const expiresAt = setOtpWorkHubCardId(user.email, body.purpose, body.requestNo, cardId);
        // The tracker marks the card Expired if the code is never used (timer, plus a sweep on start).
        await wf02Results.track(cardId, expiresAt ?? Date.now());
      } else {
        // Still answers 200 so emails can't be tested, but say why no SMS will arrive.
        const view = body.purpose === 'finance_signin' ? 'finance users' : 'insurer users';
        console.warn(`OTP request: no active user in the ${view} view matched the email; no WF-02 card created.`, {
          purpose: body.purpose
        });
      }

      return res.status(200).json({ resendAfterSeconds: 60 });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/otp/verify', async (req, res, next) => {
    try {
      const body = otpVerifySchema.parse(req.body);
      if (body.requestNo) {
        const requestItem = await getItemByRequestNo(wh24Client, body.requestNo);
        if (!requestItem) {
          throw new ApiError('LINK_INVALID', 'Request link is invalid.');
        }
        await requireSignInTask(wh24Client, requestItem, body.purpose, body.screen);
      }

      const previousOtpCardId = getOtpState(body.email, body.purpose, body.requestNo)?.workHubCardId;
      const otpResult = verifyOtp({ email: body.email, purpose: body.purpose, requestNo: body.requestNo, code: body.code });
      if (otpResult.ok || otpResult.expired || otpResult.locked) {
        const cardId = takeOtpWorkHubCardId(body.email, body.purpose, body.requestNo) ?? previousOtpCardId;
        if (cardId) {
          const result = otpResult.ok ? 'Verified' : otpResult.expired ? 'Expired' : 'Failed';
          void wf02Results.resolve(cardId, result);
        }
      }
      if (!otpResult.ok) {
        if (otpResult.expired) {
          throw new ApiError('OTP_EXPIRED', 'That code has expired.');
        }
        if (otpResult.locked) {
          throw new ApiError('OTP_LOCKED', 'This code has been locked.');
        }
        throw new ApiError('OTP_INCORRECT', 'That code is not correct.', { attemptsLeft: otpResult.attemptsLeft });
      }

      const user = await resolveUserByEmail(wh24Client, body.email, body.purpose);
      if (!user) {
        throw new ApiError('NOT_AUTHORISED', 'User is not recognised.');
      }

      // Same session as /login issues: one app-wide session for every screen. Request checks
      // run on each screen route, not through the session.
      const sessionUser = sessionUserOf(user);
      const session = issueSession({ user: sessionUser, purpose: body.purpose, requestNo: body.requestNo });

      return res.status(200).json({
        token: session.token,
        expiresAt: session.expiresAt,
        user: {
          name: user.name,
          email: user.email,
          role: user.role,
          userCode: user.userCode,
          ...(user.role === 'finance' ? { partner: user.partner } : { insurer: user.insurer })
        }
      });
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
