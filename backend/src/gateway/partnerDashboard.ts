import { sriLankaDate } from './pricing/motorRating.js';
import type { GatewayService } from './service.js';
import { averageTurnaroundMinutes, formatTurnaround } from './turnaround.js';
import { PENDING_STATUSES, type GatewayRequest, type Policy, type Scope } from './types.js';

export const PERIODS = ['month', 'quarter', 'year'] as const;
export type Period = (typeof PERIODS)[number];

const DAY = 86_400_000;
const r2 = (n: number) => Math.round(n * 100) / 100;

export interface PartnerDashboard {
  period: Period;
  from: string;
  to: string;
  scope: { partnerCode: string; branch: string; allBranches: boolean };
  kpis: {
    policiesCompleted: number;
    policiesPending: number;
    commissionEarned: number;
    premiumEarned: number;
    averageTurnaround: { minutes: number | null; label: string; count: number };
  };
  /** This calendar year, January first. */
  monthly: { month: number; issued: number; premium: number; commission: number }[];
  branches: { branch: string; requests: number; pending: number; issued: number; premium: number; commission: number }[];
  insurers: { insurerCode: string; insurerName: string; issued: number; premium: number; commission: number; sharePct: number }[];
  collection: { status: 'Paid' | 'Payment pending' | 'Overdue'; count: number; premium: number }[];
  renewals: { policyNo: string; customerName: string; vehicle: string; insurerName: string; branch: string; endDate: string; premium: number; daysLeft: number }[];
}

/**
 * Net premium of a policy: the request's quote net premium (before the policy fee and taxes). When a referral
 * loading revised the premium, net is scaled by revisedPremium / the original final premium. Without its
 * request (or a usable quote) the policy premium is used.
 */
export function netPremiumOf(policy: Pick<Policy, 'premium'>, request?: Pick<GatewayRequest, 'quote' | 'referral'>): number {
  const net = request?.quote?.net;
  const final = request?.quote?.final;
  if (!request || !(typeof net === 'number' && net > 0) || !(typeof final === 'number' && final > 0)) return policy.premium;
  const revised = request.referral?.revisedPremium;
  return r2(revised ? (net * revised) / final : net);
}

/** First day (YYYY-MM-DD, Sri Lanka) of the period that contains today. */
function periodStart(period: Period, today: string): string {
  const [y, m] = today.split('-').map(Number) as [number, number];
  if (period === 'year') return `${y}-01-01`;
  if (period === 'month') return `${y}-${String(m).padStart(2, '0')}-01`;
  const qm = Math.floor((m - 1) / 3) * 3 + 1;
  return `${y}-${String(qm).padStart(2, '0')}-01`;
}

const lk = (iso: string) => sriLankaDate(new Date(iso));

/** Management dashboard for a partner: a branch user's own branch, or every branch for "All branches". */
export async function partnerDashboard(service: GatewayService, scope: Scope, period: Period = 'year', now = new Date()): Promise<PartnerDashboard> {
  if (scope.kind !== 'partner') throw new Error('The partner dashboard is for partner users.');
  const [requests, policies, insurers] = await Promise.all([service.listRequests(scope), service.listPolicies(scope), service.listInsurers()]);
  const pct = new Map(insurers.map((i) => [i.code, i.partnerCommissionPct ?? 0]));
  const byNo = new Map(requests.map((r) => [r.requestNo, r]));
  // Commission = net premium x the insurer's partnerCommissionPct (never the gross premium with fee and taxes).
  const commission = (p: Policy) => r2((netPremiumOf(p, byNo.get(p.requestNo)) * (pct.get(p.insurerCode) ?? 0)) / 100);

  const today = sriLankaDate(now);
  const from = periodStart(period, today);
  const inPeriod = (iso?: string) => Boolean(iso) && lk(iso!) >= from && lk(iso!) <= today;

  const issued = policies.filter((p) => inPeriod(p.issuedAt));
  const pending = requests.filter((r) => PENDING_STATUSES.includes(r.status));
  const covered = requests.filter((r) => inPeriod(r.coverNote?.at));
  const turnaround = averageTurnaroundMinutes(covered);

  const year = today.slice(0, 4);
  const monthly = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, issued: 0, premium: 0, commission: 0 }));
  for (const p of policies) {
    const d = lk(p.issuedAt);
    if (d.slice(0, 4) !== year) continue;
    const m = monthly[Number(d.slice(5, 7)) - 1]!;
    m.issued += 1;
    m.premium = r2(m.premium + p.premium);
    m.commission = r2(m.commission + commission(p));
  }

  const branchNames = [...new Set([...requests.map((r) => r.branch), ...policies.map((p) => p.branch)])].filter(Boolean).sort();
  const periodRequests = requests.filter((r) => inPeriod(r.createdAt));
  const branches = branchNames.map((branch) => {
    const mine = issued.filter((p) => p.branch === branch);
    return {
      branch,
      requests: periodRequests.filter((r) => r.branch === branch).length,
      pending: pending.filter((r) => r.branch === branch).length,
      issued: mine.length,
      premium: r2(mine.reduce((s, p) => s + p.premium, 0)),
      commission: r2(mine.reduce((s, p) => s + commission(p), 0))
    };
  });

  const premiumEarned = r2(issued.reduce((s, p) => s + p.premium, 0));
  const insurerRows = insurers
    .map((ins) => {
      const mine = issued.filter((p) => p.insurerCode === ins.code);
      const premium = r2(mine.reduce((s, p) => s + p.premium, 0));
      return {
        insurerCode: ins.code,
        insurerName: ins.name,
        issued: mine.length,
        premium,
        commission: r2(mine.reduce((s, p) => s + commission(p), 0)),
        sharePct: premiumEarned ? Math.round((premium / premiumEarned) * 1000) / 10 : 0
      };
    })
    .filter((row) => row.issued > 0 || insurers.length <= 5)
    .sort((a, b) => b.premium - a.premium);

  const paymentOf = (p: Policy): 'Paid' | 'Payment pending' | 'Overdue' =>
    p.paymentStatus === 'Paid' ? 'Paid' : p.paymentStatus === 'Overdue' || (p.paymentDue && p.paymentDue < today) ? 'Overdue' : 'Payment pending';
  const collection = (['Paid', 'Payment pending', 'Overdue'] as const).map((status) => {
    const mine = issued.filter((p) => paymentOf(p) === status);
    return { status, count: mine.length, premium: r2(mine.reduce((s, p) => s + p.premium, 0)) };
  });

  const renewals = policies
    .map((p) => ({ p, daysLeft: Math.ceil((new Date(`${p.endDate}T00:00:00Z`).getTime() - new Date(`${today}T00:00:00Z`).getTime()) / DAY) }))
    .filter(({ daysLeft }) => daysLeft >= 0 && daysLeft <= 60)
    .sort((a, b) => a.daysLeft - b.daysLeft)
    .map(({ p, daysLeft }) => ({ policyNo: p.policyNo, customerName: p.customerName, vehicle: p.vehicle, insurerName: p.insurerName, branch: p.branch, endDate: p.endDate, premium: p.premium, daysLeft }));

  return {
    period,
    from,
    to: today,
    scope: { partnerCode: scope.partnerCode, branch: scope.branch, allBranches: scope.allBranches === true },
    kpis: {
      policiesCompleted: issued.length,
      policiesPending: pending.length,
      commissionEarned: r2(issued.reduce((s, p) => s + commission(p), 0)),
      premiumEarned,
      averageTurnaround: { minutes: turnaround === null ? null : Math.round(turnaround * 10) / 10, label: formatTurnaround(turnaround), count: covered.length }
    },
    monthly,
    branches,
    insurers: insurerRows,
    collection,
    renewals
  };
}

export type { GatewayRequest };
