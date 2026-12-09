import { useState } from 'react';
import { ApiError } from '../../api/types';
import { useIbg } from '../api';
import { Banner, Blocks, B, ButtonsView, Card, Cc, Chip, chart, custom, KvView, ListView, MONTHS, R, S, SegField, SelectField, Table, TextField, ToggleField, Toolbar, UploadField, kpi, type Cell } from '../blocks';
import { dateLong, dateTime, fileSize, initials, money, openFor, timeOf, updated } from '../format';
import { I } from '../theme';
import { CLOSED_STATUSES, DOCUMENT_ROWS, type DocumentKey, type GatewayRequest, type InsurerSettings, type PricingVersion } from '../types';
import { LoadState, useWorkspaceSession, Workspace } from '../Workspace';
import { partnerOf, RequestDetail, useGatewayData } from './shared';

const enc = encodeURIComponent;
const DAY = 86_400_000;

function owner(r: GatewayRequest) {
  if (r.status === 'Documents pending') return 'ASIB';
  if (r.status === 'Referred' || r.status === 'Binding' || r.status === 'Awaiting policy') return r.quote.insurerName;
  if (r.status === 'Policy issued' || r.status === 'Declined' || r.status === 'Expired') return r.quote.insurerName;
  return 'Unassigned';
}

function sla(r: GatewayRequest) {
  return CLOSED_STATUSES.includes(r.status) ? 'Closed' : openFor(r.createdAt);
}

/** Monthly totals for this year, for the overview chart. */
function monthly(dates: string[]) {
  const year = new Date().getFullYear();
  const out = Array(12).fill(0) as number[];
  dates.forEach((d) => {
    const t = new Date(d);
    if (t.getFullYear() === year) out[t.getMonth()] += 1;
  });
  return out;
}

export function AsibOverview() {
  const first = useWorkspaceSession('asib').user.name.split(' ')[0];
  const { data, error, loading, reload } = useGatewayData('asib', async (api, t) => ({ o: await api.asibOverview(t), all: await api.asibQueue(t), policies: await api.listPolicies(t) }));
  const [seg, setSeg] = useState(0);
  const o = data?.o;
  const quotes = monthly((data?.all ?? []).map((r) => r.createdAt));
  const issued = monthly((data?.policies ?? []).map((p) => p.issuedAt));
  const max = Math.max(4, ...quotes, ...issued);
  const top = Math.ceil(max / 4) * 4;
  const month = new Date().getMonth();
  const attention = (data?.all ?? []).filter((r) => !CLOSED_STATUSES.includes(r.status));
  const shown = seg === 2 ? attention.filter((r) => Date.now() - new Date(r.createdAt).getTime() > DAY) : attention;
  return (
    <Workspace role="asib" active="home" h={{ pre: 'Welcome, ', accent: first, sub: 'Here is the gateway today across every partner and insurer' }}>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {o && (
        <main className="ibg-grid">
          <Blocks screen="a-overview-kpi" blocks={[
            kpi('Open submissions', String(o.openSubmissions), `${o.olderThan24h} older than 24 hours`, I.inbox, 'blue'),
            kpi('Quotes today', String(o.quotesToday), 'Submitted requests created today', I.file, 'teal'),
            kpi('Referred', String(o.pipeline.referred.count), o.pipeline.referred.note, I.brief, 'amber'),
            kpi('Policies issued', String(o.policiesIssued), 'Through the gateway', I.shield, 'green'),
            kpi('Branches', String(o.branches.count), o.branches.note, I.building, 'blue'),
            kpi('Average turnaround', o.averageTurnaround.label, o.averageTurnaround.note, I.clock, 'teal'),
          ]} />
          <Card span={7} title="My work queue" sub="Open requests, oldest first" seg={['Assigned to me', 'Team', 'Overdue']} segValue={seg} onSeg={setSeg} link="Work queue" linkTo="/a/queue">
            <ListView
              items={[...shown].reverse().slice(0, 5).map((r) => ({ av: initials(r.customer.name), t: `${r.status} · ${r.requestNo}`, s: `${r.customer.name} · ${partnerOf(r)}`, v: sla(r), chip: r.status, to: `/a/requests/${enc(r.requestNo)}` }))}
              empty="Nothing open."
            />
          </Card>
          <Card span={5} title="Pipeline" sub="Open requests by status" link="Open" linkTo="/a/queue">
            <div className="ibg-minis">
              {([['Quoting', o.pipeline.quoting], ['Referred', o.pipeline.referred], ['Awaiting consent', o.pipeline.awaitingConsent], ['Binding', o.pipeline.binding], ['Documents pending', o.pipeline.documentsPending], ['Awaiting policy', o.pipeline.awaitingPolicy]] as const).map(([l, p]) => (
                <a key={l} className="ibg-mini" href={`/a/queue?status=${enc(l)}`} onClick={(e) => e.preventDefault()}>
                  <b>{p.count}</b>
                  <Chip s={l} />
                  <span>{p.note}</span>
                </a>
              ))}
            </div>
          </Card>
          <Blocks screen="a-overview-chart" blocks={[chart('Quotes and policies issued', `All partners and insurers, ${new Date().getFullYear()}`, {
            series: [quotes, issued], names: ['Quotes', 'Policies issued'], max: top, yl: [top, (top * 3) / 4, top / 2, top / 4, 0].map(String), xl: MONTHS,
            tip: month, tipLabel: `${MONTHS[month]} ${new Date().getFullYear()}`, tipValue: `${quotes[month]} quotes · ${issued[month]} issued`, span: 12,
          })]} />
        </main>
      )}
    </Workspace>
  );
}

const QUEUE_STATUSES = ['Status: All', 'Quoting', 'Awaiting consent', 'Referred', 'Binding', 'Documents pending', 'Awaiting policy', 'Policy issued', 'Declined', 'Expired'];

export function AsibQueue() {
  const { data, error, loading, reload } = useGatewayData('asib', (api, t) => api.asibQueue(t));
  const [status, setStatus] = useState(0);
  const [range, setRange] = useState(1);
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const windows = [1, 7, 30];
  const rows = (data ?? [])
    .filter((r) => status === 0 || r.status === QUEUE_STATUSES[status])
    .filter((r) => Date.now() - new Date(r.updatedAt).getTime() <= windows[range] * DAY)
    .filter((r) => !needle || [r.requestNo, r.customer.name, r.customer.nic, r.policyNo ?? ''].some((v) => v.toLowerCase().includes(needle)));
  const toRow = (r: GatewayRequest): Cell[] => [
    R(r.requestNo, `/a/requests/${enc(r.requestNo)}`), r.customer.name, partnerOf(r), r.product, r.quote.insurerName, Cc(r.pathway ?? 'Macro'), Cc(r.status), S(sla(r), '', sla(r) !== 'Closed' && Date.now() - new Date(r.createdAt).getTime() > DAY), owner(r),
  ];
  return (
    <Workspace role="asib" active="queue" h={{ pre: 'Work queue', sub: 'Every request in the gateway' }}>
      <main className="ibg-grid">
        <Card span={12} bare aria="Filters">
          <Toolbar search="Search request, customer, NIC or policy" query={q} onQuery={setQ} chips={QUEUE_STATUSES.map((l) => ({ l }))} chipOn={(i) => i === status} onChip={setStatus} seg={['Today', '7 days', '30 days']} segValue={range} onSeg={setRange} />
        </Card>
        <Card span={12} hasHead={false} aria="Requests">
          <LoadState loading={loading && !data} error={error} onRetry={reload} />
          {data && <Table title="Requests" cols={['Request No', 'Customer', 'Partner', 'Product', 'Insurer', 'Pathway', 'Status', 'SLA', 'Owner']} rows={rows.map(toRow)} minW="1080px" foot={`Showing ${rows.length ? `1–${rows.length}` : '0'} of ${data.length} requests`} empty="No requests match these filters." />}
        </Card>
      </main>
    </Workspace>
  );
}

/**
 * ASIB request detail: the shared request screen plus the Documents card, where the desk records the
 * vehicle photos, valuation report and signed proposal collected from the customer.
 */
export function AsibRequestDetail() {
  return <RequestDetail role="asib" extra={(r, reload) => (r.documentsStatus ? [custom(<DocumentsCard r={r} onChanged={reload} />, { title: 'Documents', sub: 'Collected from the customer by WhatsApp or email', span: 7 })] : [])} />;
}

export function DocumentsCard({ r, onChanged }: { r: GatewayRequest; onChanged: () => void }) {
  const session = useWorkspaceSession('asib');
  const ibg = useIbg();
  const [docs, setDocs] = useState(r.documentsStatus!);
  const [status, setStatus] = useState(r.status);
  const [busy, setBusy] = useState<DocumentKey | null>(null);
  const [msg, setMsg] = useState('');
  const editable = status === 'Documents pending';

  async function mark(key: DocumentKey, received: boolean) {
    setBusy(key);
    setMsg('');
    try {
      const res = await ibg.updateDocuments(session.token, r.requestNo, { [key]: received });
      setDocs(res.documentsStatus);
      setStatus(res.status);
      if (res.status !== 'Documents pending') onChanged();
    } catch (e) {
      setMsg((e as ApiError).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {status === 'Awaiting policy' && <Banner tone="ok" title="All documents received" text={`${r.quote.insurerName} can now upload the policy.`} />}
      <ul className="ibg-docs" aria-label="Document checklist">
        {DOCUMENT_ROWS.map(([key, label]) => {
          const received = docs[key] === 'Received';
          return (
            <li key={key}>
              <b>{label}</b>
              <Chip s={docs[key]} />
              {editable && (
                <button type="button" className={`ibg-btn${received ? '' : ' primary'}`} disabled={busy !== null} aria-label={`${received ? 'Undo' : 'Mark received'}: ${label}`} onClick={() => void mark(key, !received)}>
                  {busy === key ? 'Saving…' : received ? 'Undo' : 'Mark received'}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <span className="ibg-docs-meta">{docs.updatedBy ? `Last updated by ${docs.updatedBy}${docs.updatedAt ? ` · ${dateTime(docs.updatedAt)}` : ''}` : 'Not updated yet'}</span>
      <span className="ibg-docs-meta">Collected from the customer by WhatsApp or email.</span>
      {msg && <span role="alert" className="ibg-err">{msg}</span>}
    </div>
  );
}

export function AsibPartners() {
  const session = useWorkspaceSession('asib');
  const ibg = useIbg();
  const { data, error, loading, reload, setData } = useGatewayData('asib', (api, t) => api.listInsurers(t));
  const [code, setCode] = useState<string | null>(null);
  const [draft, setDraft] = useState<Partial<InsurerSettings>>({});
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const current = data?.find((i) => i.code === (code ?? data[0]?.code));
  const v = { ...current, ...draft } as InsurerSettings;

  async function save() {
    if (!current) return;
    setBusy(true);
    setMsg(null);
    try {
      const updatedIns = await ibg.updateInsurer(session.token, current.code, { pricingMethod: v.pricingMethod, bindingMethod: v.bindingMethod, quoteApiUrl: v.quoteApiUrl, acceptReferrals: v.acceptReferrals, referralHours: Number(v.referralHours) });
      setData(data!.map((i) => (i.code === updatedIns.code ? updatedIns : i)));
      setDraft({});
      setMsg({ tone: 'ok', text: `${updatedIns.name}: pricing ${updatedIns.pricingMethod}, binding ${updatedIns.bindingMethod}.` });
    } catch (e) {
      setMsg({ tone: 'error', text: (e as ApiError).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Workspace role="asib" active="org" h={{ pre: 'Partners & insurers', sub: 'Organisations connected to the gateway', btn: { l: 'Add insurer', icon: I.plus, disabled: true } }}>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data && current && (
        <main className="ibg-grid">
          <Card span={7} title="Insurers" sub="How each insurer prices and binds" seg={['Insurers', 'Partners']}>
            <Table
              title="Insurers"
              cols={['Insurer', 'Products', 'Pricing method', 'Binding method', 'Live version', 'Status', '']}
              rows={data.map((i) => [S(i.name, '', true), i.products, Cc(i.pricingMethod), Cc(i.bindingMethod), i.pricingVersion, Cc(i.active ? 'Active' : 'Inactive'), B(i.code === current.code ? 'Editing' : 'Edit', () => { setCode(i.code); setDraft({}); setMsg(null); })])}
              minW="600px"
            />
          </Card>
          <Card span={5} title={`${current.name} settings`}>
            <div className="ibg-form">
              <SegField id="pm" label="Pricing method" options={['API', 'Macro']} value={v.pricingMethod === 'API' ? 0 : 1} onChange={(i) => setDraft({ ...draft, pricingMethod: i === 0 ? 'API' : 'Macro' })} />
              <SegField id="bm" label="Binding method" options={['API', 'Portal']} value={v.bindingMethod === 'API' ? 0 : 1} onChange={(i) => setDraft({ ...draft, bindingMethod: i === 0 ? 'API' : 'Portal' })} />
              <TextField id="ep" label="Quote API endpoint" full value={v.quoteApiUrl ?? ''} onChange={(x) => setDraft({ ...draft, quoteApiUrl: x })} ph="https://api.insurer.example/v2/motor/quote" hint={v.pricingMethod === 'API' ? 'API pricing is not built yet: this insurer is left out of quotes until it is.' : undefined} />
              <ToggleField id="rf" label="Accept referrals" full on={v.acceptReferrals} onToggle={() => setDraft({ ...draft, acceptReferrals: !v.acceptReferrals })} s="Send referred cases to underwriters" />
              <TextField id="sla" label="Referral response time" pre="hours" full inputMode="numeric" value={String(v.referralHours ?? '')} onChange={(x) => setDraft({ ...draft, referralHours: Number(x.replace(/\D/g, '')) || 0 })} />
            </div>
          </Card>
          {msg && <Card span={12} bare aria="Result"><Banner tone={msg.tone} title={msg.tone === 'ok' ? 'Insurer settings saved' : 'Not saved'} text={msg.text} /></Card>}
          <Card span={12} bare aria="Actions"><ButtonsView items={[[busy ? 'Saving…' : 'Save insurer settings', save, 'primary', busy]]} /></Card>
        </main>
      )}
    </Workspace>
  );
}

export function AsibPricing() {
  const session = useWorkspaceSession('asib');
  const ibg = useIbg();
  const { data, error, loading, reload, setData } = useGatewayData('asib', async (api, t) => ({ versions: await api.listPricingVersions(t), insurers: await api.listInsurers(t) }));
  const [showUpload, setShowUpload] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [form, setForm] = useState({ insurer: '', version: '' });
  const [file, setFile] = useState<File | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const versions = data?.versions ?? [];
  const sel = versions.find((v) => v.id === selected) ?? versions[0];

  async function upload() {
    const ins = data?.insurers.find((i) => i.name === form.insurer) ?? data?.insurers[0];
    const e: Record<string, string> = {};
    if (!form.version.trim()) e.version = 'Enter a version name.';
    if (!file) e.file = 'Attach the rating workbook.';
    setErrs(e);
    if (Object.keys(e).length || !ins) return;
    setBusy(true);
    try {
      const v = await ibg.uploadPricingVersion(session.token, { insurerCode: ins.code, version: form.version.trim(), file: file! });
      setData({ ...data!, versions: [v, ...versions] });
      setSelected(v.id);
      setShowUpload(false);
      setForm({ insurer: '', version: '' });
      setFile(null);
      setMsg({ tone: v.status === 'Failed' ? 'error' : 'ok', text: `${v.insurerName} ${v.version}: ${v.test.passed} of ${v.test.total} test cases passed. ${v.status === 'Testing' ? 'A second person must approve it.' : 'It cannot go live.'}` });
    } catch (err) {
      const ae = err as ApiError;
      setErrs(ae.fields ?? {});
      setMsg({ tone: 'error', text: ae.message });
    } finally {
      setBusy(false);
    }
  }

  async function decide(v: PricingVersion, decision: 'approve' | 'reject') {
    setMsg(null);
    try {
      const d = await ibg.approvePricingVersion(session.token, v.id, { decision });
      setData({ ...data!, versions: versions.map((x) => (x.id === d.id ? d : x.insurerCode === d.insurerCode && x.status === 'Live' && d.status === 'Live' ? { ...x, status: 'Retired' } : x)) });
      setMsg({ tone: 'ok', text: `${d.insurerName} ${d.version} is ${d.status === 'Live' ? 'live' : 'rejected'}.` });
    } catch (e) {
      setMsg({ tone: 'error', text: (e as ApiError).message });
    }
  }

  const row = (v: PricingVersion): Cell[] => [
    S(v.version, '', true), v.insurerName, v.uploadedBy.name, dateLong(v.uploadedAt), v.test.failed ? `${v.test.failed} of ${v.test.total} failed` : `${v.test.passed} of ${v.test.total} passed`, v.approvedBy?.name ?? '—', Cc(v.status),
    v.status === 'Testing' ? (v.uploadedBy.userCode === session.user.userCode ? B('View', () => setSelected(v.id)) : B('Approve', () => void decide(v, 'approve'))) : B('View', () => setSelected(v.id)),
  ];

  return (
    <Workspace role="asib" active="price" h={{ pre: 'Pricing versions', sub: 'Insurer workbooks used for Macro pricing', btn: { l: 'Upload workbook', icon: I.upload, onClick: () => setShowUpload(true) } }}>
      <LoadState loading={loading && !data} error={error} onRetry={reload} />
      {data && (
        <main className="ibg-grid">
          <Card span={12} bare aria="Rule"><Banner tone="info" title="Two people approve every version" text="The approver must be a different person from the uploader. A version goes live only after it passes the test set." /></Card>
          {msg && <Card span={12} bare aria="Result"><Banner tone={msg.tone} title={msg.tone === 'ok' ? 'Done' : 'Not done'} text={msg.text} /></Card>}
          {showUpload && (
            <Card span={12} title="Upload workbook" sub="The workbook test set (2 known cases + 10 generated) runs as soon as it is uploaded">
              <div className="ibg-form">
                <SelectField id="vins" label="Insurer" value={form.insurer || data.insurers[0]?.name || ''} options={data.insurers.map((i) => i.name)} onChange={(x) => setForm({ ...form, insurer: x })} />
                <TextField id="vname" label="Version" ph="e.g. INS-A-v2" value={form.version} onChange={(x) => setForm({ ...form, version: x })} error={errs.version} />
                <UploadField id="vfile" label="Rating workbook" full accept=".xlsx,.xlsm" s="XLSX or XLSM · max 20 MB" file={file ? { name: file.name, size: fileSize(file.size) } : null} onFile={setFile} error={errs.file} />
              </div>
              <ButtonsView items={[[busy ? 'Uploading…' : 'Upload and test', upload, 'primary', busy], ['Cancel', () => setShowUpload(false)]]} />
            </Card>
          )}
          <Card span={12} hasHead={false} aria="Versions">
            <Table title="Versions" cols={['Version', 'Insurer', 'Uploaded by', 'Uploaded', 'Test result', 'Approved by', 'Status', '']} rows={versions.map(row)} minW="1000px" empty="No versions uploaded yet. Live rates come from the insurer configuration." />
          </Card>
          {sel && (
            <Card span={12} title={`${sel.version} · test run`} sub={`${sel.insurerName} · new price against the current one, per test case`}>
              <KvView min="200px" items={[
                ['File', sel.fileName], ['Test cases', `${sel.test.passed} of ${sel.test.total} passed${sel.test.failed ? ` · ${sel.test.failed} failed` : ''}`, 'big'], ['Largest change', sel.test.largestChange], ['Uploaded by', sel.uploadedBy.name],
                ['You can approve', sel.status !== 'Testing' ? `No · ${sel.status.toLowerCase()}` : sel.uploadedBy.userCode === session.user.userCode ? 'No · you uploaded it' : 'Yes · you did not upload it'],
              ]} />
              {sel.test.cases && sel.test.cases.length > 0 && (
                <Table
                  title="Test cases"
                  cols={['Case', ['Current (LKR)', 'r'], ['New (LKR)', 'r'], ['Change', 'r'], 'Result']}
                  rows={sel.test.cases.map((c): Cell[] => [
                    S(c.label ?? c.name, c.refer ? 'Refers to the underwriter' : '', true),
                    c.currentFinal ? money(c.currentFinal) : '—',
                    c.final ? money(c.final) : '—',
                    c.changePct === undefined ? '—' : `${c.changePct > 0 ? '+' : ''}${c.changePct.toFixed(1)}%`,
                    Cc(c.passed ? 'Passed' : 'Failed'),
                  ])}
                  minW="760px"
                />
              )}
              {sel.status === 'Testing' && sel.uploadedBy.userCode !== session.user.userCode && (
                <ButtonsView items={[['Approve version', () => void decide(sel, 'approve'), 'primary'], ['Reject', () => void decide(sel, 'reject'), 'danger']]} />
              )}
            </Card>
          )}
        </main>
      )}
    </Workspace>
  );
}

const AUDIT_CHIPS = ['All', 'Quotes', 'Consent', 'Binding', 'Pricing', 'Users'];
const AUDIT_MATCH: Record<string, RegExp> = { Quotes: /quote|referr|policy/i, Consent: /consent/i, Binding: /binding/i, Pricing: /pricing|insurer settings/i, Users: /user|signed/i };

export function AsibAudit() {
  const { data, error, loading, reload } = useGatewayData('asib', (api, t) => api.listAudit(t));
  const [chip, setChip] = useState(0);
  const [range, setRange] = useState(0);
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const windows = [1, 7, 30];
  const rows = (data ?? [])
    .filter((e) => chip === 0 || AUDIT_MATCH[AUDIT_CHIPS[chip]].test(e.action))
    .filter((e) => Date.now() - new Date(e.at).getTime() <= windows[range] * DAY)
    .filter((e) => !needle || [e.who, e.record, e.action, e.details].some((v) => v.toLowerCase().includes(needle)));
  return (
    <Workspace role="asib" active="aud" h={{ pre: 'Audit log', sub: 'Who did what, and when', btn: { l: 'Export', icon: I.upload, disabled: true } }}>
      <main className="ibg-grid">
        <Card span={12} bare aria="Filters">
          <Toolbar search="Search user, record or action" query={q} onQuery={setQ} chips={AUDIT_CHIPS.map((l) => ({ l }))} chipOn={(i) => i === chip} onChip={setChip} seg={['Today', '7 days', '30 days']} segValue={range} onSeg={setRange} />
        </Card>
        <Card span={12} hasHead={false} aria="Events">
          <LoadState loading={loading && !data} error={error} onRetry={reload} />
          {data && <Table title="Events" cols={['Time', 'Who', 'Role', 'Action', 'Record', 'Details']} rows={rows.map((e) => [range === 0 ? timeOf(e.at) : updated(e.at), e.who, e.role, S(e.action, '', true), e.record, e.details])} minW="940px" foot={`Showing ${rows.length} of ${data.length} events`} empty="No events in this period." />}
        </Card>
      </main>
    </Workspace>
  );
}

