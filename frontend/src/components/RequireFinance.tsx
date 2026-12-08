import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useSession } from '../lib/session';

/** "/" and Screen 1: with no finance session, go to /login and come back here after sign-in. */
export function RequireFinance({ children }: { children: ReactNode }) {
  const { session } = useSession('finance');
  const location = useLocation();
  if (!session) {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  }
  return <>{children}</>;
}
