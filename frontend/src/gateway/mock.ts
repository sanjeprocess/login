import { ApiError } from '../api/types';
import type {
  AddOnCode,
  AddOnPrice,
  AuditEntry,
  CoverNote,
  DashboardPeriod,
  DocumentKey,
  DocumentsStatus,
  GatewayRequest,
  IbgApi,
  InsurerSettings,
  PlanCode,
  Policy,
  PolicyUpdateInput,
  PricingVersion,
  Quote,
  QuoteInput,
  RequestStatus,
} from './types';
import { DOCUMENT_ROWS, PENDING_STATUSES } from './types';

/*
 * In-browser gateway for mock mode and tests. Its illustrative rating is local to the demo;
 * backend quotes use the insurer's uploaded workbook.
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
  SRCC: ['Riot / SRCC', 0.05, 0],
  TERR: ['Terrorism', 0.025, 0],
  FLOOD: ['Flood', 0.1, 0],
  PA: ['Personal Accident', 0, 1500],
  WIND: ['Windscreen', 0, 1000],
  TOW: ['Towing charges', 0, 500],
};
const PLAN_NAMES: Record<PlanCode, string> = { COMP: 'Comprehensive', TPFT: 'Third Party Fire & Theft', TP: 'Third Party' };

interface MockInsurer extends InsurerSettings {
  compPoints: number;
  fee: number;
  commissionPct: number;
  excess: Record<PlanCode, number>;
  coverage: Record<PlanCode, string[]>;
  exclusions: Record<PlanCode, string[]>;
}

const tpEx = ['Any damage to own vehicle', 'Driver injury'];
const TP_COVER = ['Third-party injury and death', 'Third-party property damage', 'Legal liability as required by law'];
const TPFT_COVER = ['Fire damage to your vehicle', 'Theft of your vehicle', 'Third-party injury and property damage'];
const COVERAGE: Record<string, Record<PlanCode, string[]>> = {
  'INS-A': { COMP: ['Accidental damage to your vehicle', 'Fire and theft', 'Third-party injury and property damage', 'Free towing up to 50 km', 'Island-wide claims at any authorised garage'], TPFT: TPFT_COVER, TP: TP_COVER },
  'INS-B': { COMP: ['Accidental damage to your vehicle', 'Fire and theft', 'Third-party injury and property damage', 'Natural perils except flood', '24-hour accident hotline'], TPFT: [...TPFT_COVER, 'Towing after theft recovery'], TP: TP_COVER },
  'INS-C': { COMP: ['Accidental damage to your vehicle', 'Fire and theft', 'Third-party injury and property damage', 'Free towing up to 50 km'], TPFT: TPFT_COVER, TP: TP_COVER },
};
const INSURERS: MockInsurer[] = [
  { code: 'INS-A', name: 'Fairfirst Insurance', active: true, products: 'Motor, Travel, Fire', pricingMethod: 'Macro', bindingMethod: 'Portal', pricingVersion: 'INS-A-v1', acceptReferrals: true, referralHours: 4, quoteApiUrl: '', compPoints: 0, fee: 500, commissionPct: 10, coverage: COVERAGE['INS-A'], excess: { COMP: 30000, TPFT: 15000, TP: 0 }, exclusions: { COMP: ['Racing, rallies and speed tests', 'Unlicensed drivers'], TPFT: ['Accidental damage to own vehicle', 'Fire from electrical fault'], TP: tpEx } },
  { code: 'INS-B', name: 'Orient Insurance', active: true, products: 'Motor, Personal Accident', pricingMethod: 'Macro', bindingMethod: 'Portal', pricingVersion: 'INS-B-v1', acceptReferrals: true, referralHours: 4, quoteApiUrl: '', compPoints: 0.2, fee: 750, commissionPct: 12.5, coverage: COVERAGE['INS-B'], excess: { COMP: 25000, TPFT: 20000, TP: 0 }, exclusions: { COMP: ['Driving under the influence', 'Wear, tear and mechanical breakdown'], TPFT: ['Accidental damage to own vehicle', 'Partial theft'], TP: tpEx } },
  { code: 'INS-C', name: 'HNB General Insurance', active: true, products: 'Motor, Fire, Travel', pricingMethod: 'Macro', bindingMethod: 'Portal', pricingVersion: 'INS-C-v1', acceptReferrals: true, referralHours: 4, quoteApiUrl: '', compPoints: -0.1, fee: 600, commissionPct: 9, coverage: COVERAGE['INS-C'], excess: { COMP: 40000, TPFT: 20000, TP: 0 }, exclusions: { COMP: ['Hybrid battery older than 8 years', 'Driving outside Sri Lanka'], TPFT: ['Accidental damage to own vehicle', 'Theft of accessories only'], TP: [] } },
];

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const PREQ = ['The driver holds a valid driving licence', 'The vehicle is used only as stated, not for hire', 'The vehicle is 15 years old or less', 'All drivers are 25 or older', 'No claims in the last 3 years'];

/** The pricing test set as the mock shows it (labels as the backend writes them). */
const TEST_QUOTE: QuoteInput = { policyType: 'Individual', category: 'Motor car', make: 'Toyota', model: 'Aqua', year: 2019, value: 8_000_000, driverAge: 34, usage: 'Private', claimsLast3Years: 0, addOns: ['SRCC', 'TERR', 'PA'], prequal: [true, true, true, true, true] };
const PRICING_CASES: [string, Partial<QuoteInput>, PlanCode][] = [
  ['Private Car COMP 2019, LKR 8.0M', {}, 'COMP'],
  ['Private Car COMP 2008, LKR 8.0M', { year: 2008, driverAge: 22, claimsLast3Years: 2, addOns: [] }, 'COMP'],
  ['Private Car COMP 2025, LKR 0.5M', { year: 2025, value: 450_000, addOns: ['SRCC', 'FLOOD'] }, 'COMP'],
  ['Private Car TPFT 2022, LKR 1.2M', { year: 2022, value: 1_200_000, addOns: [] }, 'TPFT'],
  ['Private Car TP 2019, LKR 2.8M', { value: 2_800_000, addOns: [] }, 'TP'],
  ['SUV / Jeep COMP 2017, LKR 3.9M', { category: 'SUV / Jeep', year: 2017, value: 3_900_000, addOns: [] }, 'COMP'],
  ['Private Car TPFT 2014, LKR 6.5M', { year: 2014, value: 6_500_000, addOns: ['SRCC', 'FLOOD'] }, 'TPFT'],
  ['Private Car TP 2012, LKR 8.0M', { year: 2012, addOns: [] }, 'TP'],
  ['Private Car COMP 2009, LKR 11.5M', { year: 2009, value: 11_500_000, addOns: ['SRCC', 'FLOOD'] }, 'COMP'],
  ['Private Car TPFT 2023, LKR 18.0M', { year: 2023, value: 18_000_000, usage: 'Hiring', addOns: [] }, 'TPFT'],
  ['Private Car TP 2020, LKR 26.0M', { year: 2020, value: 26_000_000, addOns: ['SRCC', 'FLOOD'] }, 'TP'],
  ['Private Car COMP 2015, LKR 30.0M', { year: 2015, value: 30_000_000, addOns: [] }, 'COMP'],
];

export function mockRate(q: QuoteInput, ins: MockInsurer, plan: PlanCode, quoteDate: string): Quote {
  const [comp, tpft, tp, min] = CAT[q.category] ?? CAT['Motor car'];
  const age = Math.max(0, Number(quoteDate.slice(0, 4)) - q.year);
  const base = plan === 'COMP' ? r2((q.value * (comp + ins.compPoints)) / 100) : plan === 'TPFT' ? r2((q.value * tpft) / 100 + tp) : tp;
  const isTP = plan === 'TP';
  const loadings = {
    // Hiring and Rent rate as the workbook's Commercial usage.
    commercialUse: q.usage !== 'Private' ? r2(base * 0.15) : 0,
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
    coverage: ins.coverage[plan], exclusions: ins.exclusions[plan], referral: { refer: reasons.length > 0, reasons }, validUntil: `${quoteDate}T23:59:59+05:30`,
    pricingVersion: ins.pricingVersion, pricingMethod: 'Macro',
  };
}

/** Mean minutes from request to cover note, for requests that have one (null when none do). */
export function turnaroundMinutes(rows: Pick<GatewayRequest, 'createdAt' | 'coverNote'>[]): number | null {
  const spans = rows.filter((r) => r.coverNote).map((r) => (new Date(r.coverNote!.at).getTime() - new Date(r.createdAt).getTime()) / 60_000).filter((m) => m >= 0);
  return spans.length ? Math.round((spans.reduce((s, m) => s + m, 0) / spans.length) * 10) / 10 : null;
}
/** "5 min" up to 90 minutes, then hours. */
export const turnaroundLabel = (m: number | null) => (m === null ? '—' : m <= 90 ? `${Math.round(m)} min` : `${Math.round((m / 60) * 10) / 10} hours`);

const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

interface MockUser { userCode: string; name: string; role: 'finance' | 'insurer' | 'asib'; partnerCode?: string; partnerName?: string; branch?: string; epfNo?: string; allBranches?: boolean; insurerCode?: string }
const USERS: Record<string, MockUser> = {
  'FU-01': { userCode: 'FU-01', name: 'Nadeesha Fernando', role: 'finance', partnerCode: 'FP-01', partnerName: 'Bank of Ceylon', branch: 'Colombo 02', epfNo: 'BOC-10482' },
  'FU-02': { userCode: 'FU-02', name: 'Kamal Wijeratne', role: 'finance', partnerCode: 'FP-01', partnerName: 'Bank of Ceylon', branch: 'Kandy City', epfNo: 'BOC-11307' },
  // Bank of Ceylon management: every branch, dashboard and policies only.
  'FU-03': { userCode: 'FU-03', name: 'Chaminda Rathnayake', role: 'finance', partnerCode: 'FP-01', partnerName: 'Bank of Ceylon', branch: 'Head office', epfNo: 'BOC-04415', allBranches: true },
  'IU-01': { userCode: 'IU-01', name: 'Dilani Wickramasinghe', role: 'insurer', insurerCode: 'INS-A' },
  'IU-02': { userCode: 'IU-02', name: 'Dilan Jayasuriya', role: 'insurer', insurerCode: 'INS-B' },
  'AU-01': { userCode: 'AU-01', name: 'Shehani Wickramasinghe', role: 'asib' },
  'AU-02': { userCode: 'AU-02', name: 'Ravindu Kumarasinghe', role: 'asib' },
};

export class MockIbgApi implements IbgApi {
  private requests: GatewayRequest[] = [];
  private policies: Policy[] = [];
  private versions: PricingVersion[] = [];
  /** Rates an uploaded (mock) version brings in when it is approved. */
  private pendingRates = new Map<string, { compPoints: number; fee: number }>();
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
    return r.partnerCode === u.partnerCode && (u.allBranches === true || r.branch === u.branch);
  }

  private refuseManagement(u: MockUser) {
    if (u.allBranches) throw new ApiError('NOT_AUTHORISED', 'Management users cannot create quotes. Ask a branch user to quote.');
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
      this.refuseManagement(this.user(token));
      return this.wait(this.priceAll(input));
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async submit(token: string, input: Parameters<IbgApi['submit']>[1]) {
    try {
      const u = this.user(token);
      if (u.role !== 'finance') throw new ApiError('NOT_AUTHORISED', 'Partners only.');
      this.refuseManagement(u);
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
      requestNo: no, createdAt: iso, updatedAt: iso, createdBy: { userCode: u.userCode, name: u.name, ...(u.epfNo ? { epfNo: u.epfNo } : {}) },
      partnerCode: u.partnerCode ?? '', partnerName: u.partnerName ?? '', branch: u.branch ?? '', product: 'Motor', policyType: q.policyType,
      prequal: q.prequal, driverAge: q.driverAge, claimsLast3Years: q.claimsLast3Years,
      vehicle: { category: q.category, make: q.make, model: q.model, year: q.year, value: q.value, usage: q.usage, ...ids },
      customer, finance, quote: { ...quote, excess: this.insurers.find((i) => i.code === quote.insurerCode)?.excess[quote.plan] ?? 0 }, addOns: quote.addOns.map((a) => a.code), agreement,
      // WF-01 order: a referred request goes to the underwriter first; consent follows an approval.
      status: byCustomer || quote.referral.refer ? 'Referred' : 'Awaiting consent',
      referral: byCustomer || quote.referral.refer
        ? { source: byCustomer ? 'customer' : 'rules', reasons: byCustomer ? ['Customer did not agree to the quotation'] : quote.referral.reasons, disagreement, referredAt: iso, dueBy: new Date(at.getTime() + 4 * 3600_000).toISOString() }
        : undefined,
      consent: { maskedMobile: `+94 ${digits.slice(0, 2)} ••• ${digits.slice(-4)}`, rounds: 0, attemptsLeft: 3 },
      timeline: [
        { key: 'created', label: 'Quote created', at: iso, by: u.name, ...(u.epfNo ? { detail: `EPF ${u.epfNo}` } : {}) },
        { key: 'selected', label: 'Plan selected', at: iso, detail: `${quote.insurerName} · ${quote.planName}` },
        ...(byCustomer || quote.referral.refer ? [{ key: 'referred', label: `Referred to ${quote.insurerName}'s underwriter`, at: iso, detail: byCustomer ? 'Customer did not agree to the quotation' : quote.referral.reasons.join('; ') }] : []),
      ],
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
      // Referrals are decided before consent, so a verified request goes to binding.
      r.status = 'Binding';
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
      const ups = mine.filter((r) => r.status === 'Awaiting policy' && !r.policyNo);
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
      if (r.status === 'Awaiting consent') {
        // The customer consents to the decided premium: a code sent before the decision no longer counts.
        this.codes.delete(no);
        r.consent = { ...r.consent, rounds: 0, attemptsLeft: 3, sentAt: undefined };
      }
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
      r.timeline.push({ key: 'binding', label: approve ? `Bound by ${r.quote.insurerName}` : 'Binding declined', at: r.binding.at, by: u.name, detail: approve ? `Cover from ${input.coverStart}` : input.note });
      this.audit(u, approve ? 'Approved binding' : 'Declined binding', no, approve ? `Cover from ${input.coverStart}` : input.note ?? '');
      if (!approve) {
        r.status = 'Declined';
        return this.wait({ status: r.status });
      }
      this.issueCoverNote(r, r.binding.at);
      return this.wait({ status: r.status, coverNote: r.coverNote });
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async uploadPolicy(token: string, no: string, input: { policyNo: string; startDate: string; endDate: string; policyPdf?: File; card?: File; qr?: File }) {
    try {
      const u = this.user(token);
      const r = this.find(u, no);
      if (r.status !== 'Awaiting policy') {
        throw new ApiError('NOT_READY', r.status === 'Documents pending' ? 'ASIB is still collecting the cover-note documents. The policy can be uploaded once all three are received.' : 'Approve binding before uploading the policy.');
      }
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
      premium: r.referral?.revisedPremium ?? r.quote.final, sumInsured: r.quote.sumInsured, excess: r.quote.excess ?? 0, addOns: r.quote.addOns.map((a) => a.name),
      startDate, endDate, paymentStatus: 'Payment pending', paymentDue: due.toISOString().slice(0, 10), documents: r.documents.filter((d) => d.kind !== 'other'), issuedAt: at, issuedBy: by,
      policyStatus: 'Active', lastUpdatedAt: at, lastUpdatedBy: by, updateSource: 'Issued', history: [],
    };
  }

  /** Past its end date (and not cancelled): read as Expired, as the backend does. */
  private withExpiry(p: Policy): Policy {
    return p.policyStatus !== 'Cancelled' && p.endDate < today() ? { ...p, policyStatus: 'Expired' } : p;
  }

  /** Same rules as POST /api/insurer/policies/:policyNo/update. */
  async updatePolicy(token: string, no: string, input: PolicyUpdateInput) {
    try {
      const u = this.user(token);
      if (u.role !== 'insurer') throw new ApiError('NOT_AUTHORISED', 'Only the insurer can update its policies.');
      const stored = this.policies.find((x) => x.policyNo === no);
      if (!stored || !this.visible(u, stored)) throw new ApiError('LINK_INVALID', 'Policy not found.');
      const p = this.withExpiry(stored);
      if (p.policyStatus === 'Cancelled') throw new ApiError('ALREADY_SUBMITTED', 'This policy has been cancelled and cannot be changed.');
      const fields: Record<string, string> = {};
      if (!input.note.trim()) fields.note = 'Describe the change.';
      if (input.change === 'Renewal') {
        if (!input.startDate) fields.startDate = 'Enter the renewed start date.';
        if (!input.endDate) fields.endDate = 'Enter the renewed end date.';
        if (input.startDate && input.startDate <= p.startDate) fields.startDate = 'The renewal must start after the current start date.';
      }
      if (input.change === 'Cancellation' && (input.startDate || input.endDate || input.premium !== undefined)) fields.change = 'A cancellation takes only a note and an optional document.';
      if (input.premium !== undefined && !(Number.isFinite(input.premium) && input.premium > 0)) fields.premium = 'Enter a premium above zero.';
      const startDate = input.startDate || p.startDate;
      const endDate = input.endDate || p.endDate;
      if (!fields.startDate && !fields.endDate && endDate <= startDate) fields.endDate = 'Must be after the start date';
      if (Object.keys(fields).length) throw new ApiError('VALIDATION', 'Check the highlighted fields.', { fields });
      const at = new Date().toISOString();
      const toStatus = input.change === 'Renewal' ? 'Renewed' as const : input.change === 'Endorsement' ? 'Endorsed' as const : 'Cancelled' as const;
      const premium = input.premium ?? p.premium;
      const documentUrl = input.document ? '#' : undefined;
      Object.assign(stored, {
        startDate, endDate, premium, policyStatus: toStatus, lastUpdatedAt: at, lastUpdatedBy: u.name, updateSource: 'Portal',
        history: [...stored.history, { at, by: u.name, source: 'Portal', change: input.change, fromStatus: p.policyStatus, toStatus, startDate, endDate, premium, note: input.note.trim(), ...(documentUrl ? { documentUrl } : {}) }],
        documents: input.document ? [...stored.documents, { kind: 'other', name: `${input.change} · ${input.document.name}`, size: input.document.size, url: '#', uploadedAt: at, uploadedBy: stored.insurerName }] : stored.documents,
      } satisfies Partial<Policy>);
      this.audit(u, `Policy ${input.change.toLowerCase()}`, no, input.note.trim());
      return this.wait(clone(stored));
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async listPolicies(token: string) {
    try {
      const u = this.user(token);
      return this.wait(this.policies.filter((p) => this.visible(u, p)).map((p) => this.withExpiry(p)));
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async getPolicy(token: string, no: string) {
    try {
      const u = this.user(token);
      const p = this.policies.find((x) => x.policyNo === no);
      if (!p || !this.visible(u, p)) throw new ApiError('LINK_INVALID', 'Policy not found.');
      return this.wait(this.withExpiry(p));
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
      const finance = Object.values(USERS).filter((x) => x.role === 'finance');
      const branches = new Set(finance.map((x) => `${x.partnerCode} ${x.branch}`)).size;
      const partners = new Set(finance.map((x) => x.partnerCode)).size;
      const minutes = turnaroundMinutes(all);
      return this.wait({
        branches: { count: branches, note: `Across ${partners} partner${partners === 1 ? '' : 's'}` },
        averageTurnaround: { minutes, label: turnaroundLabel(minutes), note: `Request to cover note · ${all.filter((r) => r.coverNote).length} cover notes` },
        openSubmissions: open.length,
        olderThan24h: open.filter((r) => Date.now() - new Date(r.createdAt).getTime() > 86_400_000).length,
        quotesToday: all.filter((r) => r.createdAt.slice(0, 10) === new Date().toISOString().slice(0, 10)).length,
        policiesIssued: this.policies.length,
        pipeline: {
          quoting: { count: count('Quoting'), note: 'Across 2 partners' },
          referred: { count: count('Referred'), note: `${count('Referred')} with insurer underwriters` },
          awaitingConsent: { count: count('Awaiting consent'), note: '0 over 24 hours' },
          binding: { count: count('Binding'), note: 'Waiting for insurers' },
          documentsPending: { count: count('Documents pending'), note: 'ASIB collecting documents' },
          awaitingPolicy: { count: count('Awaiting policy'), note: 'Waiting for insurers to issue' },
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

  private issueCoverNote(r: GatewayRequest, at: string) {
    r.coverNote = { no: `CN-${r.requestNo}`, url: '#cover-note', at } satisfies CoverNote;
    r.documentsStatus = { photos: 'Pending', valuation: 'Pending', proposal: 'Pending' };
    r.status = 'Documents pending';
    r.updatedAt = at;
    r.timeline.push({ key: 'cover-note', label: 'Cover note issued', at, by: 'System', detail: `${r.coverNote.no} · valid 30 days` });
  }

  private setDocuments(r: GatewayRequest, by: string, patch: Partial<Record<DocumentKey, boolean>>, at = new Date().toISOString()) {
    const docs: DocumentsStatus = { ...(r.documentsStatus ?? { photos: 'Pending', valuation: 'Pending', proposal: 'Pending' }), updatedBy: by, updatedAt: at };
    const changes: string[] = [];
    for (const [key, label] of DOCUMENT_ROWS) {
      if (patch[key] === undefined) continue;
      const next = patch[key] ? 'Received' : 'Pending';
      if (docs[key] === next) continue;
      docs[key] = next;
      changes.push(`${label} ${next === 'Received' ? 'received' : 'marked pending'}`);
      r.timeline.push({ key: `doc-${key}`, label: next === 'Received' ? `${label} received` : `${label} marked pending`, at, by });
    }
    r.documentsStatus = docs;
    r.updatedAt = at;
    if (DOCUMENT_ROWS.every(([k]) => docs[k] === 'Received')) {
      r.status = 'Awaiting policy';
      r.timeline.push({ key: 'docs-complete', label: 'Documents complete', at, by, detail: `Waiting for ${r.quote.insurerName} to issue the policy` });
    }
    return changes;
  }

  async updateDocuments(token: string, no: string, patch: Partial<Record<DocumentKey, boolean>>) {
    try {
      const u = this.asib(token);
      const r = this.find(u, no);
      if (r.status !== 'Documents pending') throw new ApiError('NOT_READY', 'Documents can be updated only while the request is Documents pending.');
      const changes = this.setDocuments(r, u.name, patch);
      this.audit(u, 'Updated documents', no, changes.join('; ') || 'No change');
      return this.wait({ status: r.status, documentsStatus: r.documentsStatus! });
    } catch (e) {
      return this.fail(e as ApiError);
    }
  }

  async partnerDashboard(token: string, period: DashboardPeriod) {
    try {
      const u = this.user(token);
      if (u.role !== 'finance') throw new ApiError('NOT_AUTHORISED', 'Partners only.');
      const requests = this.requests.filter((r) => this.visible(u, this.reqOwner(r)));
      const policies = this.policies.filter((p) => this.visible(u, p));
      const pct = new Map(this.insurers.map((i) => [i.code, i.commissionPct]));
      const byNo = new Map(this.requests.map((r) => [r.requestNo, r]));
      // Net premium (before policy fee and taxes), scaled when a referral loading revised the premium.
      const netOf = (p: Policy) => {
        const r = byNo.get(p.requestNo);
        if (!r || !(r.quote.net > 0) || !(r.quote.final > 0)) return p.premium;
        return r.referral?.revisedPremium ? (r.quote.net * r.referral.revisedPremium) / r.quote.final : r.quote.net;
      };
      const commission = (p: Policy) => r2((netOf(p) * (pct.get(p.insurerCode) ?? 0)) / 100);
      const today = new Date();
      const y = today.getFullYear();
      const start = period === 'year' ? new Date(y, 0, 1) : period === 'month' ? new Date(y, today.getMonth(), 1) : new Date(y, Math.floor(today.getMonth() / 3) * 3, 1);
      const inPeriod = (iso?: string) => Boolean(iso) && new Date(iso!).getTime() >= start.getTime();
      const issued = policies.filter((p) => inPeriod(p.issuedAt));
      const pending = requests.filter((r) => PENDING_STATUSES.includes(r.status));
      const covered = requests.filter((r) => inPeriod(r.coverNote?.at));
      const minutes = turnaroundMinutes(covered);
      const premiumEarned = r2(issued.reduce((s, p) => s + p.premium, 0));
      const monthly = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, issued: 0, premium: 0, commission: 0 }));
      policies.filter((p) => new Date(p.issuedAt).getFullYear() === y).forEach((p) => {
        const m = monthly[new Date(p.issuedAt).getMonth()];
        m.issued += 1;
        m.premium = r2(m.premium + p.premium);
        m.commission = r2(m.commission + commission(p));
      });
      const names = [...new Set([...requests.map((r) => r.branch), ...policies.map((p) => p.branch)])].filter(Boolean).sort();
      const iso = (d: Date) => d.toISOString().slice(0, 10);
      const due = (p: Policy) => p.paymentStatus === 'Paid' ? 'Paid' as const : p.paymentStatus === 'Overdue' || p.paymentDue < iso(today) ? 'Overdue' as const : 'Payment pending' as const;
      return this.wait({
        period, from: iso(start), to: iso(today),
        scope: { partnerCode: u.partnerCode ?? '', branch: u.branch ?? '', allBranches: u.allBranches === true },
        kpis: {
          policiesCompleted: issued.length,
          policiesPending: pending.length,
          commissionEarned: r2(issued.reduce((s, p) => s + commission(p), 0)),
          premiumEarned,
          averageTurnaround: { minutes, label: turnaroundLabel(minutes), count: covered.length },
        },
        monthly,
        branches: names.map((branch) => {
          const mine = issued.filter((p) => p.branch === branch);
          return { branch, requests: requests.filter((r) => r.branch === branch && inPeriod(r.createdAt)).length, pending: pending.filter((r) => r.branch === branch).length, issued: mine.length, premium: r2(mine.reduce((s, p) => s + p.premium, 0)), commission: r2(mine.reduce((s, p) => s + commission(p), 0)) };
        }),
        insurers: this.insurers.map((ins) => {
          const mine = issued.filter((p) => p.insurerCode === ins.code);
          const premium = r2(mine.reduce((s, p) => s + p.premium, 0));
          return { insurerCode: ins.code, insurerName: ins.name, issued: mine.length, premium, commission: r2(mine.reduce((s, p) => s + commission(p), 0)), sharePct: premiumEarned ? Math.round((premium / premiumEarned) * 1000) / 10 : 0 };
        }).sort((a, b) => b.premium - a.premium),
        collection: (['Paid', 'Payment pending', 'Overdue'] as const).map((status) => {
          const mine = issued.filter((p) => due(p) === status);
          return { status, count: mine.length, premium: r2(mine.reduce((s, p) => s + p.premium, 0)) };
        }),
        renewals: policies
          .map((p) => ({ p, daysLeft: Math.ceil((new Date(`${p.endDate}T00:00:00Z`).getTime() - Date.now()) / 86_400_000) }))
          .filter(({ daysLeft }) => daysLeft >= 0 && daysLeft <= 60)
          .sort((a, b) => a.daysLeft - b.daysLeft)
          .map(({ p, daysLeft }) => ({ policyNo: p.policyNo, customerName: p.customerName, vehicle: p.vehicle, insurerName: p.insurerName, branch: p.branch, endDate: p.endDate, premium: p.premium, daysLeft })),
      });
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
      const { compPoints: _c, fee: _f, commissionPct: _p, excess: _e, coverage: _v, exclusions: _x, ...settings } = ins;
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

  /**
   * Mock mode cannot read the workbook: every upload is taken as "comprehensive rates +0.25 points, policy fee
   * LKR 600" (what Fairfirst_Motor_Pricing_2027.01.xlsx changes), tested against the insurer's current rates.
   */
  async uploadPricingVersion(token: string, input: { insurerCode: string; version: string; file: File }) {
    try {
      const u = this.asib(token);
      const ins = this.insurers.find((i) => i.code === input.insurerCode);
      if (!ins) throw new ApiError('VALIDATION', 'Choose an insurer.', { fields: { insurerCode: 'Choose an insurer.' } });
      const next = { ...ins, compPoints: ins.compPoints + 0.25, fee: 600 };
      const cases = PRICING_CASES.map(([label, over, plan]) => {
        const q = { ...TEST_QUOTE, ...over } as QuoteInput;
        const currentFinal = mockRate(q, ins, plan, today()).final;
        const final = mockRate(q, next, plan, today()).final;
        return { name: label, label, final, currentFinal, changePct: Math.round(((final - currentFinal) / currentFinal) * 1000) / 10, refer: false, passed: final > 0 };
      });
      const top = [...cases].filter((c) => c.changePct !== 0).sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct))[0];
      const v: PricingVersion = {
        id: `v-${this.versions.length + 1}`, insurerCode: ins.code, insurerName: ins.name, version: input.version, fileName: input.file.name,
        uploadedBy: { userCode: u.userCode, name: u.name }, uploadedAt: new Date().toISOString(),
        test: { passed: cases.length, failed: 0, total: cases.length, largestChange: top ? `${top.changePct > 0 ? '+' : ''}${top.changePct.toFixed(1)}% on ${top.label}` : 'No price changes', cases }, status: 'Testing',
      };
      this.pendingRates.set(v.id, { compPoints: next.compPoints, fee: next.fee });
      this.versions.unshift(v);
      this.audit(u, 'Uploaded pricing workbook', `${ins.name} ${v.version}`, `${v.fileName} · 12 of 12 passed`);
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
        if (ins) Object.assign(ins, { pricingVersion: v.version }, this.pendingRates.get(v.id) ?? {});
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

  /**
   * Demo records so every workspace has something to show in mock mode, through the round 2 flow:
   * consent, binding (cover note), ASIB documents, then the policy.
   */
  private seed() {
    const partner = USERS['FU-01'];
    const kandy = USERS['FU-02'];
    const hours = (h: number) => new Date(Date.now() - h * 3600_000);
    const day = (h: number) => hours(h).toISOString().slice(0, 10);
    const base: QuoteInput = { policyType: 'Individual', category: 'Motor car', make: 'Toyota', model: 'Aqua', year: 2019, value: 8_500_000, driverAge: 34, usage: 'Private', claimsLast3Years: 0, addOns: ['SRCC', 'TERR'], prequal: [true, true, true, true, true] };
    type Docs = Partial<Record<DocumentKey, boolean>>;
    const rows: [MockUser, Partial<QuoteInput>, string, string, string, string, PlanCode, number, RequestStatus, Docs?, string?][] = [
      [kandy, { make: 'Honda', model: 'Vezel', year: 2018, value: 7_400_000, usage: 'Hiring' }, 'Ruwan Senanayake', '198845612309', '0779001122', 'INS-B', 'COMP', 8_000, 'Policy issued', undefined, 'B/MTR/26/002210'],
      [partner, { make: 'Toyota', model: 'Premio', year: 2020, value: 9_200_000 }, 'Fathima Rizwan', '199578001234', '0712209845', 'INS-A', 'COMP', 72, 'Policy issued', undefined, 'A/MV/26/004498'],
      [partner, { make: 'Mitsubishi', model: 'Montero', year: 2021, value: 21_500_000, category: 'SUV / Jeep' }, 'Dinesh Kumara', '198512304567', '0718800442', 'INS-A', 'COMP', 30, 'Awaiting policy', { photos: true, valuation: true, proposal: true }],
      [partner, { make: 'Nissan', model: 'Leaf', year: 2017, value: 4_800_000 }, 'Ishara Gunawardena', '887654321V', '0773312456', 'INS-A', 'COMP', 20, 'Documents pending', { photos: true }],
      [kandy, { make: 'Suzuki', model: 'Alto', year: 2019, value: 3_100_000, usage: 'Rent', addOns: [] }, 'Tharindu Bandara', '199733400871', '0761234098', 'INS-C', 'TPFT', 10, 'Documents pending', { photos: true, valuation: true }],
      [partner, { make: 'Honda', model: 'Grace', year: 2019, value: 6_200_000, addOns: ['SRCC', 'FLOOD', 'TOW'], usage: 'Hiring' }, 'Nuwan Jayawardena', '199034500987', '0714410221', 'INS-A', 'COMP', 26, 'Binding'],
      [partner, { make: 'Suzuki', model: 'Wagon R', year: 2018, value: 4_200_000, driverAge: 23, addOns: [] }, 'Malini Rajapaksa', '200354812690', '0765550123', 'INS-A', 'COMP', 1, 'Referred'],
      [partner, { make: 'Toyota', model: 'Aqua', year: 2019, value: 8_500_000 }, 'Kasun Perera', '199012345678', '0774567123', 'INS-B', 'COMP', 0.5, 'Awaiting consent'],
      [kandy, { make: 'Toyota', model: 'Axio', year: 2016, value: 5_100_000, addOns: [] }, 'Sanduni Peiris', '199265401234', '0712345111', 'INS-C', 'TPFT', 30, 'Awaiting consent'],
    ];
    for (const [u, over, name, nic, mobile, ins, plan, ago, status, docs, policyNo] of rows) {
      const q = { ...base, ...over } as QuoteInput;
      const insurer = this.insurers.find((i) => i.code === ins)!;
      const quote = mockRate(q, insurer, plan, today());
      this.create(u, q, { name, nic, mobile, address: 'Colombo', email: '' }, { registrationNo: `CA${String(ago).replace('.', '').slice(-4)}-4521`, chassisNo: 'NHP10-6789012', engineNo: '1NZ-X123456' }, { reference: 'LF/C02/2026/00418' }, quote, 'Yes', undefined, hours(ago));
      const r = this.requests[0];
      r.status = status;
      if (status === 'Awaiting consent' || status === 'Referred') continue;
      r.consent = { ...r.consent, rounds: 1, result: 'Verified', verifiedAt: hours(ago - 0.1).toISOString(), sentAt: hours(ago - 0.05).toISOString() };
      r.timeline.push({ key: 'consent-verified', label: 'Customer consent verified', at: r.consent.verifiedAt!, by: u.name });
      if (status === 'Binding') continue;
      // Bound a few minutes after consent: the cover note is issued at once.
      const boundAt = hours(ago - 0.15).toISOString();
      r.binding = { decision: 'Approved', coverStart: day(ago - 0.15), by: ins === 'INS-A' ? 'Dilani Wickramasinghe' : ins === 'INS-B' ? 'Dilan Jayasuriya' : insurer.name, at: boundAt };
      r.timeline.push({ key: 'binding', label: `Bound by ${insurer.name}`, at: boundAt, by: r.binding.by, detail: `Cover from ${r.binding.coverStart}` });
      this.issueCoverNote(r, boundAt);
      const received = docs ?? { photos: true, valuation: true, proposal: true };
      this.setDocuments(r, 'Shehani Wickramasinghe', received, hours(ago - 1).toISOString());
      if (status === 'Policy issued' && policyNo) {
        const at = hours(ago - 2).toISOString();
        r.policyNo = policyNo;
        r.status = 'Policy issued';
        r.documents.push({ kind: 'policy', name: `Policy_schedule_${policyNo.replace(/\//g, '-')}.pdf`, size: 1_200_000, url: '#', uploadedAt: at, uploadedBy: insurer.name });
        r.timeline.push({ key: 'issued', label: 'Policy issued', at, by: r.binding.by, detail: `Policy ${policyNo}` });
        const start = r.binding.coverStart;
        const end = new Date(`${start}T00:00:00Z`);
        end.setUTCFullYear(end.getUTCFullYear() + 1);
        end.setUTCDate(end.getUTCDate() - 1);
        const policy = this.policyOf(r, start, end.toISOString().slice(0, 10), at, r.binding.by);
        if (ago > 1000) {
          policy.paymentStatus = 'Paid';
          // An older policy the insurer has since endorsed on the portal.
          const endorsedAt = hours(ago / 2).toISOString();
          policy.history.push({ at: endorsedAt, by: r.binding.by, source: 'Portal', change: 'Endorsement', fromStatus: 'Active', toStatus: 'Endorsed', startDate: policy.startDate, endDate: policy.endDate, premium: Math.round(policy.premium * 1.04), note: 'Second named driver added', documentUrl: '#' });
          Object.assign(policy, { policyStatus: 'Endorsed', premium: Math.round(policy.premium * 1.04), lastUpdatedAt: endorsedAt, lastUpdatedBy: r.binding.by, updateSource: 'Portal' });
        }
        this.policies.unshift(policy);
      }
    }
    this.auditLog = this.auditLog.slice(0, 6);
  }
}
