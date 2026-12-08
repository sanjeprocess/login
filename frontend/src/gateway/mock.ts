import { ApiError } from '../api/types';
import type {
  AddOnCode,
  AddOnPrice,
  AuditEntry,
  GatewayRequest,
  IbgApi,
  InsurerSettings,
  PlanCode,
  Policy,
  PricingVersion,
  Quote,
  QuoteInput,
  RequestStatus,
} from './types';

/*
 * In-browser gateway for mock mode and tests. The rating below is a compact copy of
 * backend/src/gateway/pricing/motorRating.ts for demos only; the backend is the source of truth.
 */

export const MOCK_GATEWAY = {
  /** The customer consent code in mock mode. */
  consentCode: '246810',
};

const CAT: Record<string, [number, number, number, number]> = {
  'Motor car': [2.5, 1.0, 2500, 15000],
  'SUV / Jeep': [2.5, 1.0, 2500, 15000],
  'Dual purpose (van / cab)': [2.75, 1.1, 3000, 18000],
  Motorcycle: [3.5, 1.5, 1200, 5000],
  'Three-wheeler': [4.0, 1.6, 1800, 8000],
  Lorry: [3.0, 1.2, 5000, 25000],
};
const ADD: Record<AddOnCode, [string, number, number]> = {
  SRCC: ['SRCC', 0.05, 0],
  TERR: ['Terrorism', 0.025, 0],
  FLOOD: ['Flood', 0.1, 0],
  PA: ['Personal Accident', 0, 1500],
  WIND: ['Windscreen', 0, 1000],
  TOW: ['Towing', 0, 500],
};
const PLAN_NAMES: Record<PlanCode, string> = { COMP: 'Comprehensive', TPFT: 'Third Party Fire & Theft', TP: 'Third Party' };

interface MockInsurer extends InsurerSettings {
  compPoints: number;
  fee: number;
  excess: Record<PlanCode, number>;
  exclusions: Record<PlanCode, string[]>;
}

const tpEx = ['Any damage to own vehicle', 'Driver injury'];
const INSURERS: MockInsurer[] = [
  { code: 'INSA', name: 'Insurer A', active: true, products: 'Motor, Travel, Fire', pricingMethod: 'Macro', bindingMethod: 'Portal', pricingVersion: 'INS-A-v1', acceptReferrals: true, referralHours: 4, quoteApiUrl: '', compPoints: 0, fee: 500, excess: { COMP: 30000, TPFT: 15000, TP: 0 }, exclusions: { COMP: ['Racing, rallies and speed tests', 'Unlicensed drivers'], TPFT: ['Accidental damage to own vehicle', 'Fire from electrical fault'], TP: tpEx } },
  { code: 'INSB', name: 'Insurer B', active: true, products: 'Motor, Personal Accident', pricingMethod: 'Macro', bindingMethod: 'Portal', pricingVersion: 'INS-B-v1', acceptReferrals: true, referralHours: 4, quoteApiUrl: '', compPoints: 0.2, fee: 750, excess: { COMP: 25000, TPFT: 20000, TP: 0 }, exclusions: { COMP: ['Driving under the influence', 'Wear, tear and mechanical breakdown'], TPFT: ['Accidental damage to own vehicle', 'Partial theft'], TP: tpEx } },
  { code: 'INSC', name: 'Insurer C', active: true, products: 'Motor, Fire, Travel', pricingMethod: 'Macro', bindingMethod: 'Portal', pricingVersion: 'INS-C-v1', acceptReferrals: true, referralHours: 4, quoteApiUrl: '', compPoints: -0.1, fee: 600, excess: { COMP: 40000, TPFT: 20000, TP: 0 }, exclusions: { COMP: ['Hybrid battery older than 8 years', 'Driving outside Sri Lanka'], TPFT: ['Accidental damage to own vehicle', 'Theft of accessories only'], TP: tpEx } },
];

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const PREQ = ['The driver holds a valid driving licence', 'The vehicle is used only as stated, not for hire', 'The vehicle is 15 years old or less', 'All drivers are 25 or older', 'No claims in the last 3 years'];

export function mockRate(q: QuoteInput, ins: MockInsurer, plan: PlanCode, quoteDate: string): Quote {
  const [comp, tpft, tp, min] = CAT[q.category] ?? CAT['Motor car'];
  const age = Math.max(0, Number(quoteDate.slice(0, 4)) - q.year);
  const base = plan === 'COMP' ? r2((q.value * (comp + ins.compPoints)) / 100) : plan === 'TPFT' ? r2((q.value * tpft) / 100 + tp) : tp;
  const isTP = plan === 'TP';
  const loadings = {
    commercialUse: q.usage === 'Business' ? r2(base * 0.15) : 0,
    vehicleAge: isTP ? 0 : r2(base * (age <= 5 ? 0 : age <= 10 ? 0.05 : age <= 15 ? 0.1 : 0.2)),
    youngDriver: q.policyType === 'Individual' && q.driverAge < 25 ? r2(base * 0.1) : 0,
    claims: isTP ? 0 : r2(base * (q.claimsLast3Years <= 0 ? -0.1 : q.claimsLast3Years === 1 ? 0 : 0.15)),
  };
  let net = r2(base + loadings.commercialUse + loadings.vehicleAge + loadings.youngDriver + loadings.claims);
  let minimumTopUp = 0;
  if (plan === 'COMP' && net < min) {
    minimumTopUp = r2(min - net);
    net = min;
  }
  const addOnPrices: AddOnPrice[] = plan === 'COMP'
    ? (Object.keys(ADD) as AddOnCode[]).map((code) => {
        const [name, pct, flat] = ADD[code];
        const amount = r2(flat || (q.value * pct) / 100);
        return { code, name, amount, withTaxes: r2(amount * 1.215) };
      })
    : [];
  const addOns = addOnPrices.filter((a) => q.addOns.includes(a.code));
  const addOnTotal = r2(addOns.reduce((s, a) => s + a.amount, 0));
  net = r2(net + addOnTotal);
  const vat = r2((net + ins.fee) * 0.18);
  const sscl = r2((net + ins.fee) * 0.025);
  const roadSafetyLevy = r2(net * 0.01);
  const taxes = r2(vat + sscl + roadSafetyLevy);
  const reasons: string[] = [];
  if (age > 15) reasons.push(`Vehicle is ${age} years old (over 15)`);
  if (q.policyType === 'Individual' && q.driverAge < 25) reasons.push(`Main driver is ${q.driverAge} (under 25)`);
  if (q.claimsLast3Years >= 2) reasons.push(`${q.claimsLast3Years} claims in the last 3 years`);
  if (q.value > 30_000_000) reasons.push('Vehicle value is over LKR 30,000,000');
  [2, 3, 4].filter((i) => q.prequal[i] === false).forEach((i) => reasons.push(`"${PREQ[i]}" was answered No.`));
  return {
    insurerCode: ins.code, insurerName: ins.name, plan, planName: PLAN_NAMES[plan], base, loadings, minimumTopUp, addOns, addOnTotal, addOnPrices, net,
    policyFee: ins.fee, vat, sscl, roadSafetyLevy, taxes, final: Math.round(net + ins.fee + taxes), sumInsured: plan === 'TP' ? null : q.value,
    excess: ins.excess[plan], exclusions: ins.exclusions[plan], referral: { refer: reasons.length > 0, reasons }, validUntil: `${quoteDate}T23:59:59+05:30`,
    pricingVersion: ins.pricingVersion, pricingMethod: 'Macro',
  };
}

const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

interface MockUser { userCode: string; name: string; role: 'finance' | 'insurer' | 'asib'; partnerCode?: string; partnerName?: string; branch?: string; insurerCode?: string }
const USERS: Record<string, MockUser> = {
  'FU-01': { userCode: 'FU-01', name: 'Nadeesha Fernando', role: 'finance', partnerCode: 'FP-01', partnerName: 'Northgate Finance PLC', branch: 'Colombo 02' },
  'FU-02': { userCode: 'FU-02', name: 'Kamal Wijeratne', role: 'finance', partnerCode: 'FP-01', partnerName: 'Northgate Finance PLC', branch: 'Kandy City' },
  'IU-01': { userCode: 'IU-01', name: 'Dilani Wickramasinghe', role: 'insurer', insurerCode: 'INSA' },
  'IU-02': { userCode: 'IU-02', name: 'Dilan Jayasuriya', role: 'insurer', insurerCode: 'INSB' },
  'AU-01': { userCode: 'AU-01', name: 'Shehani Wickramasinghe', role: 'asib' },
  'AU-02': { userCode: 'AU-02', name: 'Ravindu Kumarasinghe', role: 'asib' },
};

export class MockIbgApi implements IbgApi {
  private requests: GatewayRequest[] = [];
  private policies: Policy[] = [];
  private versions: PricingVersion[] = [];
  private auditLog: AuditEntry[] = [];
  private insurers = clone(INSURERS);
  private codes = new Map<string, string>();
  private seq = 1480;

  constructor(private delayMs = 250, seed = true) {
    if (seed) this.seed();
  }

  private wait<T>(v: T): Promise<T> {
    return new Promise((resolve) => setTimeout(() => resolve(clone(v)), this.delayMs));
  }

  private fail(e: ApiError): Promise<never> {
    return new Promise((_, reject) => setTimeout(() => reject(e), this.delayMs));
  }

  /** Mock tokens look like mock-login-<role>-<userCode>-<time> (see MockApi.loginVerifyOtp). */
  private user(token: string): MockUser {
    const m = /^mock-login-(?:finance|insurer|asib)-([A-Z]{2}-\d{2})-/.exec(token);
    const u = m && USERS[m[1]];
    if (!u) throw new ApiError('SESSION_EXPIRED', 'Your session has ended. Sign in again.');
    return u;
  }

  private visible(u: MockUser, r: { partnerCode: string; branch: string; insurerCode: string }) {
    if (u.role === 'asib') return true;
    if (u.role === 'insurer') return r.insurerCode === u.insurerCode;
    return r.partnerCode === u.partnerCode && r.branch === u.branch;
  }

  private reqOwner = (r: GatewayRequest) => ({ partnerCode: r.partnerCode, branch: r.branch, insurerCode: r.quote.insurerCode });

  private audit(u: MockUser | 'System', action: string, record: string, details: string) {
    this.auditLog.unshift({ at: new Date().toISOString(), who: u === 'System' ? 'System' : u.name, role: u === 'System' ? '—' : { finance: 'Partner', insurer: 'Insurer', asib: 'ASIB' }[u.role], action, record, details });
  }

  private find(u: MockUser, no: string) {
    const r = this.requests.find((x) => x.requestNo === no);
    if (!r || !this.visible(u, this.reqOwner(r))) throw new ApiError('LINK_INVALID', 'Request not found.');
    return r;
  }

  private priceAll(q: QuoteInput) {
    const date = today();
    const stopReasons = [0, 1].filter((i) => q.prequal[i] === false).map((i) => `"${PREQ[i]}" was answered No.`);
    const referReasons = [2, 3, 4].filter((i) => q.prequal[i] === false).map((i) => `"${PREQ[i]}" was answered No.`);
    if (stopReasons.length) return { quoteDate: date, stopped: true, stopReasons, referReasons, quotes: [], unavailable: [] };
    const quotes: Quote[] = [];
    const unavailable: { insurerCode: string; insurerName: string; reason: string }[] = [];
    for (const ins of this.insurers.filter((i) => i.active)) {
      if (ins.pricingMethod === 'API') {
        unavailable.push({ insurerCode: ins.code, insurerName: ins.name, reason: `${ins.name} pricing API is not configured.` });
        continue;
      }
      (['COMP', 'TPFT', 'TP'] as PlanCode[]).forEach((p) => quotes.push(mockRate(q, ins, p, date)));
    }
    quotes.sort((a, b) => a.final - b.final);
    return { quoteDate: date, stopped: false, stopReasons, referReasons, quotes, unavailable };
  }

  async price(token: string, input: QuoteInput) {
    try {
      this.user(token);
      return this.wait(this.priceAll(input));
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async submit(token: string, input: Parameters<IbgApi['submit']>[1]) {
    try {
      const u = this.user(token);
      if (u.role !== 'finance') throw new ApiError('NOT_AUTHORISED', 'Partners only.');
      const priced = this.priceAll(input.quote);
      const quote = priced.quotes.find((q) => q.insurerCode === input.choice.insurerCode && q.plan === input.choice.plan);
      if (!quote) throw new ApiError('VALIDATION', 'That insurer and plan is not available for this vehicle.');
      const no = this.create(u, input.quote, input.customer, input.vehicle, input.finance, quote, input.agreement, input.disagreement);
      return this.wait({ requestNo: no, status: this.requests[0].status });
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  private create(u: MockUser, q: QuoteInput, customer: GatewayRequest['customer'], ids: { registrationNo: string; chassisNo: string; engineNo: string }, finance: GatewayRequest['finance'], quote: Quote, agreement: 'Yes' | 'No', disagreement?: string, at = new Date()) {
    this.seq += 1;
    const no = `IBG-${at.getFullYear()}-${String(this.seq).padStart(5, '0')}`;
    const iso = at.toISOString();
    const byCustomer = agreement === 'No';
    const digits = customer.mobile.replace(/\D/g, '').replace(/^94/, '').replace(/^0/, '');
    const req: GatewayRequest = {
      requestNo: no, createdAt: iso, updatedAt: iso, createdBy: { userCode: u.userCode, name: u.name },
      partnerCode: u.partnerCode ?? '', partnerName: u.partnerName ?? '', branch: u.branch ?? '', product: 'Motor', policyType: q.policyType,
      prequal: q.prequal, driverAge: q.driverAge, claimsLast3Years: q.claimsLast3Years,
      vehicle: { category: q.category, make: q.make, model: q.model, year: q.year, value: q.value, usage: q.usage, ...ids },
      customer, finance, quote, addOns: quote.addOns.map((a) => a.code), agreement,
      status: byCustomer ? 'Referred' : 'Awaiting consent',
      referral: byCustomer || quote.referral.refer
        ? { source: byCustomer ? 'customer' : 'rules', reasons: byCustomer ? ['Customer did not agree to the quotation'] : quote.referral.reasons, disagreement, referredAt: iso, dueBy: new Date(at.getTime() + 4 * 3600_000).toISOString() }
        : undefined,
      consent: { maskedMobile: `+94 ${digits.slice(0, 2)} ••• ${digits.slice(-4)}`, rounds: 0, attemptsLeft: 3 },
      timeline: [{ key: 'created', label: 'Quote created', at: iso, by: u.name }, { key: 'selected', label: 'Plan selected', at: iso, detail: `${quote.insurerName} · ${quote.planName}` }],
      documents: [],
    };
    this.requests.unshift(req);
    this.audit(u, 'Created quote', no, `Motor · ${q.make} ${q.model} ${q.year} · ${quote.insurerName} ${quote.planName}`);
    return no;
  }

  async listRequests(token: string) {
    try {
      const u = this.user(token);
      return this.wait(this.requests.filter((r) => this.visible(u, this.reqOwner(r))));
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async getRequest(token: string, no: string) {
    try {
      return this.wait(this.find(this.user(token), no));
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  private consentState(r: GatewayRequest) {
    return { maskedMobile: r.consent.maskedMobile, sentAt: r.consent.sentAt, expiresInSeconds: 300, attemptsLeft: r.consent.attemptsLeft, round: r.consent.rounds };
  }

  async sendConsent(token: string, no: string) {
    try {
      const u = this.user(token);
      const r = this.find(u, no);
      if (r.status !== 'Awaiting consent') throw new ApiError('ALREADY_SUBMITTED', 'This request is not waiting for customer consent.');
      this.codes.set(no, MOCK_GATEWAY.consentCode);
      r.consent.rounds += 1;
      r.consent.attemptsLeft = 3;
      r.consent.sentAt = new Date().toISOString();
      r.timeline.push({ key: 'consent-sent', label: 'Awaiting customer consent', at: r.consent.sentAt, by: u.name, detail: `OTP sent to ${r.consent.maskedMobile}` });
      this.audit(u, 'Sent consent OTP', no, `To ${r.consent.maskedMobile}`);
      return this.wait(this.consentState(r));
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async verifyConsent(token: string, no: string, code: string) {
    try {
      const u = this.user(token);
      const r = this.find(u, no);
      if (r.status !== 'Awaiting consent') throw new ApiError('ALREADY_SUBMITTED', 'This request is not waiting for customer consent.');
      if (!this.codes.has(no)) throw new ApiError('OTP_EXPIRED', 'This code has expired. Send a new code to the customer.');
      if (code !== this.codes.get(no)) {
        r.consent.attemptsLeft -= 1;
        if (r.consent.attemptsLeft > 0) return this.wait({ result: 'incorrect' as const, ...this.consentState(r) });
        if (r.consent.rounds < 3) {
          r.consent.rounds += 1;
          r.consent.attemptsLeft = 3;
          r.consent.sentAt = new Date().toISOString();
          this.audit(u, 'Sent consent OTP', no, `New code after 3 incorrect attempts · to ${r.consent.maskedMobile}`);
          return this.wait({ result: 'new_code_sent' as const, ...this.consentState(r) });
        }
        r.status = 'Expired';
        r.consent.result = 'Failed';
        return this.wait({ result: 'failed' as const, ...this.consentState(r) });
      }
      this.codes.delete(no);
      const at = new Date().toISOString();
      r.consent.result = 'Verified';
      r.consent.verifiedAt = at;
      r.timeline.push({ key: 'consent-verified', label: 'Customer consent verified', at, by: u.name, detail: `OTP to ${r.consent.maskedMobile}` });
      r.status = r.referral && !r.referral.decision ? 'Referred' : 'Binding';
      if (r.status === 'Referred') r.timeline.push({ key: 'referred', label: `Referred to ${r.quote.insurerName}'s underwriter`, at, detail: r.referral!.reasons.join('; ') });
      this.audit(u, 'Consent verified', no, `OTP to ${r.consent.maskedMobile}`);
      return this.wait({ result: 'verified' as const, status: r.status, ...this.consentState(r) });
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async insurerQueue(token: string, type: 'referrals' | 'bindings' | 'uploads' | 'all') {
    try {
      const u = this.user(token);
      const mine = this.requests.filter((r) => this.visible(u, this.reqOwner(r)));
      const refs = mine.filter((r) => r.status === 'Referred' && !r.referral?.decision);
      const binds = mine.filter((r) => r.status === 'Binding' && !r.binding);
      const ups = mine.filter((r) => r.status === 'Binding' && r.binding?.decision === 'Approved' && !r.policyNo);
      const pick = type === 'referrals' ? refs : type === 'bindings' ? binds : type === 'uploads' ? ups : [...refs, ...binds, ...ups];
      return this.wait(pick);
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async referralDecision(token: string, no: string, input: { decision: 'Approved' | 'Approved with loading' | 'Declined'; loadingPct?: number; reason: string }) {
    try {
      const u = this.user(token);
      const r = this.find(u, no);
      if (r.status !== 'Referred' || r.referral?.decision) throw new ApiError('ALREADY_SUBMITTED', 'This referral has already been decided.');
      const pct = input.decision === 'Approved with loading' ? input.loadingPct ?? 0 : undefined;
      const revisedPremium = pct ? r2(r.quote.final * (1 + pct / 100)) : undefined;
      r.referral = { ...r.referral!, decision: input.decision, loadingPct: pct, revisedPremium, reason: input.reason, decidedBy: u.name, decidedAt: new Date().toISOString() };
      r.status = input.decision === 'Declined' ? 'Declined' : r.consent.result === 'Verified' ? 'Binding' : 'Awaiting consent';
      r.timeline.push({ key: 'referral-decided', label: `Underwriter: ${input.decision}`, at: new Date().toISOString(), by: u.name, detail: input.reason });
      this.audit(u, 'Referral decision', no, input.decision);
      return this.wait({ status: r.status, revisedPremium });
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async binding(token: string, no: string, input: { decision: 'approve' | 'reject'; coverStart: string; note?: string }) {
    try {
      const u = this.user(token);
      const r = this.find(u, no);
      if (r.status !== 'Binding' || r.binding) throw new ApiError('ALREADY_SUBMITTED', 'This binding has already been decided.');
      const approve = input.decision === 'approve';
      r.binding = { decision: approve ? 'Approved' : 'Rejected', coverStart: input.coverStart, note: input.note, by: u.name, at: new Date().toISOString() };
      if (!approve) r.status = 'Declined';
      r.timeline.push({ key: 'binding', label: approve ? `Bound by ${r.quote.insurerName}` : 'Binding declined', at: r.binding.at, by: u.name, detail: approve ? `Cover from ${input.coverStart}` : input.note });
      this.audit(u, approve ? 'Approved binding' : 'Declined binding', no, approve ? `Cover from ${input.coverStart}` : input.note ?? '');
      return this.wait({ status: r.status });
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async uploadPolicy(token: string, no: string, input: { policyNo: string; startDate: string; endDate: string; policyPdf?: File; card?: File; qr?: File }) {
    try {
      const u = this.user(token);
      const r = this.find(u, no);
      if (r.status !== 'Binding' || r.binding?.decision !== 'Approved') throw new ApiError('NOT_READY', 'Approve binding before uploading the policy.');
      const fields: Record<string, string> = {};
      if (!input.policyNo.trim()) fields.policyNo = 'Enter the policy number.';
      if (!input.startDate) fields.startDate = 'Enter the start date.';
      if (!input.endDate || input.endDate <= input.startDate) fields.endDate = 'Must be after the start date';
      if (!input.policyPdf) fields.policyPdf = 'Attach the policy PDF.';
      if (Object.keys(fields).length) throw new ApiError('VALIDATION', 'Check the highlighted fields.', { fields });
      const at = new Date().toISOString();
      const docs = ([['policy', input.policyPdf], ['card', input.card], ['qr', input.qr]] as const)
        .filter(([, f]) => f)
        .map(([kind, f]) => ({ kind, name: f!.name, size: f!.size, url: '#', uploadedAt: at, uploadedBy: r.quote.insurerName }));
      r.policyNo = input.policyNo.trim();
      r.status = 'Policy issued';
      r.documents.push(...docs);
      r.timeline.push({ key: 'issued', label: 'Policy issued', at, by: u.name, detail: `Policy ${r.policyNo}` });
      this.policies.unshift(this.policyOf(r, input.startDate, input.endDate, at, u.name));
      this.audit(u, 'Uploaded policy', no, `Policy ${r.policyNo} · ${docs.length} files`);
      return this.wait({ status: r.status, policyNo: r.policyNo });
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  private policyOf(r: GatewayRequest, startDate: string, endDate: string, at: string, by: string): Policy {
    const due = new Date(`${startDate}T00:00:00Z`);
    due.setUTCMonth(due.getUTCMonth() + 1);
    return {
      policyNo: r.policyNo!, requestNo: r.requestNo, insurerCode: r.quote.insurerCode, insurerName: r.quote.insurerName, partnerCode: r.partnerCode, partnerName: r.partnerName, branch: r.branch,
      customerName: r.customer.name, vehicle: `${r.vehicle.make} ${r.vehicle.model}`, registrationNo: r.vehicle.registrationNo, plan: r.quote.planName, planCode: r.quote.plan,
      premium: r.referral?.revisedPremium ?? r.quote.final, sumInsured: r.quote.sumInsured, excess: r.quote.excess, addOns: r.quote.addOns.map((a) => a.name),
      startDate, endDate, paymentStatus: 'Payment pending', paymentDue: due.toISOString().slice(0, 10), documents: r.documents.filter((d) => d.kind !== 'other'), issuedAt: at, issuedBy: by,
    };
  }

  async listPolicies(token: string) {
    try {
      const u = this.user(token);
      return this.wait(this.policies.filter((p) => this.visible(u, p)));
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async getPolicy(token: string, no: string) {
    try {
      const u = this.user(token);
      const p = this.policies.find((x) => x.policyNo === no);
      if (!p || !this.visible(u, p)) throw new ApiError('LINK_INVALID', 'Policy not found.');
      return this.wait(p);
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  private asib(token: string) {
    const u = this.user(token);
    if (u.role !== 'asib') throw new ApiError('NOT_AUTHORISED', 'ASIB only.');
    return u;
  }

  async asibOverview(token: string) {
    try {
      this.asib(token);
      const all = this.requests;
      const count = (s: RequestStatus) => all.filter((r) => r.status === s).length;
      const open = all.filter((r) => !['Policy issued', 'Declined', 'Expired'].includes(r.status));
      return this.wait({
        openSubmissions: open.length,
        olderThan24h: open.filter((r) => Date.now() - new Date(r.createdAt).getTime() > 86_400_000).length,
        quotesToday: all.filter((r) => r.createdAt.slice(0, 10) === new Date().toISOString().slice(0, 10)).length,
        policiesIssued: this.policies.length,
        pipeline: {
          quoting: { count: count('Quoting'), note: 'Across 2 partners' },
          referred: { count: count('Referred'), note: `${count('Referred')} with insurer underwriters` },
          awaitingConsent: { count: count('Awaiting consent'), note: '0 over 24 hours' },
          binding: { count: count('Binding'), note: 'Waiting for insurers' },
        },
        attention: open.slice(0, 5),
      });
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async asibQueue(token: string) {
    try {
      this.asib(token);
      return this.wait(this.requests.map((r) => ({ ...r, pathway: this.insurers.find((i) => i.code === r.quote.insurerCode)?.pricingMethod ?? 'Macro' })));
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async listInsurers(token: string) {
    try {
      this.asib(token);
      return this.wait(this.insurers.map(({ code, name, active, products, pricingMethod, bindingMethod, pricingVersion, acceptReferrals, referralHours, quoteApiUrl }) => ({ code, name, active, products, pricingMethod, bindingMethod, pricingVersion, acceptReferrals, referralHours, quoteApiUrl })));
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async updateInsurer(token: string, code: string, patch: Partial<InsurerSettings>) {
    try {
      const u = this.asib(token);
      const ins = this.insurers.find((i) => i.code === code);
      if (!ins) throw new ApiError('LINK_INVALID', 'Insurer not found.');
      Object.assign(ins, patch);
      this.audit(u, 'Updated insurer settings', ins.name, `Pricing ${ins.pricingMethod} · binding ${ins.bindingMethod}`);
      const { compPoints: _c, fee: _f, excess: _e, exclusions: _x, ...settings } = ins;
      return this.wait(settings);
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async listAudit(token: string) {
    try {
      this.asib(token);
      return this.wait(this.auditLog);
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async listPricingVersions(token: string) {
    try {
      this.asib(token);
      return this.wait(this.versions);
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async uploadPricingVersion(token: string, input: { insurerCode: string; version: string; compPoints?: number; policyFee?: number; file: File }) {
    try {
      const u = this.asib(token);
      const ins = this.insurers.find((i) => i.code === input.insurerCode);
      if (!ins) throw new ApiError('VALIDATION', 'Choose an insurer.', { fields: { insurerCode: 'Choose an insurer.' } });
      const change = input.compPoints ? `${input.compPoints > 0 ? '+' : ''}${Math.round((input.compPoints / (2.5 + ins.compPoints)) * 1000) / 10}% for Private Car, Comprehensive` : 'No change';
      const v: PricingVersion = {
        id: `v-${this.versions.length + 1}`, insurerCode: ins.code, insurerName: ins.name, version: input.version, fileName: input.file.name,
        uploadedBy: { userCode: u.userCode, name: u.name }, uploadedAt: new Date().toISOString(),
        test: { passed: 12, failed: 0, total: 12, largestChange: change }, status: 'Testing',
      };
      this.versions.unshift(v);
      this.audit(u, 'Uploaded pricing macro', `${ins.name} ${v.version}`, `${v.fileName} · 12 of 12 passed`);
      return this.wait(v);
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async approvePricingVersion(token: string, id: string, input: { decision: 'approve' | 'reject'; comment?: string }) {
    try {
      const u = this.asib(token);
      const v = this.versions.find((x) => x.id === id);
      if (!v) throw new ApiError('LINK_INVALID', 'Pricing version not found.');
      if (v.uploadedBy.userCode === u.userCode) throw new ApiError('NOT_AUTHORISED', 'The approver must be a different person from the uploader.');
      if (v.status !== 'Testing') throw new ApiError('ALREADY_SUBMITTED', 'This version has already been decided.');
      if (input.decision === 'approve') {
        this.versions.filter((o) => o.insurerCode === v.insurerCode && o.status === 'Live').forEach((o) => (o.status = 'Retired'));
        const ins = this.insurers.find((i) => i.code === v.insurerCode);
        if (ins) ins.pricingVersion = v.version;
      }
      v.status = input.decision === 'approve' ? 'Live' : 'Rejected';
      v.approvedBy = { userCode: u.userCode, name: u.name };
      v.approvedAt = new Date().toISOString();
      this.audit(u, input.decision === 'approve' ? 'Approved pricing version' : 'Rejected pricing version', `${v.insurerName} ${v.version}`, input.comment ?? '');
      return this.wait(v);
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  /** Demo records so every workspace has something to show in mock mode. */
  private seed() {
    const partner = USERS['FU-01'];
    const kandy = USERS['FU-02'];
    const hours = (h: number) => new Date(Date.now() - h * 3600_000);
    const base: QuoteInput = { policyType: 'Individual', category: 'Motor car', make: 'Toyota', model: 'Aqua', year: 2019, value: 8_500_000, driverAge: 34, usage: 'Private', claimsLast3Years: 0, addOns: ['SRCC', 'TERR'], prequal: [true, true, true, true, true] };
    const rows: [MockUser, Partial<QuoteInput>, string, string, string, string, PlanCode, number, RequestStatus][] = [
      [partner, { make: 'Toyota', model: 'Premio', year: 2020, value: 9_200_000 }, 'Fathima Rizwan', '199578001234', '0712209845', 'INSA', 'COMP', 72, 'Policy issued'],
      [partner, { make: 'Nissan', model: 'Leaf', year: 2017, value: 4_800_000 }, 'Ishara Gunawardena', '887654321V', '0773312456', 'INSA', 'COMP', 20, 'Binding'],
      [partner, { make: 'Honda', model: 'Grace', year: 2019, value: 6_200_000, addOns: ['SRCC', 'FLOOD', 'WIND'] }, 'Nuwan Jayawardena', '199034500987', '0714410221', 'INSA', 'COMP', 26, 'Binding'],
      [partner, { make: 'Suzuki', model: 'Wagon R', year: 2018, value: 4_200_000, driverAge: 23, addOns: [] }, 'Malini Rajapaksa', '200354812690', '0765550123', 'INSA', 'COMP', 1, 'Referred'],
      [partner, { make: 'Toyota', model: 'Aqua', year: 2019, value: 8_500_000 }, 'Kasun Perera', '199012345678', '0774567123', 'INSB', 'COMP', 0.5, 'Awaiting consent'],
      [kandy, { make: 'Toyota', model: 'Axio', year: 2016, value: 5_100_000, addOns: [] }, 'Sanduni Peiris', '199265401234', '0712345111', 'INSC', 'TPFT', 30, 'Awaiting consent'],
    ];
    for (const [u, over, name, nic, mobile, ins, plan, ago, status] of rows) {
      const q = { ...base, ...over } as QuoteInput;
      const insurer = this.insurers.find((i) => i.code === ins)!;
      const quote = mockRate(q, insurer, plan, today());
      this.create(u, q, { name, nic, mobile, address: 'Colombo', email: '' }, { registrationNo: `CA${String(ago).replace('.', '')}-4521`, chassisNo: 'NHP10-6789012', engineNo: '1NZ-X123456' }, { reference: 'LF/C02/2026/00418' }, quote, 'Yes', undefined, hours(ago));
      const r = this.requests[0];
      r.status = status;
      if (status !== 'Awaiting consent' && status !== 'Referred') {
        r.consent = { ...r.consent, rounds: 1, result: 'Verified', verifiedAt: hours(ago - 0.2).toISOString(), sentAt: hours(ago - 0.1).toISOString() };
        r.timeline.push({ key: 'consent-verified', label: 'Customer consent verified', at: r.consent.verifiedAt!, by: u.name });
      }
      if (name === 'Ishara Gunawardena' || status === 'Policy issued') {
        r.binding = { decision: 'Approved', coverStart: today(), by: 'Dilani Wickramasinghe', at: hours(ago - 1).toISOString() };
        r.timeline.push({ key: 'binding', label: 'Bound by Insurer A', at: r.binding.at, by: 'Dilani Wickramasinghe' });
      }
      if (status === 'Policy issued') {
        r.policyNo = 'A/MV/26/004498';
        r.documents.push({ kind: 'policy', name: 'Policy_schedule_A-MV-26-004498.pdf', size: 1_200_000, url: '#', uploadedAt: hours(ago - 2).toISOString(), uploadedBy: 'Insurer A' });
        this.policies.unshift(this.policyOf(r, today(), `${Number(today().slice(0, 4)) + 1}${today().slice(4)}`, hours(ago - 2).toISOString(), 'Dilani Wickramasinghe'));
      }
    }
    this.auditLog = this.auditLog.slice(0, 6);
  }
}
