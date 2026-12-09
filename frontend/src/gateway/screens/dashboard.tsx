import { useState } from 'react';
import { BlockView, Card, Cc, chart, ListView, MONTHS, S, Table, kpi } from '../blocks';
import { dateLong, initials, money, whole } from '../format';
import { I } from '../theme';
import type { DashboardPeriod, PartnerDashboard } from '../types';
import { LoadState, useWorkspaceSession, Workspace } from '../Workspace';
import { useGatewayData } from './shared';

const PERIODS: [DashboardPeriod, string][] = [['month', 'This month'], ['quarter', 'This quarter'], ['year', 'This year']];
const enc = encodeURIComponent;

/** LKR in millions for KPI tiles: "LKR 1.24M" (thousands below a million). */
function lkrShort(n: number) {
  if (n >= 1_000_000) return `LKR ${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `LKR ${Math.round(n / 1_000)}K`;
  return `LKR ${whole(n)}`;
}

/** Chart axis: a round top value and 5 labels. */
function axis(values: number[], min = 4) {
  const max = Math.max(min, ...values);
  const step = 10 ** Math.floor(Math.log10(max / 4 || 1));
  const top = Math.ceil(max / 4 / step) * step * 4;
  return { top, labels: [top, (top * 3) / 4, top / 2, top / 4, 0] };
}

/**
 * Management dashboard (p-dashboard): KPIs for the period, monthly premium and policies, branches,
 * insurers, collection and renewals. A branch user sees their branch; "All branches" sees the partner.
 */
export function PartnerDashboardScreen() {
  const session = useWorkspaceSession('finance');
  const [p, setP] = useState(2);
  const period = PERIODS[p][0];
  const { data, error, loading, reload } = useGatewayData('finance', (api, t) => api.partnerDashboard(t, period), [period]);
  const all = session.user.access === 'All branches';
  const org = all ? `${session.user.partner ?? 'Partner'} · all branches` : [session.user.partner, session.user.branch].filter(Boolean).join(' · ');
  return (
    <Workspace role="finance" active="dash" h={{ pre: 'Dashboard', sub: `Policies, premium and commission for ${org}` }}>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data && <DashboardBody d={data} periodIndex={p} onPeriod={setP} showBranches={all || data.branches.length > 1} />}
    </Workspace>
  );
}

function DashboardBody({ d, periodIndex, onPeriod, showBranches }: { d: PartnerDashboard; periodIndex: number; onPeriod: (i: number) => void; showBranches: boolean }) {
  const k = d.kpis;
  const periodLabel = PERIODS[periodIndex][1].toLowerCase();
  const year = d.to.slice(0, 4);
  const month = Number(d.to.slice(5, 7)) - 1;
  const premiumM = d.monthly.map((m) => Math.round((m.premium / 1_000_000) * 100) / 100);
  const commissionM = d.monthly.map((m) => Math.round((m.commission / 1_000_000) * 100) / 100);
  const issued = d.monthly.map((m) => m.issued);
  const money1 = axis([...premiumM, ...commissionM], 1);
  const count = axis(issued);
  const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
  const kpis = [
    kpi('Policies completed', String(k.policiesCompleted), `Issued ${periodLabel}`, I.shield, 'green', 1),
    kpi('Policies pending', String(k.policiesPending), 'Consent, referral, binding, documents or policy', I.clock, 'amber', 1),
    kpi('Commission earned', lkrShort(k.commissionEarned), `Net premium (before policy fee and taxes) × insurer rate, policies issued ${periodLabel}`, I.money, 'teal', 1),
    kpi('Premium earned', lkrShort(k.premiumEarned), `Policies issued ${periodLabel}`, I.card, 'blue', 1),
    kpi('Average turnaround', k.averageTurnaround.label, k.averageTurnaround.count ? `Request to cover note · ${k.averageTurnaround.count} requests` : 'No cover notes in this period', I.renew, 'blue', 1),
  ];
  return (
    <main className="ibg-grid">
      <Card span={12} bare aria="Period">
        <div className="ibg-dash-bar">
          <span>{dateLong(d.from)} – {dateLong(d.to)}</span>
          <div role="group" aria-label="Period" className="ibg-seg white">
            {PERIODS.map(([, l], i) => <button key={l} type="button" aria-pressed={i === periodIndex} onClick={() => onPeriod(i)}>{l}</button>)}
          </div>
        </div>
      </Card>
      <section aria-label="Key figures" className="ibg-kpi-row" style={{ gridColumn: 'span 12' }}>
        {kpis.map((b, i) => <BlockView key={i} b={b} id={`dash-kpi-${i}`} />)}
      </section>
      <BlockView id="dash-premium" b={chart('Premium and commission', `LKR millions by month, ${year}`, {
        series: [premiumM, commissionM], names: ['Premium', 'Commission'], max: money1.top, yl: money1.labels.map(fmt), xl: MONTHS,
        tip: month, tipLabel: `${MONTHS[month]} ${year}`, tipValue: `LKR ${money(d.monthly[month]?.premium ?? 0)} premium · LKR ${money(d.monthly[month]?.commission ?? 0)} commission`, span: 7,
      })} />
      <BlockView id="dash-issued" b={chart('Policies issued', `By month, ${year}`, {
        series: [issued], names: ['Policies issued'], max: count.top, yl: count.labels.map(fmt), xl: MONTHS,
        tip: month, tipLabel: `${MONTHS[month]} ${year}`, tipValue: `${issued[month] ?? 0} issued`, span: 5,
      })} />
      {showBranches && (
        <Card span={12} title="Branches" sub={`Requests and policies ${periodLabel}`}>
          <Table
            title="Branches"
            cols={['Branch', ['Requests', 'r'], ['Pending', 'r'], ['Issued', 'r'], ['Premium (LKR)', 'r'], ['Commission (LKR)', 'r']]}
            rows={d.branches.map((b) => [S(b.branch, '', true), String(b.requests), String(b.pending), String(b.issued), money(b.premium), money(b.commission)])}
            minW="760px"
            empty="No branch activity yet."
          />
        </Card>
      )}
      <Card span={7} title="Insurers" sub={`Policies issued ${periodLabel}`}>
        <Table
          title="Insurers"
          cols={['Insurer', ['Issued', 'r'], ['Premium (LKR)', 'r'], ['Commission (LKR)', 'r'], ['Share', 'r']]}
          rows={d.insurers.map((i) => [S(i.insurerName, '', true), String(i.issued), money(i.premium), money(i.commission), `${i.sharePct}%`])}
          minW="600px"
          empty="No policies issued yet."
        />
      </Card>
      <Card span={5} title="Collection" sub={`Premium on policies issued ${periodLabel}`}>
        <Table
          title="Collection"
          cols={['Payment', ['Policies', 'r'], ['Premium (LKR)', 'r']]}
          rows={d.collection.map((c) => [Cc(c.status), String(c.count), money(c.premium)])}
          minW="320px"
        />
      </Card>
      <Card span={12} title="Renewals due" sub="Policies expiring in the next 60 days" link="Policies" linkTo="/p/policies">
        <ListView
          items={d.renewals.map((r) => ({ av: initials(r.customerName), t: `${r.customerName} · ${r.policyNo}`, s: `${r.vehicle} · ${r.insurerName}${showBranches ? ` · ${r.branch}` : ''}`, v: dateLong(r.endDate), vs: `Due in ${r.daysLeft} days`, to: `/p/policies/${enc(r.policyNo)}` }))}
          empty="No policies expire in the next 60 days."
        />
      </Card>
    </main>
  );
}
