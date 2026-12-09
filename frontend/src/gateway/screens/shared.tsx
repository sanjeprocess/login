import { useRef, useState, type ClipboardEvent, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ApiError } from '../../api/types';
import { useLoad } from '../../lib/useLoad';
import { useIbg } from '../api';
import { Banner, Blocks, btns, Cc, ChecklistView, Chip, custom, docs, Icon, kpi, kv, tl, type Block, type KvItem } from '../blocks';
import { dateLong, dateTime, extOf, fileSize, lkr, timeOf, whole } from '../format';
import { I } from '../theme';
import { DOCUMENT_ROWS, POLICY_STATUSES, type GatewayRequest, type IbgApi, type Policy } from '../types';
import { LoadState, useWorkspaceSession, Workspace, type Role } from '../Workspace';

/** Load gateway data for the signed-in role. */
export function useGatewayData<T>(role: Role, fn: (api: IbgApi, token: string) => Promise<T>, deps: unknown[] = []) {
  const session = useWorkspaceSession(role);
  const ibg = useIbg();
  return useLoad(() => fn(ibg, session.token), [ibg, session.token, ...deps]);
}

export const premiumOf = (r: GatewayRequest) => r.referral?.revisedPremium ?? r.quote.final;
export const vehicleOf = (r: GatewayRequest) => `${r.vehicle.make} ${r.vehicle.model} ${r.vehicle.year}`;
export const partnerOf = (r: { partnerName: string; branch: string }) => [r.partnerName, r.branch].filter(Boolean).join(' · ');
export const addOnNames = (r: GatewayRequest) => (r.quote.addOns.length ? r.quote.addOns.map((a) => a.name).join(', ') : 'None');
/** "Nadeesha Fernando · EPF BOC-10482" */
export const createdByLine = (r: GatewayRequest) => [r.createdBy.name, r.createdBy.epfNo ? `EPF ${r.createdBy.epfNo}` : ''].filter(Boolean).join(' · ');

/** Cover note valid until: 30 days from cover start, inclusive. */
export function coverNoteValidUntil(r: GatewayRequest): string | undefined {
  if (!r.binding?.coverStart) return undefined;
  const d = new Date(`${r.binding.coverStart}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 29);
  return d.toISOString().slice(0, 10);
}

/** Design timeline: done events, the current step (now) and the steps still to come (next). */
export function requestTimeline(r: GatewayRequest): [string, string, 'done' | 'now' | 'next'][] {
  const done: [string, string, 'done' | 'now' | 'next'][] = r.timeline
    .filter((e) => e.key !== 'consent-sent' || r.status !== 'Awaiting consent')
    .map((e) => [e.label, [dateTime(e.at), e.by, e.detail].filter(Boolean).join(' · '), 'done']);
  const ins = r.quote.insurerName;
  const sent = r.timeline.filter((e) => e.key === 'consent-sent').slice(-1)[0];
  if (r.status === 'Awaiting consent') {
    done.push(['Awaiting customer consent', sent ? `OTP sent to ${r.consent.maskedMobile} at ${timeOf(sent.at)}` : 'Send the consent OTP to the customer', 'now']);
    done.push(['Binding', `${ins} approves and binds`, 'next'], ['Policy issued', 'Policy PDF, card and QR uploaded', 'next']);
  } else if (r.status === 'Referred') {
    done.push([`With ${ins}'s underwriter`, `Respond by ${dateTime(r.referral?.dueBy)}`, 'now']);
    done.push(['Binding', `${ins} approves and binds`, 'next'], ['Policy issued', 'Policy PDF, card and QR uploaded', 'next']);
  } else if (r.status === 'Binding') {
    done.push(['Binding', `${ins} approves and binds; the gateway issues a cover note`, 'now'], ['Documents', 'Vehicle photos, valuation report and signed proposal', 'next'], ['Policy issued', 'Policy PDF, card and QR uploaded', 'next']);
  } else if (r.status === 'Documents pending') {
    const left = DOCUMENT_ROWS.filter(([k]) => r.documentsStatus?.[k] !== 'Received').map(([, l]) => l.toLowerCase());
    done.push(['Documents', `ASIB is collecting: ${left.join(', ') || 'nothing'}`, 'now'], ['Policy issued', `${ins} uploads the policy, card and QR`, 'next']);
  } else if (r.status === 'Awaiting policy') {
    done.push(['Policy upload', `${ins} uploads the policy, card and QR`, 'now']);
  }
  return done;
}

export function customerKv(r: GatewayRequest): Block {
  return kv('Customer', [['Name', r.customer.name], [r.policyType === 'Individual' ? 'NIC' : 'Business reg No', r.customer.nic], ['Mobile', r.customer.mobile], ['Email', r.customer.email || '—'], ['Address', r.customer.address]], { kvMin: '160px' });
}

export function vehicleKv(r: GatewayRequest): Block {
  return kv('Vehicle', [['Make and model', `${r.vehicle.make} ${r.vehicle.model}`], ['Year', String(r.vehicle.year)], ['Registration', r.vehicle.registrationNo || '—'], ['Chassis No', r.vehicle.chassisNo], ['Engine No', r.vehicle.engineNo], ['Value', lkr(r.vehicle.value)], ['Usage', r.vehicle.usage]], { kvMin: '140px' });
}

export function quoteKv(r: GatewayRequest, title: string, extra: KvItem[] = []): Block {
  const items: KvItem[] = [
    ['Insurer', r.quote.insurerName],
    ['Plan', r.quote.planName],
    ['Annual premium incl. taxes', lkr(premiumOf(r)), 'big'],
    ['Sum insured', r.quote.sumInsured === null ? 'Third-party liability' : lkr(r.quote.sumInsured)],
    ['Excess', r.quote.excess ? lkr(r.quote.excess) : 'None'],
    ['Add-ons', addOnNames(r)],
    ['Status', Cc(r.status)],
    ...extra,
  ];
  return kv(title, items, { kvMin: '140px' });
}

/** Cover note download (a signed backend link) with its validity. */
export function coverNoteBlock(r: GatewayRequest, span = 5): Block | null {
  if (!r.coverNote) return null;
  const until = coverNoteValidUntil(r);
  return custom(
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <a className="ibg-cover-link" href={r.coverNote.url} target="_blank" rel="noopener noreferrer">
        <Icon d={I.pdf} size={18} sw={2} />Download cover note {r.coverNote.no}
      </a>
      <span className="ibg-hint" style={{ fontSize: 14 }}>Issued {dateTime(r.coverNote.at)}{until ? ` · valid until ${dateLong(until)}` : ''}. Subject to the documents below.</span>
    </div>,
    { title: 'Cover note', span },
  );
}

/** Read-only document checklist (partner and insurer). */
export function documentChecklist(r: GatewayRequest, span = 7): Block | null {
  if (!r.documentsStatus) return null;
  const d = r.documentsStatus;
  return custom(
    <>
      <ChecklistView items={DOCUMENT_ROWS.map(([k, label]) => [label, d[k] === 'Received' ? 'Received by ASIB' : 'ASIB is collecting this from the customer', d[k] === 'Received', d[k]])} />
      {d.updatedBy && <p className="ibg-docs-meta" style={{ margin: '8px 0 0' }}>Last updated by {d.updatedBy}{d.updatedAt ? ` · ${dateTime(d.updatedAt)}` : ''}</p>}
    </>,
    { title: 'Documents for the cover note', sub: 'Collected from the customer by WhatsApp or email', span },
  );
}

function docsBlock(r: GatewayRequest): Block {
  if (!r.documents.length) {
    return custom(<p className="ibg-hint" style={{ margin: 0, fontSize: 14 }}>No documents yet. The insurer uploads the policy schedule, insurance card and QR code once cover is bound.</p>, { title: 'Policy documents', span: 7 });
  }
  return docs('Policy documents', r.documents.map((d) => [extOf(d.name), d.name, `${fileSize(d.size)} · ${dateLong(d.uploadedAt)} · uploaded by ${d.uploadedBy}`, 'View', () => window.open(d.url, '_blank', 'noopener')]));
}

/** Partner: send / resend the customer consent code and verify it (after an underwriter approval, or a lost code). */
export function ConsentPanel({ r, onDone }: { r: GatewayRequest; onDone: () => void }) {
  const session = useWorkspaceSession('finance');
  const ibg = useIbg();
  const [state, setState] = useState<{ masked: string; sentAt?: string; attemptsLeft: number; resent?: boolean } | null>(null);
  const [digits, setDigits] = useState(['', '', '', '', '', '']);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const boxes = useRef<(HTMLInputElement | null)[]>([]);

  async function send() {
    setBusy(true);
    setMsg('');
    try {
      const s = await ibg.sendConsent(session.token, r.requestNo);
      setState({ masked: s.maskedMobile, sentAt: s.sentAt, attemptsLeft: s.attemptsLeft });
      setDigits(['', '', '', '', '', '']);
    } catch (e) {
      setMsg((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    setBusy(true);
    setMsg('');
    try {
      const v = await ibg.verifyConsent(session.token, r.requestNo, digits.join(''));
      if (v.result === 'verified') onDone();
      else if (v.result === 'incorrect') {
        setState((s) => s && { ...s, attemptsLeft: v.attemptsLeft });
        setMsg(`That code is not correct. ${v.attemptsLeft} attempt${v.attemptsLeft === 1 ? '' : 's'} left.`);
      } else if (v.result === 'new_code_sent') setState({ masked: v.maskedMobile, sentAt: v.sentAt, attemptsLeft: v.attemptsLeft, resent: true });
      else onDone();
      setDigits(['', '', '', '', '', '']);
    } catch (e) {
      setMsg((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  }

  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const t = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!t) return;
    e.preventDefault();
    setDigits(Array.from({ length: 6 }, (_, j) => t[j] ?? ''));
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {state?.resent && <Banner tone="warn" title="3 incorrect attempts" text={`The old code no longer works. A new OTP has been sent to the customer's mobile ending in ${state.masked.slice(-4)}.`} />}
      {state ? (
        <div className="ibg-alert info"><span style={{ fontSize: 15 }}>OTP sent to <strong>{state.masked}</strong> at {timeOf(state.sentAt)}. Ask the customer to read it to you. It expires in 5 minutes.</span></div>
      ) : (
        <p className="ibg-hint" style={{ margin: 0, fontSize: 14 }}>The customer confirms the request with a one-time code sent to {r.consent.maskedMobile}.</p>
      )}
      {state && (
        <fieldset className="ibg-fieldset">
          <legend>6-digit code from the customer</legend>
          <div className={`ibg-otp${msg ? ' invalid' : ''}`}>
            {digits.map((v, i) => (
              <input key={i} ref={(el) => { boxes.current[i] = el; }} type="text" inputMode="numeric" maxLength={1} aria-label={`Digit ${i + 1}`} value={v} onPaste={onPaste}
                onChange={(e) => { const c = e.target.value.replace(/\D/g, '').slice(-1); setDigits(digits.map((x, j) => (j === i ? c : x))); if (c && i < 5) boxes.current[i + 1]?.focus(); }} />
            ))}
          </div>
          <div className="ibg-otp-meta"><b>Attempts remaining: {state.attemptsLeft} of 3</b></div>
        </fieldset>
      )}
      {msg && <span role="alert" className="ibg-err">{msg}</span>}
      <div className="ibg-buttons">
        {state && <button type="button" className="ibg-btn primary" disabled={busy || digits.join('').length !== 6} onClick={verify}>Verify and submit</button>}
        <button type="button" className={`ibg-btn${state ? '' : ' primary'}`} disabled={busy} onClick={send}>{state ? 'Resend code' : 'Send consent OTP'}</button>
      </div>
    </div>
  );
}

/** Request detail: d-request-partner, d-request-insurer (own quote only) and d-request-asib. */
export function RequestDetail({ role, extra }: { role: Role; extra?: (r: GatewayRequest, reload: () => void) => Block[] }) {
  const { no = '' } = useParams();
  const navigate = useNavigate();
  const { data: r, error, loading, reload } = useGatewayData(role, (api, t) => api.getRequest(t, no), [no]);
  const active = role === 'finance' ? 'req' : role === 'insurer' ? (r?.status === 'Referred' ? 'ref' : 'bind') : 'queue';
  const h = r
    ? { pre: `Request ${r.requestNo}`, sub: `Motor · ${r.quote.planName} · created ${dateTime(r.createdAt)} · ${partnerOf(r)}` }
    : { pre: `Request ${no}`, sub: 'Motor' };

  let blocks: Block[] = [];
  let btn: { l: string; icon?: string; to?: string; disabled?: boolean } | undefined;
  if (r) {
    const created: KvItem = ['Created by', createdByLine(r)];
    const coverBlocks = [coverNoteBlock(r), role === 'asib' ? null : documentChecklist(r)].filter((b): b is Block => b !== null);
    if (role === 'finance') {
      blocks = [customerKv(r), vehicleKv(r), quoteKv(r, 'Chosen quote', [created]), ...coverBlocks, tl('Status', requestTimeline(r)), docsBlock(r)];
      if (r.referral?.decision) {
        blocks.splice(0, 0, { kind: 'banner', tone: r.referral.decision === 'Declined' ? 'error' : 'ok', title: `Underwriter: ${r.referral.decision}`, text: `${r.referral.reason ?? ''}${r.referral.revisedPremium ? ` New annual premium ${lkr(r.referral.revisedPremium)}.` : ''}`, span: 12 });
      }
      if (r.status === 'Awaiting consent') blocks.push(custom(<ConsentPanel r={r} onDone={() => void reload()} />, { title: 'Customer consent', sub: 'Needed before the insurer can bind cover', span: 12 }));
      blocks.push(btns([['Print quotation', () => window.print?.()], ['View my requests', '/p/requests']]));
    } else if (role === 'insurer') {
      blocks = [customerKv(r), vehicleKv(r), quoteKv(r, 'Your quote', [created]), ...coverBlocks, tl('Status', requestTimeline(r)), docsBlock(r)];
      if (r.status === 'Documents pending') blocks.splice(0, 0, { kind: 'banner', tone: 'info', title: 'Waiting for documents', text: 'ASIB is collecting the vehicle photos, valuation report and signed proposal. You can upload the policy once all three are received.', span: 12 });
      if (r.status === 'Binding' && !r.binding) btn = { l: 'Approve binding', icon: I.check, to: `/i/bindings/${encodeURIComponent(r.requestNo)}` };
      else if (r.status === 'Referred' && !r.referral?.decision) btn = { l: 'Review referral', icon: I.inbox, to: `/i/referrals/${encodeURIComponent(r.requestNo)}` };
      else if (r.status === 'Awaiting policy' && !r.policyNo) btn = { l: 'Upload policy', icon: I.upload, to: `/i/uploads/${encodeURIComponent(r.requestNo)}` };
    } else {
      blocks = [customerKv(r), vehicleKv(r), quoteKv(r, 'Chosen quote', [created]), ...(extra?.(r, () => void reload()) ?? []), ...coverBlocks, tl('Status', requestTimeline(r)), docsBlock(r), btns([['Add internal note', null, undefined, true], ['Reassign', null, undefined, true], ['Escalate to manager', null, undefined, true]])];
      if (r.policyNo) btn = { l: 'Open policy', icon: I.shield, to: `/a/policies/${encodeURIComponent(r.policyNo)}` };
    }
    if (role === 'finance' && r.policyNo) btn = { l: 'Open policy', icon: I.shield, to: `/p/policies/${encodeURIComponent(r.policyNo)}` };
  }

  return (
    <Workspace role={role} active={active} h={{ ...h, btn: btn && { ...btn, onClick: btn.to ? () => navigate(btn!.to!) : undefined } }}>
      <LoadState loading={loading && !r} error={error} onRetry={reload} />
      {r && <Blocks blocks={blocks} screen={`d-request-${role}`} />}
    </Workspace>
  );
}

export const SOURCE_LABEL: Record<Policy['updateSource'], string> = { Issued: 'Policy issued', Portal: 'Insurer portal', API: 'Insurer API' };

/**
 * Policy detail (d-policy), for every role within scope. The insurer screen passes `update`: an
 * "Update policy" button that opens its form above the policy (not for a cancelled policy).
 */
export function PolicyDetail({ role, update }: { role: Role; update?: (p: Policy, close: (changed: boolean) => void) => ReactNode }) {
  const { no = '' } = useParams();
  const { data: p, error, loading, reload } = useGatewayData(role, (api, t) => api.getPolicy(t, no), [no]);
  const [editing, setEditing] = useState(false);
  const pdf = p?.documents.find((d) => d.kind === 'policy');
  const canUpdate = Boolean(update && p && p.policyStatus !== 'Cancelled');
  const btn = canUpdate
    ? { l: editing ? 'Close update' : 'Update policy', icon: I.renew, onClick: () => setEditing(!editing) }
    : { l: 'Download policy PDF', icon: I.upload, disabled: !pdf, onClick: () => pdf && window.open(pdf.url, '_blank', 'noopener') };
  const close = (changed: boolean) => {
    setEditing(false);
    if (changed) void reload();
  };
  const blocks = p ? policyBlocks(p) : [];
  if (p && editing && update) blocks.unshift(custom(update(p, close), { title: 'Update policy', sub: 'Renewal, endorsement or cancellation. Partner and ASIB see the change at once.', span: 12 }));
  return (
    <Workspace
      role={role}
      active="pol"
      h={p ? { pre: `Policy ${p.policyNo}`, sub: `${p.customerName} · ${p.vehicle} ${p.registrationNo} · ${p.insurerName}`, btn } : { pre: `Policy ${no}`, sub: '' }}
    >
      <LoadState loading={loading && !p} error={error} onRetry={reload} />
      {p && <Blocks screen="d-policy" blocks={blocks} />}
    </Workspace>
  );
}

/** Policy status filter for policy lists ('' = every status). */
export function PolicyStatusFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="ibg-policy-filter">
      <span className="ibg-label">Policy status</span>
      <select className="ibg-select" aria-label="Policy status" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All statuses</option>
        {POLICY_STATUSES.map((st) => <option key={st} value={st}>{st}</option>)}
      </select>
    </label>
  );
}

/** "Changes" on the policy detail: newest first, with the document the insurer attached. */
function PolicyChanges({ p }: { p: Policy }) {
  if (!p.history.length) return <p className="ibg-hint" style={{ margin: 0, fontSize: 14 }}>No changes since the policy was issued.</p>;
  return (
    <ul className="ibg-list" aria-label="Policy changes">
      {[...p.history].reverse().map((h, i) => (
        <li key={`${h.at}-${i}`}>
          <span className="ibg-av">{h.change.slice(0, 1)}</span>
          <div className="ibg-list-mid">
            <span className="ibg-list-t">{h.change} · {h.fromStatus} to {h.toStatus}</span>
            <span className="ibg-list-s">{dateTime(h.at)} · {h.by} · {SOURCE_LABEL[h.source]}</span>
            <span className="ibg-list-s">{h.note}</span>
            <span className="ibg-list-s">{dateLong(h.startDate)} – {dateLong(h.endDate)} · {lkr(h.premium)}</span>
          </div>
          <div className="ibg-list-right">
            <Chip s={h.toStatus} />
            {h.documentUrl && <a className="ibg-cover-link" href={h.documentUrl} target="_blank" rel="noopener noreferrer"><Icon d={I.pdf} size={16} sw={2} />Document</a>}
          </div>
        </li>
      ))}
    </ul>
  );
}

function policyBlocks(p: Policy): Block[] {
  const days = Math.round((new Date(`${p.endDate}T00:00:00Z`).getTime() - new Date(`${p.startDate}T00:00:00Z`).getTime()) / 86_400_000) + 1;
  const renew = new Date(`${p.endDate}T00:00:00Z`);
  renew.setUTCDate(renew.getUTCDate() + 1);
  const remind = new Date(renew);
  remind.setUTCMonth(remind.getUTCMonth() - 1);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const payTone = p.paymentStatus === 'Paid' ? 'green' : p.paymentStatus === 'Overdue' ? 'red' : 'amber';
  return [
    kpi('Annual premium', `LKR ${whole(p.premium)}`, 'Including taxes', I.money, 'blue', 3),
    kpi('Policy period', `${days} days`, `${dateLong(p.startDate)} – ${dateLong(p.endDate)}`, I.clock, 'teal', 3),
    kpi('Payment', p.paymentStatus === 'Payment pending' ? 'Pending' : p.paymentStatus, `Due ${dateLong(p.paymentDue)}`, I.card, payTone, 3),
    kpi('Renewal date', dateLong(iso(renew)), `Reminders from ${dateLong(iso(remind))}`, I.renew, 'blue', 3),
    kv('Policy', [
      ['Policy No', p.policyNo], ['Insurer', p.insurerName], ['Plan', p.plan], ['Period', `${dateLong(p.startDate)} – ${dateLong(p.endDate)}`],
      ['Sum insured', p.sumInsured === null ? 'Third-party liability' : lkr(p.sumInsured)], ['Excess', p.excess ? lkr(p.excess) : 'None'],
      ['Add-ons', p.addOns.length ? p.addOns.join(', ') : 'None'], ['Interested party', partnerOf(p)], ['Payment status', Cc(p.paymentStatus)],
      ['Policy status', Cc(p.policyStatus)], ['Last updated', `${dateTime(p.lastUpdatedAt)} · ${p.lastUpdatedBy} · ${SOURCE_LABEL[p.updateSource]}`],
    ], { span: 7, kvMin: '180px' }),
    p.documents.length
      ? docs('Documents', p.documents.map((d) => [extOf(d.name), d.name, `${fileSize(d.size)} · uploaded by ${d.uploadedBy}`, d.kind === 'qr' ? 'View' : 'Download', () => window.open(d.url, '_blank', 'noopener')]), { span: 5 })
      : custom(<p className="ibg-hint" style={{ margin: 0 }}>No documents uploaded.</p>, { title: 'Documents', span: 5 }),
    custom(<PolicyChanges p={p} />, { title: 'Changes', sub: 'Renewals, endorsements and cancellations from the insurer', span: 12 }),
  ];
}



