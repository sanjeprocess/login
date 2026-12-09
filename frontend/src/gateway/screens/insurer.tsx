import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ApiError } from '../../api/types';
import { useIbg } from '../api';
import { AreaField, Banner, Blocks, B, ButtonsView, Card, Cc, ChecklistView, KvView, ListView, R, S, SegField, Table, TextField, Toolbar, UploadField, kpi, type Cell, type ListItem } from '../blocks';
import { dateLong, dateTime, fileSize, initials, lkr, money, shortDateTime, todayIso, whole } from '../format';
import { I } from '../theme';
import { POLICY_CHANGES, type GatewayRequest, type Policy } from '../types';
import { LoadState, useWorkspaceSession, Workspace } from '../Workspace';
import { addOnNames, documentChecklist, partnerOf, PolicyDetail, PolicyStatusFilter, premiumOf, useGatewayData, vehicleOf } from './shared';

const enc = encodeURIComponent;

function useInsurerName() {
  return useWorkspaceSession('insurer').user.insurer ?? 'your company';
}

function queueItem(r: GatewayRequest): ListItem {
  const binding = r.status === 'Binding' && !r.binding;
  const upload = r.status === 'Awaiting policy';
  const kind = r.status === 'Referred' ? 'Referral' : binding ? 'Binding' : upload ? 'Upload policy' : r.status;
  const to = r.status === 'Referred' ? `/i/referrals/${enc(r.requestNo)}` : binding ? `/i/bindings/${enc(r.requestNo)}` : `/i/uploads/${enc(r.requestNo)}`;
  const why = r.status === 'Referred' ? ` · ${(r.referral?.reasons[0] ?? '').toLowerCase()}` : '';
  return {
    av: initials(r.customer.name),
    t: `${kind} · ${r.customer.name}`,
    s: `${r.requestNo} · ${vehicleOf(r)}${why}`,
    v: r.status === 'Referred' && r.referral ? `Due ${shortDateTime(r.referral.dueBy).split(', ')[1]}` : `LKR ${whole(premiumOf(r))}`,
    chip: r.status,
    to,
  };
}

export function InsurerHome() {
  const ins = useInsurerName();
  const { data, error, loading, reload } = useGatewayData('insurer', async (api, t) => ({ queue: await api.insurerQueue(t, 'all'), policies: await api.listPolicies(t) }));
  const [seg, setSeg] = useState(0);
  const q = data?.queue ?? [];
  const refs = q.filter((r) => r.status === 'Referred');
  const binds = q.filter((r) => r.status === 'Binding' && !r.binding);
  const ups = q.filter((r) => r.status === 'Awaiting policy');
  const soon = refs.filter((r) => r.referral && new Date(r.referral.dueBy).getTime() - Date.now() < 4 * 3600_000).length;
  const shown = [q, refs, binds, ups][seg];
  const weekAgo = Date.now() - 7 * 86_400_000;
  const recent = (data?.policies ?? []).filter((p) => new Date(p.issuedAt).getTime() >= weekAgo).slice(0, 3);
  const first = useWorkspaceSession('insurer').user.name.split(' ')[0];
  return (
    <Workspace role="insurer" active="home" h={{ pre: 'Welcome, ', accent: first, sub: `${ins} · requests and policies placed with you` }}>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data && (
        <main className="ibg-grid">
          <Blocks screen="i-home-kpi" blocks={[
            kpi('Referrals to review', String(refs.length), soon ? `${soon} due within 4 hours` : 'None due within 4 hours', I.inbox, 'amber', 4),
            kpi('Bindings to approve', String(binds.length), 'Customer consent received', I.check, 'teal', 4),
            kpi('Policies to upload', String(ups.length), 'Bound, cover-note documents received', I.upload, 'blue', 4),
          ]} />
          <Card span={8} title="Needs your attention" sub="Oldest first" seg={['All', 'Referrals', 'Bindings', 'Uploads']} segValue={seg} onSeg={setSeg}>
            <ListView items={shown.map(queueItem)} empty="Nothing waiting for you." />
          </Card>
          <Card span={4} title="Recently issued" sub="By your team this week" link="All policies" linkTo="/i/policies">
            <ListView items={recent.map((p) => ({ av: initials(p.customerName), t: p.policyNo, s: `${p.customerName} · ${p.vehicle}`, v: `LKR ${whole(p.premium)}` }))} empty="No policies issued this week." />
          </Card>
        </main>
      )}
    </Workspace>
  );
}

/** Referral, binding and upload queues: one table each. */
function QueueTable({ type }: { type: 'referrals' | 'bindings' | 'uploads' }) {
  const { data, error, loading, reload } = useGatewayData('insurer', (api, t) => api.insurerQueue(t, type), [type]);
  const plans = ['All plans', 'Comprehensive', 'Third Party', 'Third Party Fire & Theft'];
  const [plan, setPlan] = useState(0);
  const [order, setOrder] = useState(0);
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const rows = (data ?? [])
    .filter((r) => plan === 0 || r.quote.planName === plans[plan])
    .filter((r) => !needle || [r.requestNo, r.customer.name, r.customer.nic].some((v) => v.toLowerCase().includes(needle)))
    .sort((a, b) => (order === 0 ? 1 : -1) * a.updatedAt.localeCompare(b.updatedAt));
  const base = type === 'referrals' ? '/i/referrals' : type === 'bindings' ? '/i/bindings' : '/i/uploads';
  const cols = type === 'referrals'
    ? ['Request No', 'Customer', 'Vehicle', 'Why referred', ['Premium (LKR)', 'r'] as [string, 'r'], 'Respond by', 'Status', '']
    : ['Request No', 'Customer', 'Vehicle', 'Plan', ['Premium (LKR)', 'r'] as [string, 'r'], type === 'bindings' ? 'Consent received' : 'Bound', 'Status', ''];
  const toRow = (r: GatewayRequest): Cell[] => [
    R(r.requestNo, `${base}/${enc(r.requestNo)}`),
    S(r.customer.name, `${r.policyType === 'Individual' ? 'NIC' : 'Reg'} ${r.customer.nic}`),
    vehicleOf(r),
    type === 'referrals' ? r.referral?.reasons.join('; ') ?? '' : r.quote.planName,
    money(premiumOf(r)),
    type === 'referrals' ? shortDateTime(r.referral?.dueBy) : type === 'bindings' ? shortDateTime(r.consent.verifiedAt) : shortDateTime(r.binding?.at),
    Cc(r.status),
    B(type === 'uploads' ? 'Upload' : 'Review', `${base}/${enc(r.requestNo)}`),
  ];
  return (
    <main className="ibg-grid">
      <Card span={12} bare aria="Filters">
        <Toolbar search="Search request, customer or NIC" query={q} onQuery={setQ} chips={plans.map((l) => ({ l }))} chipOn={(i) => i === plan} onChip={setPlan} seg={['Oldest first', 'Newest first']} segValue={order} onSeg={setOrder} />
      </Card>
      <Card span={12} hasHead={false} aria={type}>
        <LoadState loading={loading && !data} error={error} onRetry={reload} />
        {data && <Table title={type} cols={cols} rows={rows.map(toRow)} minW="940px" foot={`Showing ${rows.length} of ${data.length} waiting`} empty="Nothing waiting." />}
      </Card>
    </main>
  );
}

export function InsurerBindings() {
  const ins = useInsurerName();
  return <Workspace role="insurer" active="bind" h={{ pre: 'Binding queue', sub: `Customer consent received. Approve to bind cover with ${ins}.` }}><QueueTable type="bindings" /></Workspace>;
}

export function InsurerReferrals() {
  return <Workspace role="insurer" active="ref" h={{ pre: 'Referrals', sub: 'Quotes your underwriters decide before binding' }}><QueueTable type="referrals" /></Workspace>;
}

export function InsurerUploads() {
  return <Workspace role="insurer" active="up" h={{ pre: 'Policy upload', sub: 'Bound cover waiting for the policy, card and QR' }}><QueueTable type="uploads" /></Workspace>;
}

function useRequest(no: string) {
  return useGatewayData('insurer', (api, t) => api.getRequest(t, no), [no]);
}

function Done({ title, text, to, label }: { title: string; text: string; to: string; label: string }) {
  const navigate = useNavigate();
  return (
    <main className="ibg-grid">
      <Card span={12} bare aria={title}><Banner tone="ok" title={title} text={text} /></Card>
      <Card span={12} bare aria="Next"><ButtonsView items={[[label, () => navigate(to), 'primary']]} /></Card>
    </main>
  );
}

/** i-referral: the underwriter's decision (WF-03 "Underwriter Review"). */
export function InsurerReferral() {
  const { no = '' } = useParams();
  const session = useWorkspaceSession('insurer');
  const ibg = useIbg();
  const { data: r, error, loading, reload } = useRequest(no);
  const [dec, setDec] = useState(1);
  const [load, setLoad] = useState('15');
  const [reason, setReason] = useState('');
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const DEC = ['Approved', 'Approved with loading', 'Declined'] as const;
  const pct = Number(load);
  const revised = r && dec === 1 && pct > 0 ? r.quote.final * (1 + pct / 100) : null;

  async function submit() {
    const e: Record<string, string> = {};
    if (dec === 1 && !(pct > 0 && pct <= 200)) e.load = 'Enter a loading between 1 and 200%.';
    if (reason.trim().length < 3) e.reason = 'Give a reason the partner can read.';
    setErrs(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      const res = await ibg.referralDecision(session.token, no, { decision: DEC[dec], loadingPct: dec === 1 ? pct : undefined, reason: reason.trim() });
      setDone(res.status === 'Declined' ? 'The partner sees the decline and your reason.' : res.status === 'Binding' ? 'Consent was already verified, so the request is now in your binding queue.' : 'The partner now asks the customer to consent to the new terms.');
    } catch (err) {
      const ae = err as ApiError;
      setErrs(ae.fields ?? { form: ae.message });
    } finally {
      setBusy(false);
    }
  }

  const h = r
    ? { pre: `Referral ${r.requestNo}`, sub: `Referred ${dateTime(r.referral?.referredAt)} · respond by ${dateTime(r.referral?.dueBy)} · ${partnerOf(r)}` }
    : { pre: `Referral ${no}`, sub: '' };
  return (
    <Workspace role="insurer" active="ref" h={h}>
      <LoadState loading={loading && !r} error={error} onRetry={reload} />
      {done && <Done title="Decision sent" text={done} to="/i/referrals" label="Back to referrals" />}
      {r && !done && (r.status !== 'Referred' || r.referral?.decision) && (
        <Banner tone="info" title="Nothing to decide" text={`This referral is closed (${r.referral?.decision ?? r.status}).`} />
      )}
      {r && !done && r.status === 'Referred' && !r.referral?.decision && (
        <main className="ibg-grid">
          <Card span={12} bare aria="Why this was referred">
            <Banner tone="warn" title="Why this was referred" text={r.referral?.source === 'customer' ? `The customer did not agree to the quotation: "${r.referral.disagreement ?? ''}"` : `Pre-qualification or rating rules: ${r.referral?.reasons.join('; ')}.`} />
          </Card>
          <Card span={7} title="Case summary">
            <KvView min="160px" items={[
              ['Customer', r.customer.name], [r.policyType === 'Individual' ? 'NIC' : 'Business reg No', r.customer.nic], ['Vehicle', vehicleOf(r)], ['Value', lkr(r.vehicle.value)],
              ['Usage', r.vehicle.usage], ['Main driver age', String(r.driverAge)], ['Claims in last 3 years', r.claimsLast3Years ? String(r.claimsLast3Years) : 'None'], ['Policy type', r.policyType],
            ]} />
          </Card>
          <Card span={5} title="Your quote">
            <KvView min="160px" items={[['Plan', r.quote.planName], ['Annual premium incl. taxes', lkr(r.quote.final), 'big'], ['Sum insured', r.quote.sumInsured === null ? 'Third-party liability' : lkr(r.quote.sumInsured)], ['Excess', r.quote.excess ? lkr(r.quote.excess) : 'None'], ['Valid', 'Today only']]} />
          </Card>
          <Card span={12} title="Your decision" sub="The partner sees your decision and reason">
            <div className="ibg-form">
              <SegField id="dec" label="Decision" options={[...DEC].map((d) => d.replace('Approved', 'Approve').replace('Declined', 'Decline'))} value={dec} onChange={setDec} />
              {dec === 1 && <TextField id="load" label="Premium loading" pre="%" inputMode="decimal" value={load} onChange={(v) => setLoad(v.replace(/[^\d.]/g, ''))} hint={revised ? `New annual premium ${lkr(Math.round(revised * 100) / 100)}` : undefined} error={errs.load} />}
              <AreaField id="reason" label="Reason" full value={reason} onChange={setReason} error={errs.reason} ph="e.g. Young driver. Approved with 15% loading." />
            </div>
            {errs.form && <span role="alert" className="ibg-err">{errs.form}</span>}
          </Card>
          <Card span={12} bare aria="Actions"><ButtonsView items={[[busy ? 'Sending…' : 'Submit decision', submit, 'primary', busy]]} /></Card>
        </main>
      )}
    </Workspace>
  );
}

/** i-binding-approve: WF-01 "Binding Approval" (APPROVED / REJECTED). */
export function InsurerBindingApprove() {
  const { no = '' } = useParams();
  const session = useWorkspaceSession('insurer');
  const ibg = useIbg();
  const { data: r, error, loading, reload } = useRequest(no);
  const [start, setStart] = useState(todayIso());
  const [note, setNote] = useState('');
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<'approve' | 'reject' | null>(null);
  const [coverNoteNo, setCoverNoteNo] = useState<string | null>(null);

  async function decide(decision: 'approve' | 'reject') {
    const e: Record<string, string> = {};
    if (decision === 'approve' && !start) e.start = 'Enter the cover start date.';
    if (decision === 'reject' && !note.trim()) e.note = 'Write the query for the partner.';
    setErrs(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      const res = await ibg.binding(session.token, no, { decision, coverStart: start, note: note.trim() || undefined });
      setCoverNoteNo(res.coverNote?.no ?? null);
      setDone(decision);
    } catch (err) {
      setErrs({ form: (err as ApiError).message });
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Workspace role="insurer" active="bind" h={{ pre: `Approve binding · ${no}`, sub: r ? `${r.customer.name} · ${vehicleOf(r)} · ${partnerOf(r)}` : '' }}>
        {done === 'approve'
          ? <Done title="Cover bound" text={`Cover from ${dateLong(start)}. Cover note ${coverNoteNo ?? ''} issued. ASIB collects the vehicle photos, valuation report and signed proposal; the request then appears in Policy upload.`} to={`/i/requests/${enc(no)}`} label="View request" />
          : <Done title="Returned to the partner" text="Binding was declined and the partner sees your query." to="/i/bindings" label="Back to binding queue" />}
      </Workspace>
    );
  }

  const age = r ? Number(todayIso().slice(0, 4)) - r.vehicle.year : 0;
  return (
    <Workspace role="insurer" active="bind" h={r ? { pre: `Approve binding · ${r.requestNo}`, sub: `${r.customer.name} · ${vehicleOf(r)} · ${partnerOf(r)}` } : { pre: `Approve binding · ${no}`, sub: '' }}>
      <LoadState loading={loading && !r} error={error} onRetry={reload} />
      {r && (r.status !== 'Binding' || r.binding) && <Banner tone="info" title="Nothing to approve" text={`This request is ${r.binding ? `already ${r.binding.decision.toLowerCase()}` : r.status.toLowerCase()}.`} />}
      {r && r.status === 'Binding' && !r.binding && (
        <main className="ibg-grid">
          <Card span={5} title="Your quote">
            <KvView min="160px" items={[['Plan', r.quote.planName], ['Annual premium incl. taxes', lkr(premiumOf(r)), 'big'], ['Sum insured', r.quote.sumInsured === null ? 'Third-party liability' : lkr(r.quote.sumInsured)], ['Excess', r.quote.excess ? lkr(r.quote.excess) : 'None'], ['Add-ons', addOnNames(r)], ['Cover from', dateLong(start)]]} />
          </Card>
          <Card span={7} title="Binding checks" sub="All required before you approve">
            <ChecklistView items={[
              ['Customer consent verified by OTP', `${dateTime(r.consent.verifiedAt)} · ${r.consent.maskedMobile}`, r.consent.result === 'Verified'],
              ['Customer agreed to terms', r.agreement === 'Yes' ? 'Answered Yes on the agreement step' : `Underwriter: ${r.referral?.decision ?? '—'}`, r.agreement === 'Yes' || !!r.referral?.decision],
              ['Proposal details complete', `NIC, chassis ${r.vehicle.chassisNo} and engine ${r.vehicle.engineNo}`, !!(r.customer.nic && r.vehicle.chassisNo && r.vehicle.engineNo)],
              ['Underwriting referral', r.referral ? `${r.referral.decision ?? 'Pending'} · ${r.referral.reasons.join('; ')}` : 'Not referred', !r.referral || (!!r.referral.decision && r.referral.decision !== 'Declined')],
              ['Pre-cover inspection', age < 10 ? 'Not required for vehicles under 10 years' : `Vehicle is ${age} years old: inspect before cover starts`, age < 10, age < 10 ? undefined : 'Pending'],
            ]} />
          </Card>
          <Card span={12} title="Binding details">
            <div className="ibg-form">
              <TextField id="bstart" label="Cover start date" type="date" value={start} onChange={setStart} error={errs.start} />
              <TextField id="bnote" label="Note to partner (optional)" ph="e.g. Policy documents within 24 hours" value={note} onChange={setNote} error={errs.note} />
            </div>
            {errs.form && <span role="alert" className="ibg-err">{errs.form}</span>}
          </Card>
          <Card span={12} bare aria="Actions">
            <ButtonsView items={[[busy ? 'Saving…' : 'Approve binding', () => decide('approve'), 'primary', busy], ['Return with a query', () => decide('reject'), undefined, busy]]} />
          </Card>
        </main>
      )}
    </Workspace>
  );
}

/** i-upload: WF-01 "Awaiting Policy Upload" (policy no, dates, PDF, card, QR). */
export function InsurerUpload() {
  const { no = '' } = useParams();
  const session = useWorkspaceSession('insurer');
  const ibg = useIbg();
  const { data: r, error, loading, reload } = useRequest(no);
  const [policyNo, setPolicyNo] = useState('');
  const [start, setStart] = useState<string | null>(null);
  const [end, setEnd] = useState<string | null>(null);
  const [files, setFiles] = useState<{ policyPdf?: File; card?: File; qr?: File }>({});
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<string | null>(null);

  const startV = start ?? r?.binding?.coverStart ?? todayIso();
  const defaultEnd = (() => {
    const d = new Date(`${startV}T00:00:00Z`);
    d.setUTCFullYear(d.getUTCFullYear() + 1);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  })();
  const endV = end ?? defaultEnd;

  async function submit() {
    const e: Record<string, string> = {};
    if (!policyNo.trim()) e.policyNo = 'Enter the policy number.';
    if (!endV || endV <= startV) e.endDate = 'Must be after the start date';
    if (!files.policyPdf) e.policyPdf = 'Attach the policy PDF.';
    setErrs(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      const res = await ibg.uploadPolicy(session.token, no, { policyNo: policyNo.trim(), startDate: startV, endDate: endV, ...files });
      setIssued(res.policyNo);
    } catch (err) {
      const ae = err as ApiError;
      setErrs(ae.fields ?? { form: ae.message });
    } finally {
      setBusy(false);
    }
  }

  const setFile = (k: 'policyPdf' | 'card' | 'qr') => (f: File | null) => setFiles({ ...files, [k]: f ?? undefined });
  const fileInfo = (f?: File) => (f ? { name: f.name, size: fileSize(f.size) } : null);

  return (
    <Workspace role="insurer" active="up" h={r ? { pre: `Upload policy · ${r.requestNo}`, sub: `${r.customer.name} · ${vehicleOf(r)} · bound ${dateLong(r.binding?.at)}` } : { pre: `Upload policy · ${no}`, sub: '' }}>
      <LoadState loading={loading && !r} error={error} onRetry={reload} />
      {issued && <Done title="Policy issued" text={`Policy ${issued} is now with the partner and the customer.`} to="/i/policies" label="My policies" />}
      {r && !issued && r.status === 'Documents pending' && (
        <Blocks screen="i-upload-docs" blocks={[
          { kind: 'banner', tone: 'info', title: 'Waiting for documents', text: 'ASIB is collecting the cover-note documents from the customer. You can upload the policy once all three are received.', span: 12 },
          ...(documentChecklist(r, 12) ? [documentChecklist(r, 12)!] : []),
        ]} />
      )}
      {r && !issued && r.status !== 'Awaiting policy' && r.status !== 'Documents pending' && <Banner tone="info" title="Nothing to upload" text={r.policyNo ? `Policy ${r.policyNo} is already issued.` : 'Approve binding before uploading the policy.'} />}
      {r && !issued && r.status === 'Awaiting policy' && (
        <main className="ibg-grid">
          <Card span={8} title="Policy" sub="Required to issue the policy to the partner and customer">
            <div className="ibg-form">
              <TextField id="pno" label="Policy number" full value={policyNo} onChange={setPolicyNo} error={errs.policyNo} />
              <TextField id="pstart" label="Start date" type="date" value={startV} onChange={setStart} error={errs.startDate} />
              <TextField id="pend" label="End date" type="date" value={endV} onChange={setEnd} hint="Must be after the start date" error={errs.endDate} />
              <UploadField id="ppdf" label="Policy PDF" accept="application/pdf" s="PDF, max 10 MB" file={fileInfo(files.policyPdf)} onFile={setFile('policyPdf')} error={errs.policyPdf} />
              <UploadField id="pcard" label="Insurance card" accept="application/pdf,image/jpeg,image/png" s="PDF, JPG or PNG, max 10 MB" file={fileInfo(files.card)} onFile={setFile('card')} error={errs.card} />
              <UploadField id="pqr" label="QR code" accept="image/png,image/svg+xml" s="PNG or SVG, max 2 MB" file={fileInfo(files.qr)} onFile={setFile('qr')} error={errs.qr} />
            </div>
            {errs.form && <span role="alert" className="ibg-err">{errs.form}</span>}
          </Card>
          <Card span={4} title="Bound cover">
            <KvView min="140px" items={[['Plan', r.quote.planName], ['Annual premium', lkr(premiumOf(r))], ['Sum insured', r.quote.sumInsured === null ? 'Third-party liability' : lkr(r.quote.sumInsured)], ['Interested party', partnerOf(r)], ['Status', Cc(r.status)]]} />
          </Card>
          <Card span={12} bare aria="Actions"><ButtonsView items={[[busy ? 'Submitting…' : 'Submit policy', submit, 'primary', busy]]} /></Card>
        </main>
      )}
    </Workspace>
  );
}

/**
 * i-policy-update: renewal, endorsement or cancellation of an issued policy (portal; no workflow).
 * Renewal needs the new dates; an endorsement may change the premium or dates; a cancellation takes a note.
 */
export function PolicyUpdateForm({ p, onClose }: { p: Policy; onClose: (changed: boolean) => void }) {
  const session = useWorkspaceSession('insurer');
  const ibg = useIbg();
  const [change, setChange] = useState(0);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [premium, setPremium] = useState('');
  const [note, setNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Policy | null>(null);
  const kind = POLICY_CHANGES[change];

  // Renewal suggests the next year: from the day after the current end date.
  function pick(i: number) {
    setChange(i);
    setErrs({});
    if (POLICY_CHANGES[i] === 'Renewal' && !start && !end) {
      const s = new Date(`${p.endDate}T00:00:00Z`);
      s.setUTCDate(s.getUTCDate() + 1);
      const e = new Date(s);
      e.setUTCFullYear(e.getUTCFullYear() + 1);
      e.setUTCDate(e.getUTCDate() - 1);
      setStart(s.toISOString().slice(0, 10));
      setEnd(e.toISOString().slice(0, 10));
    }
  }

  async function submit() {
    const e: Record<string, string> = {};
    if (!note.trim()) e.note = 'Describe the change.';
    if (kind === 'Renewal' && !start) e.startDate = 'Enter the renewed start date.';
    if (kind === 'Renewal' && !end) e.endDate = 'Enter the renewed end date.';
    const amount = premium.trim() ? Number(premium.replace(/,/g, '')) : undefined;
    if (amount !== undefined && !(amount > 0)) e.premium = 'Enter a premium above zero.';
    setErrs(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      const cancel = kind === 'Cancellation';
      const res = await ibg.updatePolicy(session.token, p.policyNo, {
        change: kind,
        startDate: cancel ? undefined : start || undefined,
        endDate: cancel ? undefined : end || undefined,
        premium: cancel ? undefined : amount,
        note: note.trim(),
        document: file ?? undefined,
      });
      setDone(res);
    } catch (err) {
      const ae = err as ApiError;
      setErrs(ae.fields ?? { form: ae.message });
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Banner tone="ok" title={`Policy ${done.policyStatus.toLowerCase()}`} text={`${kind} saved for ${done.policyNo}. The partner and ASIB see it in the policy's changes.`} />
        <ButtonsView items={[['Done', () => onClose(true), 'primary']]} />
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="ibg-form">
        <SegField id="pchange" label="Change" full options={[...POLICY_CHANGES]} value={change} onChange={pick} error={errs.change} />
        {kind !== 'Cancellation' && (
          <>
            <TextField id="ustart" label={kind === 'Renewal' ? 'New start date' : 'Start date (if it changes)'} type="date" value={start} onChange={setStart} error={errs.startDate} hint={`Now ${dateLong(p.startDate)}`} />
            <TextField id="uend" label={kind === 'Renewal' ? 'New end date' : 'End date (if it changes)'} type="date" value={end} onChange={setEnd} error={errs.endDate} hint={`Now ${dateLong(p.endDate)}`} />
            <TextField id="upremium" label="Annual premium (if it changes)" pre="LKR" inputMode="decimal" value={premium} onChange={(v) => setPremium(v.replace(/[^\d.,]/g, ''))} error={errs.premium} hint={`Now ${lkr(p.premium)}`} />
          </>
        )}
        {kind === 'Cancellation' && <p className="ibg-hint full" style={{ margin: 0, fontSize: 14 }}>The policy will show as Cancelled for the partner and ASIB. It cannot be changed after that.</p>}
        <AreaField id="unote" label="Note" full value={note} onChange={setNote} error={errs.note} ph={kind === 'Cancellation' ? 'e.g. Vehicle sold; cancelled from 15 January' : kind === 'Renewal' ? 'e.g. Renewed for 2028 at the same terms' : 'e.g. Second named driver added'} />
        <UploadField id="udoc" label="Document (optional)" accept="application/pdf" s="PDF, max 10 MB" file={file ? { name: file.name, size: fileSize(file.size) } : null} onFile={setFile} error={errs.document} />
      </div>
      {errs.form && <span role="alert" className="ibg-err">{errs.form}</span>}
      <ButtonsView items={[[busy ? 'Saving…' : `Save ${kind.toLowerCase()}`, submit, 'primary', busy], ['Cancel', () => onClose(false), undefined, busy]]} />
    </div>
  );
}

/** d-policy for the insurer, with "Update policy". */
export function InsurerPolicyDetail() {
  return <PolicyDetail role="insurer" update={(p, close) => <PolicyUpdateForm p={p} onClose={close} />} />;
}

export function InsurerPolicies() {
  const ins = useInsurerName();
  const { data, error, loading, reload } = useGatewayData('insurer', (api, t) => api.listPolicies(t));
  const statuses = ['All', 'Payment pending', 'Paid', 'Overdue'];
  const [chip, setChip] = useState(0);
  const [policyStatus, setPolicyStatus] = useState('');
  const [range, setRange] = useState(2);
  const [q, setQ] = useState('');
  const windows = [31, 92, 366];
  const needle = q.trim().toLowerCase();
  const rows = (data ?? [])
    .filter((p) => chip === 0 || p.paymentStatus === statuses[chip])
    .filter((p) => !policyStatus || p.policyStatus === policyStatus)
    .filter((p) => Date.now() - new Date(p.issuedAt).getTime() <= windows[range] * 86_400_000)
    .filter((p) => !needle || [p.policyNo, p.customerName, p.registrationNo].some((v) => v.toLowerCase().includes(needle)));
  return (
    <Workspace role="insurer" active="pol" h={{ pre: 'My policies', sub: `Policies issued by ${ins} through the gateway` }}>
      <main className="ibg-grid">
        <Card span={12} bare aria="Filters">
          <Toolbar search="Search policy no, customer or registration" query={q} onQuery={setQ} chips={statuses.map((l) => ({ l }))} chipOn={(i) => i === chip} onChip={setChip} seg={['This month', 'Quarter', 'Year']} segValue={range} onSeg={setRange} />
          <PolicyStatusFilter value={policyStatus} onChange={setPolicyStatus} />
        </Card>
        <Card span={12} hasHead={false} aria="Policies">
          <LoadState loading={loading && !data} error={error} onRetry={reload} />
          {data && (
            <Table
              title="Policies"
              cols={['Policy No', 'Customer', 'Vehicle', 'Partner', 'Period', ['Premium (LKR)', 'r'], 'Policy status', 'Payment']}
              rows={rows.map((p) => [R(p.policyNo, `/i/policies/${enc(p.policyNo)}`), p.customerName, `${p.vehicle} · ${p.registrationNo || '—'}`, partnerOf(p), `${dateLong(p.startDate)} – ${dateLong(p.endDate)}`, money(p.premium), Cc(p.policyStatus), Cc(p.paymentStatus)])}
              minW="980px"
              foot={`Showing ${rows.length} of ${data.length} policies`}
              empty="No policies in this period."
            />
          )}
        </Card>
      </main>
    </Workspace>
  );
}

