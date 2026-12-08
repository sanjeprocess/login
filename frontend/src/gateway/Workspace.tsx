import { useEffect, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useApi } from '../api/client';
import type { Session, SessionUser } from '../api/types';
import { setAppSession, useSession } from '../lib/session';
import { useIbg } from './api';
import { Icon } from './blocks';
import { initials } from './format';
import { C, I } from './theme';
import { CLOSED_STATUSES } from './types';
import './gateway.css';

export type Role = 'finance' | 'insurer' | 'asib';

type MenuItem = [id: string, label: string, icon: string, to: string, countKey?: string] | [id: string, label: string];

/** Partner management ("All branches"): dashboard and policies only. */
const MANAGEMENT_MENU: MenuItem[] = [['dash', 'Dashboard', I.chart, '/p/dashboard'], ['pol', 'Policies', I.renew, '/p/policies']];

export const isManagement = (u: Pick<SessionUser, 'role' | 'access'>) => u.role === 'finance' && u.access === 'All branches';

/** Menus from the design (MENUS in COMP.Main). Partner = finance user. */
const MENUS: Record<Role, MenuItem[]> = {
  finance: [['home', 'Home', I.home, '/p/home'], ['quote', 'New quote', I.plus, '/quote'], ['req', 'My requests', I.list, '/p/requests', 'open'], ['pol', 'Policies & renewals', I.renew, '/p/policies'], ['dash', 'Dashboard', I.chart, '/p/dashboard']],
  insurer: [['home', 'Home', I.home, '/i/home'], ['ref', 'Referrals', I.inbox, '/i/referrals', 'referrals'], ['bind', 'Binding queue', I.check, '/i/bindings', 'bindings'], ['up', 'Policy upload', I.upload, '/i/uploads', 'uploads'], ['pol', 'My policies', I.shield, '/i/policies']],
  asib: [
    ['home', 'Overview', I.home, '/a/overview'], ['queue', 'Work queue', I.list, '/a/queue'], ['exc', 'Exceptions', I.alert, '/a/exceptions'], ['desk', 'Desk submissions', I.brief, '/a/desk-new'],
    ['case', 'Desk cases', I.file, '/a/desk-case'], ['cust', 'Customers & risks', I.users, '/a/customers'], ['pol', 'Policies & renewals', I.renew, '/a/policies'], ['pay', 'Payments', I.card, '/a/payments'],
    ['clm', 'Claims', I.heart, '/a/claims'], ['rep', 'Reports & MIS', I.chart, '/a/reports'], ['g', 'Admin'], ['usr', 'Users', I.user, '/a/users'], ['org', 'Partners & insurers', I.building, '/a/partners'],
    ['plan', 'Plans & questions', I.sliders, '/a/plans'], ['price', 'Pricing versions', I.layers, '/a/pricing'], ['aud', 'Audit log', I.clock, '/a/audit'],
  ],
};

/** The signed-in user's session for a workspace (RequireRole guarantees it exists). */
export function useWorkspaceSession(role: Role): Session {
  const { session } = useSession(role);
  return session!;
}

function orgLine(s: Session) {
  const u = s.user;
  if (u.role === 'finance') return [u.partner, isManagement(u) ? 'All branches' : u.branch].filter(Boolean).join(' · ');
  if (u.role === 'insurer') return `${u.insurer ?? 'Insurer'} · Motor underwriting`;
  return `ASIB · ${u.team || 'Motor desk'}`;
}

/** Live menu counts: open partner requests, or the insurer's three queues. */
function useCounts(role: Role, token: string) {
  const ibg = useIbg();
  const [counts, setCounts] = useState<Record<string, number>>({});
  const { key } = useLocation();
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        if (role === 'finance') {
          const all = await ibg.listRequests(token);
          if (live) setCounts({ open: all.filter((r) => !CLOSED_STATUSES.includes(r.status)).length });
        } else if (role === 'insurer') {
          const [referrals, bindings, uploads] = await Promise.all([ibg.insurerQueue(token, 'referrals'), ibg.insurerQueue(token, 'bindings'), ibg.insurerQueue(token, 'uploads')]);
          if (live) setCounts({ referrals: referrals.length, bindings: bindings.length, uploads: uploads.length });
        }
      } catch {
        /* counts are a convenience */
      }
    };
    void load();
    return () => {
      live = false;
    };
  }, [ibg, role, token, key]);
  return counts;
}

export interface Heading {
  pre: string;
  accent?: string;
  sub: string;
  btn?: { l: string; icon?: string; to?: string; onClick?: () => void; disabled?: boolean };
}

export function Workspace({ role, active, h, children }: { role: Role; active: string; h: Heading; children: ReactNode }) {
  const session = useWorkspaceSession(role);
  const navigate = useNavigate();
  const api = useApi();
  const counts = useCounts(role, session.token);
  const [menuOpen, setMenuOpen] = useState(false);

  async function signOut() {
    try {
      await api.logout(session.token);
    } catch {
      /* the browser session ends either way */
    }
    setAppSession(null);
    navigate('/login', { replace: true });
  }

  const go = (to: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    setMenuOpen(false);
    navigate(to);
  };

  return (
    <div className={`ibg${menuOpen ? ' menu-open' : ''}`}>
      <nav aria-label="Main menu" className="ibg-nav">
        <div className="ibg-brand">
          <span className="ibg-logo">IBG</span>
          <span className="ibg-brand-name"><span>Insurance Brokers</span><span>Gateway</span></span>
        </div>
        {(isManagement(session.user) ? MANAGEMENT_MENU : MENUS[role]).map((m) => {
          if (m.length === 2) return <span key={m[0]} className="ibg-group">{m[1]}</span>;
          const [id, label, icon, to, countKey] = m;
          const count = countKey ? counts[countKey] : undefined;
          return (
            <a key={id} href={to} onClick={go(to)} aria-current={id === active ? 'page' : undefined} className="ibg-item">
              <Icon d={icon} />
              <span>{label}</span>
              {count ? <span className="ibg-count" aria-label={`${count} waiting`}>{count}</span> : null}
            </a>
          );
        })}
        <div className="ibg-nav-foot">
          <a href="#settings" className="ibg-item" onClick={(e) => e.preventDefault()}><Icon d={I.settings} /><span>Settings</span></a>
          <a href="#support" className="ibg-item" onClick={(e) => e.preventDefault()}><Icon d={I.support} /><span>Support</span></a>
        </div>
      </nav>

      <div className="ibg-main">
        <div className="ibg-topbar">
          <span className="ibg-topbar-brand"><span className="ibg-logo">IBG</span>Brokers Gateway</span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button type="button" aria-label="Notifications" className="ibg-topbar-btn"><Icon d={I.bell} size={18} /></button>
            <button type="button" aria-label={menuOpen ? 'Close menu' : 'Open menu'} aria-expanded={menuOpen} className="ibg-topbar-btn" onClick={() => setMenuOpen(!menuOpen)}><Icon d={menuOpen ? I.x : I.menu} size={18} sw={2} /></button>
          </span>
        </div>

        <header className="ibg-header">
          <div className="ibg-title">
            <h1>{h.pre}{h.accent && <span className="accent">{h.accent}</span>}</h1>
            <p>{h.sub}</p>
          </div>
          <div className="ibg-header-tools">
            {h.btn && (
              <button type="button" className="ibg-primary-link" disabled={h.btn.disabled} onClick={() => (h.btn!.onClick ? h.btn!.onClick() : h.btn!.to && navigate(h.btn!.to))}>
                <Icon d={h.btn.icon ?? I.plus} size={18} sw={2} />{h.btn.l}
              </button>
            )}
            <button type="button" aria-label="Notifications" className="ibg-round"><Icon d={I.bell} /><span className="ibg-dot" /></button>
            <button type="button" aria-label="Settings" className="ibg-round"><Icon d={I.settings} /></button>
            <div className="ibg-user">
              <span className="ibg-avatar">{initials(session.user.name)}</span>
              <span className="ibg-user-text">
                <b>{session.user.name}</b>
                {session.user.role === 'finance' && session.user.epfNo && <span className="ibg-user-epf">EPF {session.user.epfNo}</span>}
                <span>{orgLine(session)}</span>
                <button type="button" className="ibg-signout" onClick={signOut}>Sign out</button>
              </span>
            </div>
          </div>
        </header>
        {children}
      </div>
    </div>
  );
}

/** Loading / error states inside a workspace grid. */
export function LoadState({ loading, error, onRetry }: { loading: boolean; error: { message: string } | null; onRetry?: () => void }) {
  if (loading) return <div className="ibg-loading" role="status">Loading…</div>;
  if (error) {
    return (
      <div className="ibg-banner" role="alert" style={{ background: C.redSoft, color: C.redDark }}>
        <Icon d={I.alert} size={22} sw={2} />
        <span><b>Could not load this screen</b><span>{error.message}</span></span>
        {onRetry && <button type="button" style={{ color: C.redDark }} onClick={onRetry}>Try again</button>}
      </div>
    );
  }
  return null;
}
