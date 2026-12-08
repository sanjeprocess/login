import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError } from '../api/types';
import { useIbg } from './api';
import { AreaField, Chip, Icon, Seg, SegField, SelectField, Switch, TextField } from './blocks';
import { dateLong, money, timeOf } from './format';
import { C, I } from './theme';
import type { AddOnCode, PlanCode, PriceResult, Quote, QuoteInput, RequestStatus } from './types';
import { useWorkspaceSession, Workspace } from './Workspace';

const LABELS = ['Product', 'Policy type', 'Pre-qualification', 'Details', 'Plans', 'Add-ons', 'Policyholder', 'Preview', 'Agreement', 'Consent', 'Submitted'];
const QS: [string, string][] = [
  ['The driver holds a valid driving licence', 'No stops the quote'],
  ['The vehicle is used only as stated, not for hire', 'No stops the quote'],
  ['The vehicle is 15 years old or less', 'No refers the quote'],
  ['All drivers are 25 or older', 'No refers the quote'],
  ['No claims in the last 3 years', 'No refers the quote'],
];
const PRODUCTS: [string, string, string][] = [
  ['Motor', 'Cars, vans, SUVs, motorcycles and three-wheelers', I.car],
  ['Travel', 'Single trips and annual multi-trip cover', I.plane],
  ['Dwelling House Fire', 'Homes and contents against fire and allied perils', I.house],
  ['Personal Accident', 'Death and disablement cover for individuals', I.person],
];
const TYPES: [string, string, string][] = [
  ['Individual', 'A person insures their own vehicle. NIC required.', I.person],
  ['Corporate', 'A company insures its vehicle. Business registration required.', I.building],
];
const CATEGORIES = ['Motor car', 'Dual purpose (van / cab)', 'SUV / Jeep', 'Motorcycle', 'Three-wheeler', 'Lorry'];
const PLANS: [PlanCode, string][] = [['COMP', 'Comprehensive'], ['TPFT', 'Third Party Fire & Theft'], ['TP', 'Third Party']];
const ADDONS: [AddOnCode, string, string][] = [
  ['SRCC', 'SRCC', 'Strikes, riots and civil commotion · up to sum insured'],
  ['TERR', 'Terrorism', 'Up to sum insured'],
  ['FLOOD', 'Flood', 'Natural perils incl. flood · up to sum insured · excess LKR 25,000'],
  ['PA', 'Personal Accident', 'Driver and passengers · LKR 500,000 per seat'],
  ['WIND', 'Windscreen', 'Up to LKR 150,000 · no excess'],
  ['TOW', 'Towing', 'Up to LKR 25,000 per event'],
];
const CLAIMS = ['1', '2 or more'];

const digitsOnly = (s: string) => s.replace(/[^\d.]/g, '');
const num = (s: string) => Number(digitsOnly(s.replace(/,/g, '')));
const grouped = (s: string) => {
  const [i, d] = digitsOnly(s.replace(/,/g, '')).split('.');
  if (!i) return '';
  return Number(i).toLocaleString('en-US') + (d !== undefined ? `.${d.slice(0, 2)}` : '');
};
const slMobile = (s: string) => /^7\d{8}$/.test(s.replace(/\D/g, '').replace(/^94/, '').replace(/^0/, ''));

interface Holder {
  name: string; nic: string; mobile: string; email: string; address: string;
  registrationNo: string; chassisNo: string; engineNo: string; financeRef: string; facility: string;
}

export function QuoteWizard() {
  const session = useWorkspaceSession('finance');
  const ibg = useIbg();
  const navigate = useNavigate();
  const token = session.token;
  const [startedAt] = useState(() => new Date().toISOString());

  const [step, setStep] = useState(0);
  const [reached, setReached] = useState(0);
  const [prod, setProd] = useState(0);
  const [ptype, setPtype] = useState(0);
  const [ans, setAns] = useState<(boolean | null)[]>([null, null, null, null, null]);
  const [d, setD] = useState({ category: 'Motor car', make: '', model: '', year: '', value: '', age: '', usage: 0, claims: 0 });
  const [dErr, setDErr] = useState<Record<string, string>>({});
  const [priced, setPriced] = useState<PriceResult | null>(null);
  const [pricing, setPricing] = useState(false);
  const [priceErr, setPriceErr] = useState('');
  const [planTab, setPlanTab] = useState(0);
  const [sel, setSel] = useState<{ insurerCode: string; plan: PlanCode } | null>(null);
  const [addOns, setAddOns] = useState<AddOnCode[]>([]);
  const [h, setH] = useState<Holder>({ name: '', nic: '', mobile: '', email: '', address: '', registrationNo: '', chassisNo: '', engineNo: '', financeRef: '', facility: '' });
  const [hErr, setHErr] = useState<Record<string, string>>({});
  const [agree, setAgree] = useState<'yes' | 'no' | null>(null);
  const [why, setWhy] = useState('');
  const [whyErr, setWhyErr] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitErr, setSubmitErr] = useState('');
  const [requestNo, setRequestNo] = useState<string | null>(null);
  const [finalStatus, setFinalStatus] = useState<RequestStatus | null>(null);
  const [consent, setConsent] = useState<{ masked: string; sentAt?: string; attemptsLeft: number; resent: boolean; failed: boolean } | null>(null);
  const [digits, setDigits] = useState(['', '', '', '', '', '']);
  const [otpErr, setOtpErr] = useState('');
  const [resendIn, setResendIn] = useState(0);
  const [verifiedAt, setVerifiedAt] = useState<string | null>(null);
  const boxes = useRef<(HTMLInputElement | null)[]>([]);

  const answers = ans.map((a) => a !== false);
  const stopIdx = [0, 1].filter((i) => ans[i] === false);
  const referIdx = [2, 3, 4].filter((i) => ans[i] === false);
  const isStop = step === 2 && stopIdx.length > 0;
  const allAnswered = ans.every((a) => a !== null);

  const quoteInput = (withAddOns: AddOnCode[]): QuoteInput => ({
    policyType: ptype === 0 ? 'Individual' : 'Corporate',
    category: d.category,
    make: d.make.trim(),
    model: d.model.trim(),
    year: Number(d.year),
    value: num(d.value),
    driverAge: Number(d.age),
    usage: d.usage === 0 ? 'Private' : 'Business',
    claimsLast3Years: ans[4] === false ? d.claims + 1 : 0,
    addOns: withAddOns,
    prequal: answers,
  });

  const vehicleName = `${d.make.trim()} ${d.model.trim()} ${d.year}`.trim();
  const chosen: Quote | undefined = useMemo(() => priced?.quotes.find((q) => sel && q.insurerCode === sel.insurerCode && q.plan === sel.plan), [priced, sel]);
  const isComp = sel?.plan === 'COMP';

  // Live add-on recalculation (debounced): every quote is priced again with the chosen add-ons.
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    if (!priced) return;
    const t = setTimeout(async () => {
      try {
        const next = await ibg.price(token, quoteInput(addOns));
        setPriced(next);
      } catch (e) {
        setPriceErr((e as ApiError).message);
      }
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addOns]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  const goStep = (i: number) => {
    setStep(i);
    setReached((r) => Math.max(r, i));
    window.scrollTo?.({ top: 0 });
  };

  function validateDetails() {
    const e: Record<string, string> = {};
    const thisYear = new Date().getFullYear();
    if (!d.make.trim()) e.make = 'Enter the make.';
    if (!d.model.trim()) e.model = 'Enter the model.';
    if (!/^\d{4}$/.test(d.year) || Number(d.year) < 1950 || Number(d.year) > thisYear + 1) e.year = 'Enter a year like 2021.';
    if (!(num(d.value) > 0)) e.value = 'Enter the vehicle value.';
    if (!/^\d{2}$/.test(d.age) || Number(d.age) < 17) e.age = 'Enter an age of 17 or more.';
    setDErr(e);
    return Object.keys(e).length === 0;
  }

  function validateHolder() {
    const e: Record<string, string> = {};
    if (h.name.trim().length < 2) e.name = 'Enter the full name.';
    if (ptype === 0 ? !/^(\d{9}[VvXx]|\d{12})$/.test(h.nic.trim()) : h.nic.trim().length < 5) e.nic = ptype === 0 ? '9 digits + V or X, or 12 digits' : 'Enter the business registration number.';
    if (!slMobile(h.mobile)) e.mobile = 'Enter a Sri Lankan mobile, e.g. 076 118 2209.';
    if (h.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(h.email)) e.email = 'Enter a valid email or leave it empty.';
    if (h.address.trim().length < 5) e.address = 'Enter the address.';
    if (h.chassisNo.trim().length < 3) e.chassisNo = 'Enter the chassis number.';
    if (h.engineNo.trim().length < 3) e.engineNo = 'Enter the engine number.';
    setHErr(e);
    return Object.keys(e).length === 0;
  }

  async function getQuotes() {
    if (!validateDetails()) return;
    setPricing(true);
    setPriceErr('');
    try {
      const r = await ibg.price(token, quoteInput(addOns));
      setPriced(r);
      if (!sel || !r.quotes.some((q) => q.insurerCode === sel.insurerCode && q.plan === sel.plan)) {
        const firstComp = r.quotes.find((q) => q.plan === 'COMP') ?? r.quotes[0];
        setSel(firstComp ? { insurerCode: firstComp.insurerCode, plan: firstComp.plan } : null);
        setPlanTab(0);
      }
      goStep(4);
    } catch (e) {
      setPriceErr((e as ApiError).message);
    } finally {
      setPricing(false);
    }
  }

  async function submit(agreement: 'Yes' | 'No') {
    if (!sel) return;
    setSubmitting(true);
    setSubmitErr('');
    try {
      const res = await ibg.submit(token, {
        quote: quoteInput(isComp ? addOns : []),
        choice: sel,
        customer: { name: h.name.trim(), nic: h.nic.trim(), mobile: h.mobile.trim(), email: h.email.trim() || undefined, address: h.address.trim() },
        vehicle: { registrationNo: h.registrationNo.trim(), chassisNo: h.chassisNo.trim(), engineNo: h.engineNo.trim() },
        finance: { reference: h.financeRef.trim(), facilityAmount: h.facility ? num(h.facility) : undefined },
        agreement,
        disagreement: agreement === 'No' ? why.trim() : undefined,
      });
      setRequestNo(res.requestNo);
      if (agreement === 'No') {
        setFinalStatus(res.status);
        goStep(10);
        return;
      }
      goStep(9);
      await sendCode(res.requestNo, false);
    } catch (e) {
      const err = e as ApiError;
      if (err.fields && Object.keys(err.fields).some((k) => k.startsWith('customer') || k.startsWith('vehicle'))) {
        const mapped: Record<string, string> = {};
        for (const [k, v] of Object.entries(err.fields)) mapped[k.split('.').pop()!] = v;
        setHErr(mapped);
        goStep(6);
      } else {
        setSubmitErr(err.message || 'The request could not be submitted. Try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function sendCode(no = requestNo, resent = false) {
    if (!no) return;
    setOtpErr('');
    try {
      const r = await ibg.sendConsent(token, no);
      setConsent({ masked: r.maskedMobile, sentAt: r.sentAt, attemptsLeft: r.attemptsLeft, resent, failed: false });
      setDigits(['', '', '', '', '', '']);
      setResendIn(60);
    } catch (e) {
      setOtpErr((e as ApiError).message);
    }
  }

  async function verify() {
    const code = digits.join('');
    if (!requestNo || code.length !== 6) {
      setOtpErr('Enter all 6 digits.');
      return;
    }
    setSubmitting(true);
    setOtpErr('');
    try {
      const r = await ibg.verifyConsent(token, requestNo, code);
      if (r.result === 'verified') {
        setVerifiedAt(new Date().toISOString());
        setFinalStatus(r.status ?? 'Binding');
        goStep(10);
      } else if (r.result === 'incorrect') {
        setConsent((c) => c && { ...c, attemptsLeft: r.attemptsLeft });
        setOtpErr(`That code is not correct. ${r.attemptsLeft} attempt${r.attemptsLeft === 1 ? '' : 's'} left.`);
        setDigits(['', '', '', '', '', '']);
        boxes.current[0]?.focus();
      } else if (r.result === 'new_code_sent') {
        setConsent({ masked: r.maskedMobile, sentAt: r.sentAt, attemptsLeft: r.attemptsLeft, resent: true, failed: false });
        setDigits(['', '', '', '', '', '']);
        setResendIn(60);
      } else {
        setConsent((c) => c && { ...c, attemptsLeft: 0, failed: true });
      }
    } catch (e) {
      setOtpErr((e as ApiError).message);
    } finally {
      setSubmitting(false);
    }
  }

  function next() {
    if (step === 0) return goStep(1);
    if (step === 1) return goStep(2);
    if (step === 2) return goStep(3);
    if (step === 3) return void getQuotes();
    if (step === 4) return goStep(5);
    if (step === 5) return goStep(6);
    if (step === 6) return validateHolder() && goStep(7);
    if (step === 7) return goStep(8);
    if (step === 8) {
      if (agree === 'no') {
        if (!why.trim()) return setWhyErr('Say what the customer disagrees with.');
        return void submit('No');
      }
      return void submit('Yes');
    }
    if (step === 9) return void verify();
  }

  const insName = chosen?.insurerName ?? '';
  const planName = chosen?.planName ?? '';
  const addOnLines = isComp && chosen ? chosen.addOnPrices.filter((a) => addOns.includes(a.code)) : [];
  const serverLines = chosen?.addOns ?? [];
  const base = chosen ? chosen.final - serverLines.reduce((s, a) => s + a.withTaxes, 0) : 0;
  const total = base + addOnLines.reduce((s, a) => s + a.withTaxes, 0);
  const today = priced?.quoteDate ?? new Date().toISOString().slice(0, 10);

  const nextDisabled =
    (step === 0 && prod !== 0) || isStop || (step === 2 && !allAnswered) || (step === 3 && pricing) || (step === 4 && !chosen) ||
    (step === 8 && (agree === null || submitting)) || (step === 9 && (submitting || !consent || consent.failed));
  const nextText = ['Continue', 'Continue', isStop ? 'Quote stopped' : 'Continue', pricing ? 'Getting quotes…' : 'Get quotes', chosen ? `Continue with ${insName}` : 'Choose a plan', 'Continue', 'Preview', 'Continue', agree === 'no' ? 'Send to underwriter' : submitting ? 'Submitting…' : 'Continue', submitting ? 'Verifying…' : 'Verify and submit', ''][step];

  const T: [string, string][] = [
    ['Choose a product', 'What does the customer want to insure?'],
    ['Policy type', 'Who is the policyholder?'],
    ['Pre-qualification', 'Ask the customer these five questions. Some answers stop or refer the quote.'],
    ['Pre-quote details', 'Enough to price the vehicle. Full details come later.'],
    ['Plans and premium', `Quotes from each insurer for ${vehicleName}, sum insured LKR ${money(num(d.value))}.`],
    ['Add-on covers', 'Optional extra cover. The premium updates as you switch them on.'],
    ['Policyholder details', 'Needed for the proposal form and the policy.'],
    ['Preview', 'Check everything with the customer before asking for agreement.'],
    ['Customer agreement', 'Record whether the customer accepts the quotation.'],
    ['Customer consent', 'The customer confirms with a one-time code sent to their mobile.'],
    ['Request submitted', finalStatus === 'Referred' && !verifiedAt ? `Sent to ${insName}'s underwriter on ${dateLong(new Date().toISOString())}.` : `Consent verified on ${dateLong(verifiedAt ?? undefined)} at ${timeOf(verifiedAt ?? undefined)}.`],
  ];
  const subtitle = step <= 3 ? `Motor · draft started ${dateLong(startedAt)}, ${timeOf(startedAt)}` : ['Motor', h.name.trim(), vehicleName].filter(Boolean).join(' · ');
  const locked = requestNo !== null;

  // ----- step bodies -----

  const tiles = (list: [string, string, string][], on: number, pick: (i: number) => void, label: string) => (
    <div role="radiogroup" aria-label={label} className="ibg-products">
      {list.map(([t, s, icon], j) => (
        <button key={t} type="button" role="radio" aria-checked={j === on} className="ibg-product" onClick={() => pick(j)}>
          <span className="ibg-product-icon"><Icon d={icon} size={24} /></span>
          <b>{t}</b>
          <span>{s}</span>
        </button>
      ))}
    </div>
  );

  const setA = (i: number, v: boolean) => setAns(ans.map((a, j) => (j === i ? v : a)));
  const field = (k: keyof typeof d) => (v: string) => setD({ ...d, [k]: v });
  const hField = (k: keyof Holder) => (v: string) => setH({ ...h, [k]: v });
  const onDigit = (i: number, v: string) => {
    const c = v.replace(/\D/g, '').slice(-1);
    const nd = digits.map((x, j) => (j === i ? c : x));
    setDigits(nd);
    if (c && i < 5) boxes.current[i + 1]?.focus();
  };
  const onDigitKey = (i: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !digits[i] && i > 0) boxes.current[i - 1]?.focus();
  };
  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const t = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!t) return;
    e.preventDefault();
    setDigits(Array.from({ length: 6 }, (_, j) => t[j] ?? ''));
    boxes.current[Math.min(t.length, 5)]?.focus();
  };

  const planQuotes = (priced?.quotes ?? []).filter((q) => q.plan === PLANS[planTab][0]);

  return (
    <Workspace role="finance" active="quote" h={{ pre: 'Quick quote', sub: subtitle }}>
      <nav aria-label="Quote steps" className="ibg-steps">
        <ol>
          {LABELS.map((l, i) => {
            const done = i < step;
            const cur = i === step;
            const canGo = !locked && i <= reached && i < 9 && i !== step;
            return (
              <li key={l}>
                {i < LABELS.length - 1 && <span className="ln" style={{ background: i < step ? C.blue : C.line }} />}
                <button
                  type="button"
                  className="ibg-step-dot"
                  aria-current={cur ? 'step' : undefined}
                  aria-label={`Step ${i + 1}: ${l}`}
                  disabled={!canGo}
                  onClick={() => canGo && setStep(i)}
                  style={{ border: done || cur ? `2px solid ${C.blue}` : `1.5px solid ${C.field}`, background: done ? C.blue : '#fff', color: cur ? C.blue : C.muted }}
                >
                  {done ? <Icon d={I.check} size={14} sw={3} color="#fff" /> : i + 1}
                </button>
                <span style={{ fontWeight: cur ? 700 : 500, color: cur || done ? C.navy : C.muted }}>{l}</span>
              </li>
            );
          })}
        </ol>
      </nav>
      <div className="ibg-steps-compact">
        <div><b>Step {step + 1} of 11 · {LABELS[step]}</b><span style={{ color: C.muted }}>Next: {LABELS[Math.min(step + 1, 10)]}</span></div>
        <span className="bar"><span style={{ width: `${Math.round(((step + 1) / 11) * 100)}%` }} /></span>
      </div>

      <div className="ibg-q-row">
        <section aria-labelledby="q-h" className="ibg-q-card">
          <div className="ibg-q-body">
            <div className="ibg-q-title">
              <h2 id="q-h">{T[step][0]}</h2>
              <p>{T[step][1]}</p>
            </div>

            {step === 0 && (
              <>
                {tiles(PRODUCTS, prod, setProd, 'Product')}
                {prod !== 0 && (
                  <div className="ibg-alert info" role="status"><Icon d={I.info} size={22} color={C.blue} /><span><span>{PRODUCTS[prod][0]} is quoted by the ASIB desk. Choose Motor to quote online.</span></span></div>
                )}
              </>
            )}
            {step === 1 && tiles(TYPES, ptype, setPtype, 'Policy type')}

            {step === 2 && (
              <>
                {isStop && (
                  <div role="alert" className="ibg-alert stop">
                    <Icon d={I.stop} size={22} sw={2} color={C.red} />
                    <span><b>Quote stopped</b><span>"{QS[stopIdx[0]][0]}" was answered No. Insurers cannot quote this vehicle online. Save the request and contact the ASIB desk if the customer's situation changes.</span></span>
                  </div>
                )}
                {!isStop && referIdx.length > 0 && (
                  <div role="status" className="ibg-alert warn">
                    <Icon d={I.alert} size={22} sw={2} color={C.amber} />
                    <span><b>This quote will be referred</b><span>"{QS[referIdx[0]][0]}" was answered No. You can continue. Quotes will show a Refer badge and the insurer's underwriter decides before binding.</span></span>
                  </div>
                )}
                <ol className="ibg-qs">
                  {QS.map(([t, note], i) => {
                    const y = ans[i] === true;
                    const n = ans[i] === false;
                    const stopQ = i < 2;
                    return (
                      <li key={t}>
                        <span className="ibg-qs-text">
                          <span className="ibg-qs-n">{i + 1}</span>
                          <span><b>{t}</b><small style={{ color: n ? (stopQ ? C.red : C.amber) : C.muted }}>{n ? (stopQ ? 'Answered No · quote stopped' : 'Answered No · will be referred') : note}</small></span>
                        </span>
                        <div role="group" aria-label={t} className="ibg-yn">
                          <button type="button" aria-pressed={y} onClick={() => setA(i, true)} style={y ? { background: C.blue, color: '#fff' } : undefined}>Yes</button>
                          <button type="button" aria-pressed={n} onClick={() => setA(i, false)} style={n ? { background: stopQ ? C.red : C.amber, color: '#fff' } : undefined}>No</button>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </>
            )}

            {step === 3 && (
              <div className="ibg-fgrid">
                <SelectField id="cat" label="Vehicle category" value={d.category} options={CATEGORIES} onChange={field('category')} />
                <TextField id="make" label="Make" value={d.make} onChange={field('make')} error={dErr.make} />
                <TextField id="model" label="Model" value={d.model} onChange={field('model')} error={dErr.model} />
                <TextField id="year" label="Year of manufacture" ph="YYYY" inputMode="numeric" value={d.year} onChange={(v) => field('year')(v.replace(/\D/g, '').slice(0, 4))} error={dErr.year} />
                <TextField id="val" label="Vehicle value" pre="LKR" inputMode="decimal" value={d.value} onChange={(v) => field('value')(grouped(v))} hint="Market value today. Sum insured starts from this." error={dErr.value} />
                <TextField id="age" label="Main driver age" type="number" inputMode="numeric" value={d.age} onChange={(v) => field('age')(v.replace(/\D/g, '').slice(0, 2))} error={dErr.age} />
                {ans[4] === false && <SegField id="claims" label="Claims in the last 3 years" options={CLAIMS} value={d.claims} onChange={(i) => setD({ ...d, claims: i })} />}
                <SegField id="use" label="Usage" full options={['Private', 'Business']} value={d.usage} onChange={(i) => setD({ ...d, usage: i })} />
                {priceErr && <div role="alert" className="ibg-alert stop" style={{ gridColumn: '1 / -1' }}><Icon d={I.alert} size={22} color={C.red} /><span><b>Quotes are not available</b><span>{priceErr}</span></span></div>}
              </div>
            )}

            {step === 4 && priced && (
              <>
                <div className="ibg-plans-bar">
                  <Seg options={PLANS.map((p) => p[1])} value={planTab} onChange={setPlanTab} label="Plan" className="lg" />
                  <span>Lowest premium first · prices valid today, {dateLong(today)}</span>
                </div>
                {priced.unavailable.length > 0 && (
                  <div role="status" className="ibg-alert info"><Icon d={I.info} size={22} color={C.blue} /><span><span>No online price from {priced.unavailable.map((u) => u.insurerName).join(', ')} today.</span></span></div>
                )}
                <div className="ibg-quotes">
                  {planQuotes.map((q) => {
                    const on = sel?.insurerCode === q.insurerCode && sel.plan === q.plan;
                    return (
                      <div key={`${q.insurerCode}-${q.plan}`} className={`ibg-quote${on ? ' on' : ''}`}>
                        <div className="ibg-quote-top">
                          <span><b>{q.insurerName}</b><small>{q.planName}</small></span>
                          {q.referral.refer && <Chip s="Refer" />}
                        </div>
                        <div className="ibg-quote-prem"><small>Annual premium incl. taxes</small><b>LKR {money(q.final)}</b></div>
                        <dl>
                          <div><dt>Sum insured</dt><dd>{q.sumInsured === null ? 'Third-party liability' : `LKR ${money(q.sumInsured)}`}</dd></div>
                          <div><dt>Excess</dt><dd>{q.excess ? `LKR ${q.excess.toLocaleString('en-US')}` : 'None'}</dd></div>
                        </dl>
                        <div className="ibg-quote-ex">
                          <b>Key exclusions</b>
                          {q.exclusions.map((e) => <span key={e}>· {e}</span>)}
                          {q.referral.refer && <span className="why">{q.referral.reasons.join('. ')}. {q.insurerName}'s underwriter decides before binding.</span>}
                        </div>
                        <button type="button" aria-pressed={on} onClick={() => setSel({ insurerCode: q.insurerCode, plan: q.plan })}>{on ? 'Selected' : 'Select this plan'}</button>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {step === 5 && chosen && (
              <>
                {!isComp && (
                  <div role="status" className="ibg-alert info"><Icon d={I.info} size={22} color={C.blue} /><span><span>Add-on covers come with Comprehensive plans only. {planName} has none.</span></span></div>
                )}
                <ul className="ibg-addons">
                  {ADDONS.map(([code, t, s]) => {
                    const on = addOns.includes(code);
                    const price = isComp ? chosen.addOnPrices.find((a) => a.code === code)?.amount ?? 0 : 0;
                    return (
                      <li key={code} className={`ibg-addon${on ? ' on' : ''}`}>
                        <span><b>{t}</b><small>{s}</small></span>
                        <span className="ibg-addon-price">{isComp ? `+ LKR ${money(price)}` : '—'}</span>
                        <Switch on={on} label={t} disabled={!isComp} onToggle={() => setAddOns(on ? addOns.filter((a) => a !== code) : [...addOns, code])} />
                      </li>
                    );
                  })}
                </ul>
              </>
            )}

            {step === 6 && (
              <>
                <div className="ibg-fgroup">
                  <h3>Customer</h3>
                  <div className="ibg-fgrid">
                    <TextField id="cn" label="Full name" full value={h.name} onChange={hField('name')} error={hErr.name} />
                    <TextField id="nic" label={ptype === 0 ? 'NIC' : 'Business registration No'} value={h.nic} onChange={hField('nic')} hint={ptype === 0 ? '9 digits + V or X, or 12 digits' : undefined} error={hErr.nic} />
                    <TextField id="mob" label="Mobile" type="tel" inputMode="tel" value={h.mobile} onChange={hField('mobile')} hint="The consent OTP goes to this number" error={hErr.mobile} />
                    <TextField id="em" label="Email (optional)" type="email" value={h.email} onChange={hField('email')} error={hErr.email} />
                    <TextField id="addr" label="Address" full value={h.address} onChange={hField('address')} error={hErr.address} />
                  </div>
                </div>
                <div className="ibg-fgroup">
                  <h3>Vehicle</h3>
                  <div className="ibg-fgrid">
                    <TextField id="reg" label="Registration No" value={h.registrationNo} onChange={hField('registrationNo')} error={hErr.registrationNo} />
                    <TextField id="chs" label="Chassis No" value={h.chassisNo} onChange={hField('chassisNo')} error={hErr.chassisNo} />
                    <TextField id="eng" label="Engine No" value={h.engineNo} onChange={hField('engineNo')} error={hErr.engineNo} />
                  </div>
                </div>
                <div className="ibg-fgroup">
                  <h3>Finance</h3>
                  <div className="ibg-fgrid">
                    <TextField id="fr" label="Finance reference" value={h.financeRef} onChange={hField('financeRef')} hint={`${session.user.partner ?? 'Partner'} facility number`} />
                    <TextField id="fa" label="Facility amount" pre="LKR" inputMode="decimal" value={h.facility} onChange={(v) => hField('facility')(grouped(v))} />
                  </div>
                </div>
              </>
            )}

            {step === 7 && chosen && (
              <>
                <div className="ibg-pv-actions">
                  {([['Print', I.print], ['Save PDF', I.pdf], ['Email quotation', I.mail], ['Generate proposal form', I.form]] as const).map(([l, icon]) => (
                    <button
                      key={l}
                      type="button"
                      onClick={() => {
                        if (l === 'Email quotation') {
                          const body = `${insName} · ${planName} · LKR ${money(total)} a year incl. taxes and add-ons. Valid today, ${dateLong(today)}.`;
                          window.location.href = `mailto:${encodeURIComponent(h.email)}?subject=${encodeURIComponent(`Motor quotation · ${vehicleName}`)}&body=${encodeURIComponent(body)}`;
                        } else window.print?.();
                      }}
                    >
                      <Icon d={icon} size={16} sw={2} />{l}
                    </button>
                  ))}
                </div>
                {([
                  ['Product', 0, [['Product', 'Motor'], ['Policy type', ptype === 0 ? 'Individual' : 'Corporate']]],
                  ['Pre-qualification', 2, [['Answers', ans.every((a) => a) ? 'All five answered Yes' : `${ans.filter((a) => a === false).length} answered No`], ['Outcome', referIdx.length || chosen.referral.refer ? 'Referred to the underwriter' : 'Continue, no referral']]],
                  ['Vehicle', 3, [['Vehicle', vehicleName], ['Value', `LKR ${money(num(d.value))}`], ['Usage', d.usage === 0 ? 'Private' : 'Business'], ['Registration', h.registrationNo || '—']]],
                  ['Plan and add-ons', 4, [['Insurer and plan', `${insName} · ${planName}`], ['Plan premium', `LKR ${money(base)}`], ['Add-ons', addOnLines.length ? addOnLines.map((l) => l.name).join(', ') : 'None'], ['Total a year', `LKR ${money(total)}`]]],
                  ['Policyholder', 6, [['Customer', h.name], [ptype === 0 ? 'NIC' : 'Business reg No', h.nic], ['Mobile', h.mobile], ['Finance ref', h.financeRef || '—']]],
                ] as [string, number, [string, string][]][]).map(([title, at, rows]) => (
                  <div key={title} className="ibg-pv">
                    <div><h3>{title}</h3><button type="button" className="ibg-pv-edit" aria-label={`Edit ${title}`} onClick={() => setStep(at)}>Edit</button></div>
                    <dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
                  </div>
                ))}
              </>
            )}

            {step === 8 && chosen && (
              <>
                <div className="ibg-agree">
                  <b>Does the customer agree to the quotation and proposal?</b>
                  <span>{insName} · {planName} · LKR {money(total)} a year incl. taxes and add-ons. Read the key exclusions to the customer before they answer.</span>
                  <div role="group" aria-label="Customer agreement" className="ibg-yn">
                    <button type="button" aria-pressed={agree === 'yes'} onClick={() => setAgree('yes')} style={agree === 'yes' ? { background: C.blue, color: '#fff' } : undefined}>Yes, agrees</button>
                    <button type="button" aria-pressed={agree === 'no'} onClick={() => setAgree('no')} style={agree === 'no' ? { background: C.amber, color: '#fff' } : undefined}>No</button>
                  </div>
                </div>
                {agree === 'no' && (
                  <>
                    <div role="status" className="ibg-alert warn">
                      <Icon d={I.alert} size={22} sw={2} color={C.amber} />
                      <span><b>This goes to {insName}'s underwriter</b><span>The underwriter reviews the customer's concern and may change the terms. You will see their answer in My requests.</span></span>
                    </div>
                    <AreaField id="why" label="What does the customer disagree with?" value={why} onChange={(v) => { setWhy(v); setWhyErr(''); }} error={whyErr} />
                  </>
                )}
                {submitErr && <div role="alert" className="ibg-alert stop"><Icon d={I.alert} size={22} color={C.red} /><span><b>Not submitted</b><span>{submitErr}</span></span></div>}
              </>
            )}

            {step === 9 && (
              <>
                {consent?.resent && !consent.failed && (
                  <div role="alert" className="ibg-alert warn">
                    <Icon d={I.alert} size={22} sw={2} color={C.amber} />
                    <span><b>3 incorrect attempts</b><span>The old code no longer works. A new OTP has been sent to the customer's mobile ending in {consent.masked.slice(-4)}.</span></span>
                  </div>
                )}
                {consent?.failed && (
                  <div role="alert" className="ibg-alert stop">
                    <Icon d={I.stop} size={22} sw={2} color={C.red} />
                    <span><b>Consent not given</b><span>The customer used all 3 codes without a correct answer. The request {requestNo} has expired; start a new quote.</span></span>
                  </div>
                )}
                {consent && !consent.failed && (
                  <div className="ibg-alert info">
                    <Icon d={I.phone} size={22} color={C.blue} />
                    <span style={{ fontSize: 15, lineHeight: 1.5 }}>OTP sent to <strong>{consent.masked}</strong> at {timeOf(consent.sentAt)}. Ask the customer to read it to you. It expires in 5 minutes.</span>
                  </div>
                )}
                <fieldset className="ibg-fieldset" disabled={!consent || consent.failed}>
                  <legend>6-digit code from the customer</legend>
                  <div className={`ibg-otp${otpErr ? ' invalid' : ''}`}>
                    {digits.map((v, i) => (
                      <input
                        key={i}
                        ref={(el) => { boxes.current[i] = el; }}
                        type="text"
                        inputMode="numeric"
                        autoComplete={i === 0 ? 'one-time-code' : 'off'}
                        maxLength={1}
                        aria-label={`Digit ${i + 1}`}
                        value={v}
                        onChange={(e) => onDigit(i, e.target.value)}
                        onKeyDown={(e) => onDigitKey(i, e)}
                        onPaste={onPaste}
                      />
                    ))}
                  </div>
                  {otpErr && <span role="alert" className="ibg-err">{otpErr}</span>}
                  <div className="ibg-otp-meta">
                    <b>Attempts remaining: {consent?.attemptsLeft ?? 3} of 3</b>
                    {resendIn > 0 ? (
                      <span>Resend available in {Math.floor(resendIn / 60)}:{String(resendIn % 60).padStart(2, '0')}</span>
                    ) : (
                      <button type="button" className="ibg-skip" style={{ height: 'auto', padding: 0, fontSize: 14 }} onClick={() => void sendCode(requestNo, false)}>Resend code</button>
                    )}
                  </div>
                </fieldset>
              </>
            )}

            {step === 10 && requestNo && (
              <div className="ibg-done">
                <span className="ibg-done-icon"><Icon d={I.check} size={26} sw={2.4} color={C.green} /></span>
                <div className="ibg-done-no"><small>Request number</small><b>{requestNo}</b></div>
                <dl>
                  <div><dt>Next status</dt><dd><Chip s={finalStatus ?? 'Binding'} /></dd></div>
                  <div>
                    <dt>What happens now</dt>
                    <dd>{finalStatus === 'Referred' ? `${insName}'s underwriter reviews the request. You will see their answer in My requests.` : `${insName} approves and binds cover, then uploads the policy, card and QR.`}</dd>
                  </div>
                </dl>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                  <a href="/p/requests" className="ibg-outline-link" style={{ height: 44, padding: '0 20px', fontSize: 15 }} onClick={(e) => { e.preventDefault(); navigate('/p/requests'); }}>View my requests</a>
                </div>
              </div>
            )}
          </div>

          {step < 10 && (
            <div className="ibg-q-foot">
              <button type="button" className="ibg-back" style={{ visibility: step === 0 || step === 9 ? 'hidden' : 'visible' }} onClick={() => setStep(Math.max(0, step - 1))}>
                <Icon d={I.back} size={18} sw={2} />Back
              </button>
              <span>
                {step === 5 && <button type="button" className="ibg-skip" onClick={() => { setAddOns([]); goStep(6); }}>Skip add-ons</button>}
                <button type="button" className="ibg-next" disabled={nextDisabled} onClick={next}>
                  {nextText}<Icon d={I.next} size={18} sw={2} />
                </button>
              </span>
            </div>
          )}
        </section>

        {step >= 4 && step <= 9 && chosen && (
          <aside aria-label="Premium summary" className="ibg-summary">
            <span>Premium summary</span>
            <div className="ibg-summary-head">
              <b>{insName} · {planName}</b>
              <span>{vehicleName} · {chosen.sumInsured === null ? 'third-party liability' : `sum insured LKR ${money(chosen.sumInsured)}`}</span>
            </div>
            <dl>
              <div><dt>Plan premium incl. taxes</dt><dd>{money(base)}</dd></div>
              {addOnLines.map((l) => <div key={l.code}><dt>{l.name}</dt><dd>+ {money(l.withTaxes)}</dd></div>)}
            </dl>
            <div className="ibg-summary-total">
              <small>Total a year</small>
              <b>LKR {money(total)}</b>
              <span>Valid today, {dateLong(today)}</span>
            </div>
          </aside>
        )}
      </div>
    </Workspace>
  );
}
