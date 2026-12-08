import { useCallback, useEffect, useState } from 'react';
import type { Session, SessionUser } from '../api/types';

type Role = SessionUser['role'];

/*
 * ONE app-wide session, whichever sign-in made it: the /login page (User ID or mobile) or the
 * email sign-in (OtpGate) on an email-link screen. It holds the token plus the user's role, name
 * and userCode, lasts 30 minutes, and is cleared when the tab closes or on sign-out.
 * It is not tied to a request: the backend checks the request on every screen route.
 */

export const SESSION_KEY = 'mig.session';

const listeners = new Set<() => void>();

export function readSession(): Session | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    if (!s.token || !s.user?.role || !s.expiresAt || new Date(s.expiresAt).getTime() <= Date.now()) {
      sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
    return s;
  } catch {
    return null;
  }
}

/** Write (or clear) the app-wide session and tell every screen. */
export function setAppSession(s: Session | null) {
  try {
    if (s) sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* storage unavailable: the session simply lasts for this page view */
  }
  listeners.forEach((listener) => listener());
}

/** The app-wide session (any role); `expired` turns true when it ran out on this screen. */
export function useAppSession() {
  const [session, setState] = useState<Session | null>(() => readSession());
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    const listener = () => {
      const next = readSession();
      setState(next);
      if (next) setExpired(false);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (!session) return;
    const ms = new Date(session.expiresAt).getTime() - Date.now();
    const t = setTimeout(() => {
      setExpired(true);
      setAppSession(null);
    }, Math.max(0, ms));
    return () => clearTimeout(t);
  }, [session]);

  return { session, expired };
}

/**
 * The session a screen can use: the app-wide session when it has this screen's role, else null
 * (the screen then shows its sign-in). Setting it replaces the app-wide session.
 */
export function useSession(role: Role) {
  const { session, expired } = useAppSession();
  const set = useCallback((s: Session | null) => setAppSession(s), []);
  const end = useCallback(() => setAppSession(null), []);
  return { session: session && session.user.role === role ? session : null, setSession: set, endSession: end, expired };
}

/** Seconds left until an ISO time, updated every second. */
export function useSecondsLeft(untilIso?: string) {
  const calc = () => (untilIso ? Math.max(0, Math.round((new Date(untilIso).getTime() - Date.now()) / 1000)) : 0);
  const [left, setLeft] = useState(calc);
  useEffect(() => {
    setLeft(calc());
    if (!untilIso) return;
    const t = setInterval(() => setLeft(calc()), 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [untilIso]);
  return left;
}

/** Simple countdown from a number of seconds (used for the resend timer). */
export function useCountdown(start: number, runKey: unknown) {
  const [left, setLeft] = useState(start);
  useEffect(() => {
    setLeft(start);
    if (start <= 0) return;
    const t = setInterval(() => setLeft((x) => (x <= 1 ? (clearInterval(t), 0) : x - 1)), 1000);
    return () => clearInterval(t);
  }, [start, runKey]);
  return left;
}
