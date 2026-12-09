import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Blocks, B, Card, Cc, Chip, custom, kpi, lst, R, S, Table, Toolbar, type Block, type Cell } from '../blocks';
import { dateLong, initials, money, updated, whole } from '../format';
import { I } from '../theme';
import type { GatewayRequest, Policy } from '../types';
import { LoadState, useWorkspaceSession, Workspace } from '../Workspace';
import { PolicyStatusFilter, premiumOf, useGatewayData, vehicleOf } from './shared';

const enc = encodeURIComponent;
const DAY = 86_400_000;
const isToday = (iso: string) => new Date(iso).toDateString() === new Date().toDateString();

export function useRequestFilters(rows: GatewayRequest[], statuses: string[], ranges: number[] | null, defaultRange = 1) {
  const [q, setQ] = useState('');
  const [on, setOn] = useState<number[]>([0]);
  const [range, setRange] = useState(defaultRange);
  const picked = on.filter((i) => i > 0).map((i) => statuses[i]);
  const needle = q.trim().toLowerCase();
  const filtered = rows.filter((r) => {
    if (picked.length && !picked.includes(r.status)) return false;
    if (ranges && Date.now() - new Date(r.updatedAt).getTime() > ranges[range] * DAY) return false;
    if (!needle) return true;
    return [r.requestNo, r.customer.name, r.customer.nic, vehicleOf(r), r.vehicle.registrationNo, r.policyNo ?? ''].some((v) => v.toLowerCase().includes(needle));
  });
  const toggle = (i: number) => {
    if (i === 0) return setOn([0]);
    const next = on.includes(i) ? on.filter((x) => x !== i) : [...on.filter((x) => x !== 0), i];
    setOn(next.length ? next : [0]);
  };
  return { q, setQ, chipOn: (i: number) => on.includes(i), toggle, range, setRange, filtered };
}

const PARTNER_STATUSES = ['All', 'Quoting', 'Awaiting consent', 'Referred', 'Binding', 'Documents pending', 'Awaiting policy', 'Policy issued', 'Declined'];

export function partnerRow(r: GatewayRequest): Cell[] {
  return [
    R(r.requestNo, `/p/requests/${enc(r.requestNo)}`),
    S(r.customer.name, `${r.policyType === 'Individual' ? 'NIC' : 'Reg'} ${r.customer.nic}`),
    vehicleOf(r),
    r.product,
    r.quote.insurerName,
    money(premiumOf(r)),
    Cc(r.status),
    updated(r.updatedAt),
  ];
}

export function PartnerHome() {
  const { data, error, loading, reload } = useGatewayData('finance', async (api, t) => ({ requests: await api.listRequests(t), policies: await api.listPolicies(t) }));
  const [seg, setSeg] = useState(0);
  const navigate = useNavigate();
  const { org, first } = useOrg();
  const all = data?.requests ?? [];
  const policies = data?.policies ?? [];
  const weekAgo = Date.now() - 7 * DAY;
  const issued = policies.filter((p) => new Date(p.issuedAt).getTime() >= weekAgo);
  const awaiting = all.filter((r) => r.status === 'Awaiting consent');
  const stale = awaiting.filter((r) => r.consent.sentAt && Date.now() - new Date(r.consent.sentAt).getTime() > DAY).length;
  const recent = all.filter((r) => (seg === 1 ? isToday(r.updatedAt) : seg === 2 ? new Date(r.updatedAt).getTime() >= weekAgo : true)).slice(0, 5);
  const in30 = policies.filter((p) => { const left = new Date(`${p.endDate}T00:00:00Z`).getTime() - Date.now(); return left >= 0 && left <= 30 * DAY; });
  const yesterday = all.filter((r) => new Date(r.createdAt).toDateString() === new Date(Date.now() - DAY).toDateString()).length;
  const today = all.filter((r) => isToday(r.createdAt)).length;

  const blocks: Block[] = [
    kpi('Quotes today', String(today), `${today - yesterday >= 0 ? '+' : ''}${today - yesterday} compared with yesterday`, I.file, 'blue'),
    kpi('Awaiting consent', String(awaiting.length), stale ? `${stale} sent more than 24 hours ago` : 'All sent in the last 24 hours', I.clock, 'teal'),
    kpi('Referred', String(all.filter((r) => r.status === 'Referred').length), 'With insurer underwriters', I.inbox, 'amber'),
    kpi('Issued this week', String(issued.length), `LKR ${(issued.reduce((s, p) => s + p.premium, 0) / 1_000_000).toFixed(2)}M in premium`, I.shield, 'green'),
    custom(
      <ListRequests items={recent} />,
      { title: 'Recent requests', span: 7, hasHead: true, key: 'recent', seg: ['All', 'Today', 'This week'], segOn: seg, link: 'See all', linkTo: '/p/requests' },
    ),
    lst('Renewals due soon', 'Policies from this branch expiring in 30 days', in30.map((p) => ({ av: initials(p.customerName), t: p.customerName, s: `${p.vehicle} · ${p.insurerName}`, v: dateLong(p.endDate).replace(/ \d{4}$/, ''), vs: `Due in ${Math.ceil((new Date(`${p.endDate}T00:00:00Z`).getTime() - Date.now()) / DAY)} days`, to: `/p/policies/${enc(p.policyNo)}` })), { span: 5, link: 'Open renewals', linkTo: '/p/policies', empty: 'No policies expire in the next 30 days.' }),
  ];

  return (
    <Workspace role="finance" active="home" h={{ pre: 'Welcome, ', accent: first, sub: `Here is what is moving at ${org} today`, btn: { l: 'New quote', icon: I.plus, onClick: () => navigate('/quote') } }}>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data && <SegBlocks blocks={blocks} seg={seg} setSeg={setSeg} />}
    </Workspace>
  );
}

/** The "Recent requests" card needs a controlled segment, so it is drawn here rather than by Blocks. */
function SegBlocks({ blocks, seg, setSeg }: { blocks: Block[]; seg: number; setSeg: (i: number) => void }) {
  return (
    <main className="ibg-grid">
      {blocks.map((b, i) =>
        b.key === 'recent' && b.kind === 'custom' ? (
          <Card key="recent" span={b.span} title={b.title} seg={b.seg} segValue={seg} onSeg={setSeg} link={b.link} linkTo={b.linkTo}>{b.node}</Card>
        ) : (
          <Blocks key={i} blocks={[b]} screen={`p-home-${i}`} />
        ),
      )}
    </main>
  );
}

function ListRequests({ items }: { items: GatewayRequest[] }) {
  const navigate = useNavigate();
  if (!items.length) return <div className="ibg-empty">No requests yet. Start one with New quote.</div>;
  return (
    <ul className="ibg-list">
      {items.map((r) => (
        <li key={r.requestNo}>
          <span className="ibg-av">{initials(r.customer.name)}</span>
          <div className="ibg-list-mid">
            <a className="ibg-list-t" href={`/p/requests/${enc(r.requestNo)}`} onClick={(e) => { e.preventDefault(); navigate(`/p/requests/${enc(r.requestNo)}`); }}>{r.customer.name}</a>
            <span className="ibg-list-s">{r.requestNo} · {vehicleOf(r)}</span>
          </div>
          <div className="ibg-list-right">
            <span className="ibg-list-v">LKR {whole(premiumOf(r))}</span>
            <Chip s={r.status} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Partner name and branch, and first name, from the session (set by /login). */
function useOrg() {
  const s = useWorkspaceSession('finance');
  return { org: [s.user.partner, s.user.branch].filter(Boolean).join(' · ') || 'your branch', first: s.user.name.split(' ')[0] ?? '' };
}

export function PartnerRequests() {
  const navigate = useNavigate();
  const { org } = useOrg();
  const { data, error, loading, reload } = useGatewayData('finance', (api, t) => api.listRequests(t));
  const f = useRequestFilters(data ?? [], PARTNER_STATUSES, [7, 30, 90], 1);
  return (
    <Workspace role="finance" active="req" h={{ pre: 'My requests', sub: `All quote requests from ${org}`, btn: { l: 'New quote', icon: I.plus, onClick: () => navigate('/quote') } }}>
      <main className="ibg-grid">
        <Card span={12} bare aria="Filters">
          <Toolbar search="Search by request no, customer, NIC or vehicle" query={f.q} onQuery={f.setQ} chips={PARTNER_STATUSES.map((l) => ({ l }))} chipOn={f.chipOn} onChip={f.toggle} seg={['7 days', '30 days', '90 days']} segValue={f.range} onSeg={f.setRange} />
        </Card>
        <Card span={12} hasHead={false} aria="Requests">
          <LoadState loading={loading && !data} error={error} onRetry={reload} />
          {data && (
            <Table
              title="Requests"
              cols={['Request No', 'Customer', 'Vehicle', 'Product', 'Insurer', ['Premium (LKR)', 'r'], 'Status', 'Updated']}
              rows={f.filtered.map(partnerRow)}
              minW="980px"
              foot={`Showing ${f.filtered.length ? `1–${f.filtered.length}` : '0'} of ${data.length} requests`}
              empty="No requests match these filters."
            />
          )}
        </Card>
      </main>
    </Workspace>
  );
}

function renewalRows(list: Policy[], to: (p: Policy) => string): Cell[][] {
  return list.map((p) => [
    { link: p.policyNo, to: to(p) },
    S(p.customerName),
    `${p.vehicle} · ${p.registrationNo || '—'}`,
    p.insurerName,
    dateLong(p.endDate),
    money(p.premium),
    Cc(p.policyStatus),
    Cc(p.paymentStatus),
    B('Start renewal', '/quote'),
  ]);
}

export function PartnerPolicies() {
  const { data, error, loading, reload } = useGatewayData('finance', (api, t) => api.listPolicies(t));
  const [seg, setSeg] = useState(1);
  const [policyStatus, setPolicyStatus] = useState('');
  const { org } = useOrg();
  const all = data ?? [];
  const listed = all.filter((p) => !policyStatus || p.policyStatus === policyStatus);
  // A cancelled policy is not renewed.
  const within = (days: number) => all.filter((p) => p.policyStatus !== 'Cancelled').filter((p) => { const left = new Date(`${p.endDate}T00:00:00Z`).getTime() - Date.now(); return left >= 0 && left <= days * DAY; });
  const windows = [7, 30, 60];
  const due = within(windows[seg]);
  const to = (p: Policy) => `/p/policies/${enc(p.policyNo)}`;
  return (
    <Workspace role="finance" active="pol" h={{ pre: 'Policies & renewals', sub: `Issued policies for ${org}` }}>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data && (
        <main className="ibg-grid">
          <Blocks screen="p-policies-kpi" blocks={[
            kpi('Expiring in 7 days', String(within(7).length), 'Renew before cover lapses', I.clock, 'amber', 4),
            kpi('Expiring in 30 days', String(within(30).length), `LKR ${(within(30).reduce((s, p) => s + p.premium, 0) / 1_000_000).toFixed(2)}M premium at stake`, I.renew, 'blue', 4),
            kpi('Expiring in 60 days', String(within(60).length), 'Plan renewals early', I.shield, 'teal', 4),
          ]} />
          <Card span={12} title="Policies due for renewal" sub="Renewal quotes reuse the customer and vehicle on file" seg={['Expiring in 7 days', '30 days', '60 days']} segValue={seg} onSeg={setSeg}>
            <Table title="Policies due for renewal" cols={['Policy No', 'Customer', 'Vehicle', 'Insurer', 'Expires', ['Premium (LKR)', 'r'], 'Policy status', 'Payment', '']} rows={renewalRows(due, to)} minW="960px" foot={`Showing ${due.length} of ${due.length} policies`} empty="No policies expire in this window." />
          </Card>
          <Card span={12} title="Issued policies" sub="Every policy issued for this branch">
            <PolicyStatusFilter value={policyStatus} onChange={setPolicyStatus} />
            <Table title="Issued policies" cols={['Policy No', 'Customer', 'Vehicle', 'Insurer', 'Expires', ['Premium (LKR)', 'r'], 'Policy status', 'Payment', '']} rows={renewalRows(listed, to).map((r) => r.slice(0, 8).concat([B('Open', (r[0] as { to: string }).to)]))} minW="1040px" empty={all.length ? 'No policies with this status.' : 'No policies issued yet.'} />
          </Card>
        </main>
      )}
    </Workspace>
  );
}
