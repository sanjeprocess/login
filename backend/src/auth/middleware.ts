import type { NextFunction, Request, Response } from 'express';

import { ApiError } from '../errors.js';
import { activeSession, getSessionFromAuthorization } from './sessionService.js';
import type { SessionUser } from '../types.js';

/**
 * A live session of the given role. Sessions are app-wide (email link or /login sign-in), so this
 * checks the role only; each screen route then checks the request (services/requestAccess.ts).
 */
export function requireSession(role: SessionUser['role']) {
  return requireRole(role);
}

/** A live session with one of these roles (gateway screens: Partner = finance, Insurer, ASIB). */
export function requireRole(...roles: SessionUser['role'][]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!getSessionFromAuthorization(req.headers.authorization)) {
      return next(new ApiError('SESSION_EXPIRED', 'Session expired or missing.'));
    }
    const session = activeSession(req.headers.authorization);
    if (!session) {
      return next(new ApiError('SESSION_EXPIRED', 'Session expired or invalid.'));
    }
    if (!roles.includes(session.user.role)) {
      return next(new ApiError('NOT_AUTHORISED', 'You are not authorised for this action.'));
    }
    (req as Request & { session?: unknown }).session = session;
    return next();
  };
}

/** The session user requireSession attached to the request. */
export function sessionUser(req: Request): SessionUser {
  const session = (req as Request & { session?: { user?: SessionUser } }).session;
  if (!session?.user) throw new ApiError('SESSION_EXPIRED', 'Session expired or missing.');
  return session.user;
}
