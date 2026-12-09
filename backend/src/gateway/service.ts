import crypto from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { ApiError } from '../errors.js';
import { normalizeMobile94 } from '../services/users.js';
import type { PricedQuote, QuoteBreakdown } from './insurers/adapter.js';
import { CoverNoteStore, coverNoteNo, renderCoverNotePdf } from './coverNote.js';
import { InsurerNotConfiguredError } from './insurers/apiAdapter.js';
import type { InsurerRegistry } from './insurers/registry.js';
import { makeInsurerWorkbook, WorkbookEngine, WorkbookPricingError, type CompiledWorkbook } from './insurers/WorkbookEngine.js';
import {
  DESIGN_CATEGORIES,
  sriLankaDate,
  type PlanCode,
  type RatingInput
} from './pricing/motorRating.js';
import type { RowFilter } from './filters.js';
import type { GatewayStore } from './store.js';
import { inScope, policyOwner, requestOwner } from './store.js';
import type {
  Actor,
  AuditRecordType,
  Customer,
  FinanceDetails,
  GatewayRequest,
  Policy,
  PolicyChange,
  PolicyHistoryEntry,
  PolicyStatus,
  PricingTestCase,
  PricingVersion,
  QuoteRequestInput,
  DocumentKey,
  DocumentsStatus,
  RequestStatus,
  Scope,
  StoredDocument,
  VehicleIds
} from './types.js';
import { DOCUMENT_KEYS, DOCUMENT_LABELS } from './types.js';
import { averageTurnaroundMinutes, formatTurnaround } from './turnaround.js';

const PRICING_STORAGE = fileURLToPath(new URL('../../storage/pricing/', import.meta.url));

export const PLANS: PlanCode[] = ['COMP', 'TPFT', 'TP'];
export const PREQUAL_QUESTIONS = [
  'The driver holds a valid driving licence',
  'The vehicle is used only as stated, not for hire',
  'The vehicle is 15 years old or less',
  'All drivers are 25 or older',
  'No claims in the last 3 years'
];
export const CONSENT_WINDOW_MS = 5 * 60 * 1000;
export const CONSENT_ATTEMPTS = 3;
export const CONSENT_ROUNDS = 3;

const ROLE_LABEL = { finance: 'Partner', insurer: 'Insurer', asib: 'ASIB' } as const;

/** ds_audit_log recordType (Request / Quote / Policy / Pricing version / User) from the action. */
export function auditRecordType(action: string): AuditRecordType | undefined {
  const a = action.toLowerCase();
  if (a.includes('pricing')) return 'Pricing version';
  if (a.includes('policy')) return 'Policy';
  if (a === 'created quote') return 'Quote';
  if (a.includes('insurer settings')) return undefined;
  if (a.includes('sign')) return 'User';
  return 'Request';
}

interface FullPriceResult {
  quoteDate: string;
  stopped: boolean;
  stopReasons: string[];
  referReasons: string[];
  quotes: QuoteBreakdown[];
  unavailable: { insurerCode: string; insurerName: string; reason: string }[];
}

/** What the plan tiles get: each quote carries coverage and exclusions, and no excess. */
export interface PriceResult extends Omit<FullPriceResult, 'quotes'> {
  quotes: PricedQuote[];
}

/** A row of the finance users view, as far as the ASIB overview needs it (branch count). */
export interface FinanceUserRow {
  partnerCode: string;
  branch: string;
  active: boolean;
}

export const REFERRAL_TASK = 'Awaiting Referral Decision';
/** WF-01 opens "Awaiting Referral Decision" just after the WF-03 sub-workflow ends. */
export const REFERRAL_TASK_WAIT_MS = 8_000;
export const BINDING_TASK = 'Binding Approval';
export const DOCUMENTS_TASK = 'Awaiting Documents';
export const UPLOAD_TASK = 'Awaiting Policy Upload';

export interface PricingException {
  id: string;
  insurerCode: string;
  insurerName: string;
  pricingVersion: string;
  occurredAt: string;
  status: string;
  message: string;
}

export interface SubmitInput {
  quote: QuoteRequestInput;
  choice: { insurerCode: string; plan: PlanCode };
  customer: Customer;
  vehicle: VehicleIds;
  finance: FinanceDetails;
  agreement: 'Yes' | 'No';
  disagreement?: string;
}

export interface UploadedFile {
  originalName: string;
  size: number;
  url: string;
}

/** "+94 76 ••• 2209": network code and last 4 digits only. */
export function maskMobile(mobile: string): string {
  const d = normalizeMobile94(mobile);
  return `+94 ${d.slice(2, 4)} ••• ${d.slice(-4)}`;
}

/** Inputs the rating needs, from the wizard's answers. */
export function ratingInput(q: QuoteRequestInput, plan: PlanCode, quoteDate: string): RatingInput {
  const category = DESIGN_CATEGORIES[q.category];
  if (!category) throw new ApiError('VALIDATION', 'Choose a vehicle category.', { fields: { category: 'Choose a vehicle category.' } });
  return {
    category,
    plan,
    policyType: q.policyType,
    usage: q.usage,
    yearOfManufacture: q.year,
    vehicleValue: q.value,
    driverAge: q.driverAge,
    claimsLast3Years: q.claimsLast3Years,
    addOns: q.addOns,
    make: q.make,
    model: q.model,
    requestRef: 'QUOTE',
    quoteDate
  };
}

/** Pre-qualification: No to Q1 or Q2 stops the quote; No to Q3–Q5 refers it. */
export function prequalOutcome(answers: boolean[]) {
  const stopReasons = [0, 1].filter((i) => answers[i] === false).map((i) => `"${PREQUAL_QUESTIONS[i]}" was answered No.`);
  const referReasons = [2, 3, 4].filter((i) => answers[i] === false).map((i) => `"${PREQUAL_QUESTIONS[i]}" was answered No.`);
  return { stopped: stopReasons.length > 0, stopReasons, referReasons };
}

interface ConsentCode {
  hash: string;
  salt: string;
  expiresAt: number;
}

const hashCode = (salt: string, code: string) => crypto.createHash('sha256').update(`${salt}:${code}`).digest('hex');

/** "Private Car COMP 2019, LKR 8.0M": the case as the approver reads it. */
export function caseLabel(input: RatingInput): string {
  return `${input.category} ${input.plan} ${input.yearOfManufacture}, LKR ${(input.vehicleValue / 1_000_000).toFixed(1)}M`;
}

export type PricingTestKind = 'default' | 'referral' | 'generated';

/**
 * The test set: the default case (must price and must not refer), the fixed referral case (must refer with
 * its 3 reasons) and 10 generated coverage cases (must price). No premium is hard-coded, so a workbook with
 * new rates can pass.
 */
export function pricingTestSet(quoteDate = '2026-12-08'): { name: string; kind: PricingTestKind; input: RatingInput }[] {
  const fixed = [
    {
      name: 'Private Car COMP 2019, LKR 8.0M, driver 34, no claims, SRCC+TERR+PA',
      kind: 'default' as const,
      input: { category: 'Private Car', plan: 'COMP', policyType: 'Individual', usage: 'Private', yearOfManufacture: 2019, vehicleValue: 8_000_000, driverAge: 34, claimsLast3Years: 0, addOns: ['SRCC', 'TERR', 'PA'], make: 'Toyota', model: 'Aqua', requestRef: 'TEST-1', quoteDate } as RatingInput
    },
    {
      name: 'Private Car COMP 2008, LKR 8.0M, driver 22, 2 claims (refer)',
      kind: 'referral' as const,
      input: { category: 'Private Car', plan: 'COMP', policyType: 'Individual', usage: 'Private', yearOfManufacture: 2008, vehicleValue: 8_000_000, driverAge: 22, claimsLast3Years: 2, addOns: [], make: 'Toyota', model: 'Aqua', requestRef: 'TEST-2', quoteDate } as RatingInput
    }
  ];
  const categories = [...new Set(Object.values(DESIGN_CATEGORIES))];
  const generated = Array.from({ length: 10 }, (_, i) => {
    const input: RatingInput = {
      category: categories[i % categories.length]!,
      plan: PLANS[i % 3],
      policyType: i % 4 === 3 ? 'Corporate' : 'Individual',
      usage: i % 3 === 2 ? (i % 2 === 0 ? 'Hiring' : 'Rent') : 'Private',
      yearOfManufacture: 2026 - [1, 4, 7, 9, 12, 14, 17, 3, 6, 11][i],
      vehicleValue: [450_000, 1_200_000, 2_800_000, 3_900_000, 6_500_000, 8_000_000, 11_500_000, 18_000_000, 26_000_000, 34_000_000][i],
      driverAge: [19, 23, 28, 34, 41, 47, 52, 58, 63, 30][i],
      claimsLast3Years: i % 3,
      addOns: i % 2 === 0 ? ['SRCC', 'FLOOD'] : [],
      make: 'Test',
      model: `Vehicle ${i + 1}`,
      requestRef: `TEST-${i + 3}`,
      quoteDate
    };
    return { name: `Generated ${i + 1}: ${input.category} ${input.plan} ${input.yearOfManufacture}`, kind: 'generated' as const, input };
  });
  return [...fixed, ...generated];
}

/** One decimal, with a sign: "+9.6%", "-2.0%", "0.0%". */
export const formatChange = (pct: number) => `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`;

/**
 * Runs the test set on a new workbook. Pass: every case prices without error with final > 0, the default
 * case does not refer, and the referral case refers with its 3 reasons. With `current` (the insurer's Live
 * workbook, or the seeded one when none is Live) each case also gets currentFinal and changePct, and
 * largestChange names the biggest move, e.g. "+9.6% on Private Car COMP 2019, LKR 8.0M".
 */
export function runPricingTest(model: CompiledWorkbook, current?: CompiledWorkbook | null) {
  const cases: PricingTestCase[] = pricingTestSet().map(({ name, kind, input }) => {
    const label = caseLabel(input);
    let currentFinal: number | undefined;
    if (current) {
      try {
        const before = current.price(input).final;
        if (before > 0) currentFinal = before;
      } catch {
        currentFinal = undefined;
      }
    }
    try {
      const result = model.price(input);
      const passed = result.final > 0
        && (kind !== 'default' || !result.referral.refer)
        && (kind !== 'referral' || (result.referral.refer && result.referral.reasons.length === 3));
      const changePct = currentFinal ? Math.round(((result.final - currentFinal) / currentFinal) * 1000) / 10 : undefined;
      return {
        name, label, final: result.final, refer: result.referral.refer, expectedRefer: kind === 'referral' ? true : kind === 'default' ? false : result.referral.refer, passed,
        ...(currentFinal !== undefined ? { currentFinal } : {}), ...(changePct !== undefined ? { changePct } : {})
      };
    } catch {
      return { name, label, final: 0, refer: false, expectedRefer: kind === 'referral', passed: false, ...(currentFinal !== undefined ? { currentFinal } : {}) };
    }
  });
  const passed = cases.filter((c) => c.passed).length;
  const moved = cases.filter((c) => c.passed && c.changePct !== undefined && c.changePct !== 0);
  const largest = moved.sort((a, b) => Math.abs(b.changePct!) - Math.abs(a.changePct!))[0];
  const largestChange = !current
    ? 'No current version to compare with'
    : largest
      ? `${formatChange(largest.changePct!)} on ${largest.label}`
      : 'No price changes';
  return { passed, failed: cases.length - passed, total: cases.length, largestChange, cases };
}

/**
 * A referral the insurer still has to decide. Referred requests wait for it; so do requests created before
 * the referral moved ahead of consent (still "Awaiting consent", consent not verified), because WF-01 opens
 * "Awaiting Referral Decision" first for every referred request.
 */
export function awaitingReferral(r: GatewayRequest): boolean {
  if (!r.referral || r.referral.decision) return false;
  return r.status === 'Referred' || (r.status === 'Awaiting consent' && r.consent.result !== 'Verified');
}

export class GatewayService {
  private readonly codes = new Map<string, ConsentCode>();
  private readonly pricingExceptions: PricingException[] = [];
  private liveVersionsRestored = false;
  private readonly workbookEngine = new WorkbookEngine();
  private readonly now: () => Date;
  private readonly codeGenerator: () => string;
  readonly coverNotes: CoverNoteStore;
  private financeUsers: () => Promise<FinanceUserRow[]>;
  private financeUsersSet: boolean;

  constructor(
    readonly store: GatewayStore,
    readonly registry: InsurerRegistry,
    options: { now?: () => Date; codeGenerator?: () => string; coverNotes?: CoverNoteStore; financeUsers?: () => Promise<FinanceUserRow[]> } = {}
  ) {
    this.now = options.now ?? (() => new Date());
    this.codeGenerator = options.codeGenerator ?? (() => String(crypto.randomInt(100000, 999999)));
    this.coverNotes = options.coverNotes ?? new CoverNoteStore();
    this.financeUsers = options.financeUsers ?? (async () => []);
    this.financeUsersSet = Boolean(options.financeUsers);
  }

  /** The finance users view (ASIB overview branch count); createApp attaches the directory client's view. */
  useFinanceUsers(source: () => Promise<FinanceUserRow[]>) {
    if (this.financeUsersSet) return;
    this.financeUsers = source;
    this.financeUsersSet = true;
  }

  private iso() {
    return this.now().toISOString();
  }

  private async audit(actor: Actor | 'System', action: string, record: string, details: string) {
    const recordType = auditRecordType(action);
    await this.store.audit({
      ...(actor === 'System' ? {} : { userCode: actor.userCode }),
      ...(recordType ? { recordType } : {}),
      at: this.iso(),
      who: actor === 'System' ? 'System' : actor.name,
      // ds_audit_log role is a WorkHub24 dropdown: Partner, Insurer, ASIB, System.
      role: actor === 'System' ? 'System' : ROLE_LABEL[actor.role],
      action,
      record,
      details
    });
  }

  private event(request: GatewayRequest, key: string, label: string, by?: string, detail?: string) {
    request.timeline.push({ key, label, at: this.iso(), by, detail });
    request.updatedAt = this.iso();
  }

  // ---------- Pricing ----------

  /** WorkHub24 mode: insurer settings come from the Insurers view (ds_insurer, cached 30 s). */
  private async syncInsurers() {
    const rows = await this.store.loadInsurers();
    if (!rows) return;
    // Only insurers configured in gateway-insurers.json can be priced.
    for (const [code, patch] of Object.entries(rows)) if (this.registry.get(code)) this.registry.update(code, patch);
  }

  private async restoreLiveVersions() {
    if (this.liveVersionsRestored) return;
    this.liveVersionsRestored = true;
    for (const version of await this.store.listPricingVersions()) {
      if (version.status !== 'Live') continue;
      const model = await this.registry.modelForVersion(version.id, version.fileRef);
      this.registry.setLive(version.insurerCode, version.version, model, version.id);
    }
  }

  private async queuePricingException(insurer: { code: string; name: string; pricingVersion: string }, error: WorkbookPricingError) {
    const item: PricingException = {
      id: crypto.randomUUID(),
      insurerCode: insurer.code,
      insurerName: insurer.name,
      pricingVersion: insurer.pricingVersion,
      occurredAt: this.iso(),
      status: error.status ?? 'Workbook error',
      message: error.message
    };
    this.pricingExceptions.unshift(item);
    await this.audit('System', 'Pricing exception queued', `${insurer.name} ${insurer.pricingVersion}`, JSON.stringify(item));
  }

  /** Prices for the plan tiles: the excess stays on the stored quote (policy documents) and is not returned. */
  async price(q: QuoteRequestInput): Promise<PriceResult> {
    const full = await this.priceAll(q);
    return { ...full, quotes: full.quotes.map(({ excess: _excess, ...quote }) => quote) };
  }

  private async priceAll(q: QuoteRequestInput): Promise<FullPriceResult> {
    await this.restoreLiveVersions();
    await this.syncInsurers();
    const quoteDate = sriLankaDate(this.now());
    const pre = prequalOutcome(q.prequal);
    if (pre.stopped) return { quoteDate, ...pre, quotes: [], unavailable: [] };

    const quotes: QuoteBreakdown[] = [];
    const unavailable: PriceResult['unavailable'] = [];
    for (const insurer of this.registry.active()) {
      for (const plan of PLANS) {
        try {
          const quote = await this.registry.pricingAdapter(insurer.code).price(ratingInput(q, plan, quoteDate));
          const reasons = [...quote.referral.reasons, ...pre.referReasons.filter((r) => !quote.referral.reasons.includes(r))];
          quotes.push({ ...quote, referral: { refer: reasons.length > 0, reasons } });
        } catch (error) {
          if (error instanceof InsurerNotConfiguredError) {
            if (!unavailable.some((u) => u.insurerCode === insurer.code)) unavailable.push({ insurerCode: insurer.code, insurerName: insurer.name, reason: error.message });
            break;
          }
          if (error instanceof WorkbookPricingError) {
            await this.queuePricingException(insurer, error);
            unavailable.push({ insurerCode: insurer.code, insurerName: insurer.name, reason: 'Insurer workbook could not price this vehicle.' });
            break;
          }
          throw error;
        }
      }
    }
    quotes.sort((a, b) => a.final - b.final);
    return { quoteDate, ...pre, quotes, unavailable };
  }

  // ---------- Submit (WF-01) ----------

  async submit(actor: Actor, partner: { partnerCode: string; partnerName: string; branch: string; email: string; mobile: string }, input: SubmitInput) {
    const priced = await this.priceAll(input.quote);
    if (priced.stopped) throw new ApiError('VALIDATION', priced.stopReasons[0] ?? 'This quote was stopped at pre-qualification.');
    // Never trust a premium from the browser: the chosen quote is priced again here.
    const quote = priced.quotes.find((q) => q.insurerCode === input.choice.insurerCode && q.plan === input.choice.plan);
    if (!quote) throw new ApiError('VALIDATION', 'That insurer and plan is not available for this vehicle.');
    if (!/^947\d{8}$/.test(normalizeMobile94(input.customer.mobile))) {
      throw new ApiError('VALIDATION', 'Enter a Sri Lankan mobile number.', { fields: { mobile: 'Enter a Sri Lankan mobile number, e.g. 076 118 2209.' } });
    }

    const at = this.iso();
    const byCustomer = input.agreement === 'No';
    const insurer = this.registry.get(quote.insurerCode);
    const referral = byCustomer || quote.referral.refer
      ? {
          source: byCustomer ? ('customer' as const) : ('rules' as const),
          reasons: byCustomer ? ['Customer did not agree to the quotation'] : quote.referral.reasons,
          disagreement: byCustomer ? input.disagreement ?? '' : undefined,
          referredAt: at,
          dueBy: new Date(this.now().getTime() + (insurer?.referralHours ?? 4) * 3600_000).toISOString()
        }
      : undefined;
    // WF-01 order: a referred request goes to the insurer's underwriter first; consent follows an approval,
    // so the customer consents to the final premium (with any loading).
    const status: RequestStatus = referral ? 'Referred' : 'Awaiting consent';

    const draft: Omit<GatewayRequest, 'requestNo'> = {
      createdAt: at,
      updatedAt: at,
      createdBy: { userCode: actor.userCode, name: actor.name, ...(actor.epfNo ? { epfNo: actor.epfNo } : {}) },
      partnerCode: partner.partnerCode,
      partnerName: partner.partnerName,
      branch: partner.branch,
      partnerEmail: partner.email,
      partnerMobile: partner.mobile,
      insurerEmail: insurer?.contactEmail ?? '',
      bindingMethod: insurer?.bindingMethod ?? 'Portal',
      product: 'Motor',
      policyType: input.quote.policyType,
      prequal: input.quote.prequal,
      driverAge: input.quote.driverAge,
      claimsLast3Years: input.quote.claimsLast3Years,
      vehicle: {
        category: input.quote.category,
        make: input.quote.make,
        model: input.quote.model,
        year: input.quote.year,
        value: input.quote.value,
        usage: input.quote.usage,
        ...input.vehicle
      },
      customer: input.customer,
      finance: input.finance,
      quote,
      addOns: quote.addOns.map((a) => a.code),
      agreement: input.agreement,
      status,
      referral,
      consent: { maskedMobile: maskMobile(input.customer.mobile), rounds: 0, attemptsLeft: CONSENT_ATTEMPTS },
      timeline: [
        { key: 'created', label: 'Quote created', at, by: actor.name, ...(actor.epfNo ? { detail: `EPF ${actor.epfNo}` } : {}) },
        { key: 'selected', label: 'Plan selected', at, detail: `${quote.insurerName} · ${quote.planName}` }
      ],
      documents: []
    };
    if (referral) draft.timeline.push({ key: 'referred', label: `Referred to ${quote.insurerName}'s underwriter`, at, detail: referral.reasons.join('; ') });

    const created = await this.store.createRequest(draft);
    await this.audit(actor, 'Created quote', created.requestNo, `Motor · ${created.vehicle.make} ${created.vehicle.model} ${created.vehicle.year} · ${quote.insurerName} ${quote.planName}`);
    if (referral) await this.audit('System', 'Referred to insurer', created.requestNo, referral.reasons.join('; '));
    return { requestNo: created.requestNo, status: created.status };
  }

  // ---------- Scoped reads ----------

  async listRequests(scope: Scope, filter: RowFilter = {}) {
    return this.store.listRequests(scope, filter);
  }

  /** Out of scope reads look exactly like a missing request. */
  async getRequest(scope: Scope, requestNo: string): Promise<GatewayRequest> {
    const request = await this.store.getRequest(requestNo);
    if (!request || !inScope(scope, requestOwner(request))) throw new ApiError('LINK_INVALID', 'Request not found.');
    return request;
  }

  // ---------- Customer consent (WF-01 "Awaiting OTP Verification") ----------

  private assertOpenForConsent(request: GatewayRequest) {
    if (request.status !== 'Awaiting consent') throw new ApiError('ALREADY_SUBMITTED', 'This request is not waiting for customer consent.');
    if (awaitingReferral(request)) {
      throw new ApiError('ALREADY_SUBMITTED', `This request is waiting for ${request.quote.insurerName}'s referral decision. Send the consent code once they approve.`);
    }
    if (this.now().getTime() > new Date(request.quote.validUntil).getTime()) {
      throw new ApiError('REQUEST_CLOSED', 'This quote expired at the end of its quote day. Start a new quote.');
    }
  }

  private async newCode(request: GatewayRequest) {
    const code = this.codeGenerator();
    const salt = crypto.randomBytes(16).toString('hex');
    this.codes.set(request.requestNo, { hash: hashCode(salt, code), salt, expiresAt: this.now().getTime() + CONSENT_WINDOW_MS });
    request.consent.rounds += 1;
    request.consent.attemptsLeft = CONSENT_ATTEMPTS;
    request.consent.sentAt = this.iso();
    // WorkHub24 sends the SMS from the card; the code is never logged or returned.
    await this.store.writeConsentCode(request, code);
  }

  private consentResponse(request: GatewayRequest) {
    return {
      maskedMobile: request.consent.maskedMobile,
      sentAt: request.consent.sentAt,
      expiresInSeconds: CONSENT_WINDOW_MS / 1000,
      attemptsLeft: request.consent.attemptsLeft,
      round: request.consent.rounds
    };
  }

  async sendConsent(actor: Actor, scope: Scope, requestNo: string) {
    const request = await this.getRequest(scope, requestNo);
    this.assertOpenForConsent(request);
    if (request.consent.rounds >= CONSENT_ROUNDS && !this.codes.has(requestNo)) {
      throw new ApiError('OTP_LOCKED', 'The customer has used all 3 codes. Start a new quote.');
    }
    await this.newCode(request);
    if (request.consent.rounds === 1) await this.store.completeInitialConsentSend(request, actor.name);
    this.event(request, 'consent-sent', 'Awaiting customer consent', actor.name, `OTP sent to ${request.consent.maskedMobile}`);
    await this.store.saveRequest(request);
    await this.audit(actor, 'Sent consent OTP', requestNo, `To ${request.consent.maskedMobile}`);
    return this.consentResponse(request);
  }

  async verifyConsent(actor: Actor, scope: Scope, requestNo: string, code: string) {
    const request = await this.getRequest(scope, requestNo);
    this.assertOpenForConsent(request);
    const stored = this.codes.get(requestNo);
    if (!stored || this.now().getTime() > stored.expiresAt) {
      this.codes.delete(requestNo);
      throw new ApiError('OTP_EXPIRED', 'This code has expired. Send a new code to the customer.');
    }
    const tasks = { workflow: 'WF-01' as const, ref: requestNo, taskName: 'Awaiting OTP Verification', action: 'DONE' as const, comment: actor.name };

    const ok = /^\d{6}$/.test(code) && crypto.timingSafeEqual(Buffer.from(stored.hash, 'hex'), Buffer.from(hashCode(stored.salt, code), 'hex'));
    if (!ok) {
      request.consent.attemptsLeft -= 1;
      if (request.consent.attemptsLeft > 0) {
        await this.store.saveRequest(request);
        await this.audit(actor, 'Consent code incorrect', requestNo, `${request.consent.attemptsLeft} attempts left`);
        return { result: 'incorrect' as const, ...this.consentResponse(request) };
      }
      // A round failed. With rounds left, the new code is written first, then the task is completed as Failed.
      this.codes.delete(requestNo);
      if (request.consent.rounds < CONSENT_ROUNDS) {
        await this.newCode(request);
        await this.store.completeTask({ ...tasks, fields: { e_consentResult: 'Failed', e_consentRound: request.consent.rounds - 1 } });
        this.event(request, 'consent-resent', 'New consent OTP sent', 'System', `3 incorrect attempts · new OTP to ${request.consent.maskedMobile}`);
        await this.store.saveRequest(request);
        await this.audit(actor, 'Sent consent OTP', requestNo, `New code after 3 incorrect attempts · to ${request.consent.maskedMobile}`);
        return { result: 'new_code_sent' as const, ...this.consentResponse(request) };
      }
      request.consent.result = 'Failed';
      request.status = 'Expired';
      await this.store.completeTask({ ...tasks, fields: { e_consentResult: 'Failed', e_consentRound: request.consent.rounds } });
      this.event(request, 'consent-failed', 'Consent failed', 'System', '3 codes used without a correct answer');
      await this.store.saveRequest(request);
      await this.audit(actor, 'Consent failed', requestNo, 'All 3 codes used');
      return { result: 'failed' as const, ...this.consentResponse(request) };
    }

    this.codes.delete(requestNo);
    request.consent.result = 'Verified';
    request.consent.verifiedAt = this.iso();
    await this.store.completeTask({ ...tasks, fields: { e_consentResult: 'Verified', e_consentRound: request.consent.rounds } });
    this.event(request, 'consent-verified', 'Customer consent verified', actor.name, `OTP to ${request.consent.maskedMobile}`);
    // Referrals are decided before consent (assertOpenForConsent), so a verified request goes to binding.
    request.status = 'Binding';
    await this.startBinding(request);
    await this.store.saveRequest(request);
    await this.audit(actor, 'Consent verified', requestNo, `OTP to ${request.consent.maskedMobile}`);
    return { result: 'verified' as const, status: request.status, ...this.consentResponse(request) };
  }

  /** Binding goes to the insurer's binding method: Portal waits for the insurer's screen; API is not built yet. */
  private async startBinding(request: GatewayRequest) {
    try {
      await this.registry.bindingAdapter(request.quote.insurerCode).bind({ requestNo: request.requestNo, insurerCode: request.quote.insurerCode, coverStart: '', quote: request.quote });
    } catch (error) {
      if (!(error instanceof InsurerNotConfiguredError)) throw error;
      console.warn('Insurer binding API not configured; the request waits on the binding screen.', { requestNo: request.requestNo });
    }
  }

  // ---------- Insurer ----------

  async insurerQueue(scope: Scope, type: 'referrals' | 'bindings' | 'uploads' | 'all') {
    const mine = await this.store.listRequests(scope);
    const referrals = mine.filter(awaitingReferral);
    const bindings = mine.filter((r) => r.status === 'Binding' && !r.binding);
    // Only requests whose cover-note documents are all in; Documents pending stays read-only for the insurer.
    const uploads = mine.filter((r) => r.status === 'Awaiting policy' && !r.policyNo);
    if (type === 'referrals') return referrals;
    if (type === 'bindings') return bindings;
    if (type === 'uploads') return uploads;
    return [...referrals, ...bindings, ...uploads].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  }

  async referralDecision(actor: Actor, scope: Scope, requestNo: string, input: { decision: 'Approved' | 'Approved with loading' | 'Declined'; loadingPct?: number; reason: string }) {
    const request = await this.getRequest(scope, requestNo);
    if (!awaitingReferral(request)) throw new ApiError('ALREADY_SUBMITTED', 'This referral has already been decided.');
    const loadingPct = input.decision === 'Approved with loading' ? input.loadingPct ?? 0 : undefined;
    if (input.decision === 'Approved with loading' && !(loadingPct! > 0 && loadingPct! <= 200)) {
      throw new ApiError('VALIDATION', 'Enter a loading between 1 and 200%.', { fields: { loadingPct: 'Enter a loading between 1 and 200%.' } });
    }
    const revisedPremium = loadingPct ? Math.round(request.quote.final * (1 + loadingPct / 100) * 100) / 100 : undefined;

    await this.store.completeTask({
      workflow: 'WF-03',
      ref: requestNo,
      taskName: 'Underwriter Review',
      action: 'DONE',
      comment: actor.name,
      fields: { result: input.decision, loadingPct: loadingPct ?? 0, revisedPremium: revisedPremium ?? request.quote.final, reason: input.reason }
    });
    // WorkHub24 sub-workflows cannot map fields back: the result goes on the WF-01 card ("Referral Approved?"
    // reads referralResult), with the loaded premium, then WF-01 "Awaiting Referral Decision" is completed.
    await this.store.completeTask({
      workflow: 'WF-01',
      ref: requestNo,
      taskName: REFERRAL_TASK,
      action: 'DONE',
      comment: actor.name,
      fields: { referralResult: input.decision, ...(revisedPremium !== undefined ? { d_premium: revisedPremium } : {}) },
      waitMs: REFERRAL_TASK_WAIT_MS
    });
    request.referral = { ...request.referral!, decision: input.decision, loadingPct, revisedPremium, reason: input.reason, decidedBy: actor.name, decidedAt: this.iso() };
    if (input.decision === 'Declined') {
      request.status = 'Declined';
    } else if (request.consent.result === 'Verified') {
      request.status = 'Binding';
      await this.startBinding(request);
    } else {
      request.status = 'Awaiting consent';
      // The customer consents to the decided premium: any code sent before the decision no longer counts.
      this.codes.delete(requestNo);
      request.consent = { ...request.consent, rounds: 0, attemptsLeft: CONSENT_ATTEMPTS, sentAt: undefined };
    }
    this.event(request, 'referral-decided', `Underwriter: ${input.decision}`, actor.name, input.reason);
    await this.store.saveRequest(request);
    await this.audit(actor, 'Referral decision', requestNo, `${input.decision}${loadingPct ? ` · ${loadingPct}% loading` : ''}`);
    return { status: request.status, revisedPremium };
  }

  /**
   * WF-01 "Binding Approval" is an Input task: the result goes in f_bindingResult and the task is completed
   * with DONE. Approval also issues the system cover note (CN-<requestNo>): the PDF is stored by the backend,
   * its signed URL, number and time are written to the card, and the request waits for documents.
   */
  async binding(actor: Actor, scope: Scope, requestNo: string, input: { decision: 'approve' | 'reject'; coverStart: string; note?: string }) {
    const request = await this.getRequest(scope, requestNo);
    if (request.status !== 'Binding' || request.binding) throw new ApiError('ALREADY_SUBMITTED', 'This binding has already been decided.');
    if (input.decision === 'approve' && !/^\d{4}-\d{2}-\d{2}$/.test(input.coverStart)) {
      throw new ApiError('VALIDATION', 'Enter the cover start date.', { fields: { coverStart: 'Enter the cover start date.' } });
    }
    const approve = input.decision === 'approve';
    const at = this.iso();
    const bindingResult = approve ? 'Approved' : 'Rejected';
    request.binding = { decision: bindingResult, coverStart: input.coverStart, note: input.note, by: actor.name, at };

    const fields: Record<string, unknown> = { f_coverStart: input.coverStart, f_bindingNote: input.note ?? '', f_bindingResult: bindingResult };
    if (approve) {
      const pdf = await renderCoverNotePdf({ request, coverStart: input.coverStart, issuedAt: at });
      const saved = await this.coverNotes.save(requestNo, pdf);
      request.coverNote = { no: coverNoteNo(requestNo), url: saved.url, at };
      request.documentsStatus = { photos: 'Pending', valuation: 'Pending', proposal: 'Pending' };
      Object.assign(fields, { g_coverNoteNo: request.coverNote.no, g_coverNoteUrl: request.coverNote.url, g_coverNoteAt: at });
    }
    await this.store.completeTask({ workflow: 'WF-01', ref: requestNo, taskName: BINDING_TASK, action: 'DONE', comment: actor.name, fields });

    request.status = approve ? 'Documents pending' : 'Declined';
    this.event(request, 'binding', approve ? `Bound by ${request.quote.insurerName}` : 'Binding declined', actor.name, approve ? `Cover from ${input.coverStart}` : input.note);
    if (approve) this.event(request, 'cover-note', 'Cover note issued', 'System', `${request.coverNote!.no} · valid 30 days`);
    await this.store.saveRequest(request);
    await this.audit(actor, approve ? 'Approved binding' : 'Declined binding', requestNo, approve ? `Cover from ${input.coverStart}` : input.note ?? '');
    if (approve) await this.audit('System', 'Cover note issued', requestNo, request.coverNote!.no);
    return { status: request.status, ...(request.coverNote ? { coverNote: request.coverNote } : {}) };
  }

  /**
   * ASIB records the cover-note documents collected from the customer (WhatsApp or email). Every call writes
   * g_docPhotos / g_docValuation / g_docProposal and g_docsUpdatedBy; when all three are Received the WF-01
   * "Awaiting Documents" task is completed and the request waits for the policy.
   */
  async updateDocuments(actor: Actor, requestNo: string, patch: Partial<Record<DocumentKey, boolean>>) {
    const request = await this.getRequest({ kind: 'asib' }, requestNo);
    if (request.status !== 'Documents pending') throw new ApiError('NOT_READY', 'Documents can be updated only while the request is Documents pending.');
    const keys = DOCUMENT_KEYS.filter((k) => patch[k] !== undefined);
    if (!keys.length) throw new ApiError('VALIDATION', 'Say which document was received.');
    const at = this.iso();
    const before: DocumentsStatus = request.documentsStatus ?? { photos: 'Pending', valuation: 'Pending', proposal: 'Pending' };
    const docs: DocumentsStatus = { ...before, updatedBy: actor.name, updatedAt: at };
    const changes: string[] = [];
    for (const key of keys) {
      const next = patch[key] ? 'Received' : 'Pending';
      if (docs[key] === next) continue;
      docs[key] = next;
      changes.push(`${DOCUMENT_LABELS[key]} ${next === 'Received' ? 'received' : 'marked pending'}`);
      this.event(request, `doc-${key}`, next === 'Received' ? `${DOCUMENT_LABELS[key]} received` : `${DOCUMENT_LABELS[key]} marked pending`, actor.name);
    }
    request.documentsStatus = docs;
    const docFields = { g_docPhotos: docs.photos, g_docValuation: docs.valuation, g_docProposal: docs.proposal, g_docsUpdatedBy: actor.name };
    const complete = DOCUMENT_KEYS.every((k) => docs[k] === 'Received');
    if (complete) {
      await this.store.completeTask({ workflow: 'WF-01', ref: requestNo, taskName: DOCUMENTS_TASK, action: 'DONE', comment: actor.name, fields: docFields });
      request.status = 'Awaiting policy';
      this.event(request, 'docs-complete', 'Documents complete', actor.name, `Waiting for ${request.quote.insurerName} to issue the policy`);
    }
    await this.store.saveRequest(request);
    await this.audit(actor, 'Updated documents', requestNo, changes.length ? changes.join('; ') : 'No change');
    return { status: request.status, documentsStatus: docs };
  }

  async uploadPolicy(
    actor: Actor,
    scope: Scope,
    requestNo: string,
    input: { policyNo: string; startDate: string; endDate: string },
    files: { policyPdf?: UploadedFile; card?: UploadedFile; qr?: UploadedFile }
  ) {
    const request = await this.getRequest(scope, requestNo);
    if (request.status !== 'Awaiting policy' || request.policyNo) {
      throw new ApiError(
        request.policyNo ? 'ALREADY_SUBMITTED' : 'NOT_READY',
        request.policyNo
          ? 'The policy has already been uploaded.'
          : request.status === 'Documents pending'
            ? 'ASIB is still collecting the cover-note documents. The policy can be uploaded once all three are received.'
            : 'Approve binding before uploading the policy.'
      );
    }
    const fields: Record<string, string> = {};
    if (!input.policyNo.trim()) fields.policyNo = 'Enter the policy number.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate)) fields.startDate = 'Enter the start date.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.endDate) || input.endDate <= input.startDate) fields.endDate = 'Must be after the start date';
    if (!files.policyPdf) fields.policyPdf = 'Attach the policy PDF.';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION', 'Check the highlighted fields.', { fields });

    const at = this.iso();
    const doc = (kind: StoredDocument['kind'], f?: UploadedFile): StoredDocument[] => (f ? [{ kind, name: f.originalName, size: f.size, url: f.url, uploadedAt: at, uploadedBy: request.quote.insurerName }] : []);
    const documents = [...doc('policy', files.policyPdf), ...doc('card', files.card), ...doc('qr', files.qr)];

    await this.store.completeTask({
      workflow: 'WF-01',
      ref: requestNo,
      taskName: UPLOAD_TASK,
      action: 'DONE',
      comment: actor.name,
      fields: { f_policyNo: input.policyNo.trim(), f_policyStart: input.startDate, f_policyEnd: input.endDate, f_policyPdf: files.policyPdf?.url ?? '', f_insuranceCard: files.card?.url ?? '', f_qrCode: files.qr?.url ?? '' }
    });

    request.policyNo = input.policyNo.trim();
    request.status = 'Policy issued';
    request.documents.push(...documents);
    this.event(request, 'issued', 'Policy issued', actor.name, `Policy ${request.policyNo}`);
    await this.store.saveRequest(request);

    const due = new Date(`${input.startDate}T00:00:00Z`);
    due.setUTCMonth(due.getUTCMonth() + 1);
    const policy: Policy = {
      policyNo: request.policyNo,
      requestNo,
      insurerCode: request.quote.insurerCode,
      insurerName: request.quote.insurerName,
      partnerCode: request.partnerCode,
      partnerName: request.partnerName,
      branch: request.branch,
      customerName: request.customer.name,
      customerNic: request.customer.nic,
      vehicle: `${request.vehicle.make} ${request.vehicle.model}`,
      registrationNo: request.vehicle.registrationNo,
      plan: request.quote.planName,
      planCode: request.quote.plan,
      premium: request.referral?.revisedPremium ?? request.quote.final,
      sumInsured: request.quote.sumInsured,
      excess: request.quote.excess,
      addOns: request.quote.addOns.map((a) => a.name),
      startDate: input.startDate,
      endDate: input.endDate,
      paymentStatus: 'Payment pending',
      paymentDue: due.toISOString().slice(0, 10),
      documents,
      issuedAt: at,
      issuedBy: actor.name,
      policyStatus: 'Active',
      lastUpdatedAt: at,
      lastUpdatedBy: actor.name,
      updateSource: 'Issued',
      history: []
    };
    await this.store.createPolicy(policy);
    await this.audit(actor, 'Uploaded policy', requestNo, `Policy ${policy.policyNo} · ${documents.length} files`);
    return { status: request.status, policyNo: policy.policyNo };
  }

  /** A policy past its end date reads as Expired (unless cancelled); the stored status is left as it is. */
  private withExpiry(policy: Policy): Policy {
    const today = sriLankaDate(this.now());
    return policy.policyStatus !== 'Cancelled' && policy.endDate && policy.endDate < today ? { ...policy, policyStatus: 'Expired' } : policy;
  }

  async listPolicies(scope: Scope, filter: RowFilter = {}) {
    return (await this.store.listPolicies(scope, filter)).map((p) => this.withExpiry(p));
  }

  /**
   * Portal policy update by the policy's insurer (no workflow): Renewal needs new dates and sets Renewed;
   * Endorsement sets Endorsed and may change the premium or dates; Cancellation sets Cancelled. The ds_policy
   * row gets the new dates, premium, status and last update, and the change is appended to the history.
   */
  async updatePolicy(
    actor: Actor,
    scope: Scope,
    policyNo: string,
    input: { change: PolicyChange; startDate?: string; endDate?: string; premium?: number; note: string },
    document?: UploadedFile
  ) {
    if (scope.kind !== 'insurer') throw new ApiError('NOT_AUTHORISED', 'Only the insurer can update its policies.');
    const policy = await this.getPolicy(scope, policyNo);
    if (policy.policyStatus === 'Cancelled') throw new ApiError('ALREADY_SUBMITTED', 'This policy has been cancelled and cannot be changed.');
    const fields: Record<string, string> = {};
    const date = /^\d{4}-\d{2}-\d{2}$/;
    if (!input.note.trim()) fields.note = 'Describe the change.';
    if (input.startDate && !date.test(input.startDate)) fields.startDate = 'Enter a valid start date.';
    if (input.endDate && !date.test(input.endDate)) fields.endDate = 'Enter a valid end date.';
    if (input.change === 'Renewal') {
      if (!input.startDate) fields.startDate = 'Enter the renewed start date.';
      if (!input.endDate) fields.endDate = 'Enter the renewed end date.';
      if (input.startDate && date.test(input.startDate) && input.startDate <= policy.startDate) fields.startDate = 'The renewal must start after the current start date.';
    }
    if (input.change === 'Cancellation' && (input.endDate || input.startDate || input.premium !== undefined)) {
      fields.change = 'A cancellation takes only a note and an optional document.';
    }
    if (input.premium !== undefined && !(Number.isFinite(input.premium) && input.premium > 0)) fields.premium = 'Enter a premium above zero.';
    const startDate = input.startDate || policy.startDate;
    const endDate = input.endDate || policy.endDate;
    if (!fields.endDate && !fields.startDate && endDate <= startDate) fields.endDate = 'Must be after the start date';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION', 'Check the highlighted fields.', { fields });

    const at = this.iso();
    const toStatus: PolicyStatus = input.change === 'Renewal' ? 'Renewed' : input.change === 'Endorsement' ? 'Endorsed' : 'Cancelled';
    const premium = input.premium ?? policy.premium;
    const entry: PolicyHistoryEntry = {
      at, by: actor.name, source: 'Portal', change: input.change, fromStatus: policy.policyStatus, toStatus,
      startDate, endDate, premium, note: input.note.trim(), ...(document ? { documentUrl: document.url } : {})
    };
    const updated: Policy = {
      ...policy,
      startDate,
      endDate,
      premium,
      policyStatus: toStatus,
      lastUpdatedAt: at,
      lastUpdatedBy: actor.name,
      updateSource: 'Portal',
      history: [...policy.history, entry],
      documents: document
        ? [...policy.documents, { kind: 'other', name: `${input.change} · ${document.originalName}`, size: document.size, url: document.url, uploadedAt: at, uploadedBy: policy.insurerName }]
        : policy.documents
    };
    await this.store.savePolicy(updated);
    const what = input.change === 'Cancellation'
      ? 'Cancelled'
      : `${input.change}${input.startDate || input.endDate ? ` · ${startDate} to ${endDate}` : ''}${input.premium !== undefined ? ` · premium LKR ${premium}` : ''}`;
    await this.audit(actor, `Policy ${input.change.toLowerCase()}`, policyNo, `${what} · ${entry.note}`);
    return updated;
  }

  async getPolicy(scope: Scope, policyNo: string) {
    const policy = await this.store.getPolicy(policyNo);
    if (!policy || !inScope(scope, policyOwner(policy))) throw new ApiError('LINK_INVALID', 'Policy not found.');
    return this.withExpiry(policy);
  }

  // ---------- ASIB ----------

  async asibOverview() {
    const all = await this.store.listRequests({ kind: 'asib' });
    const policies = await this.store.listPolicies({ kind: 'asib' });
    const today = sriLankaDate(this.now());
    const count = (s: RequestStatus) => all.filter((r) => r.status === s).length;
    const open = all.filter((r) => !['Policy issued', 'Declined', 'Expired'].includes(r.status));
    const users = (await this.financeUsers()).filter((u) => u.active && u.partnerCode && u.branch);
    const activeBranches = new Set(users.map((u) => `${u.partnerCode} ${u.branch}`)).size;
    const activePartners = new Set(users.map((u) => u.partnerCode)).size;
    const turnaround = averageTurnaroundMinutes(all);
    const oldOpen = open.filter((r) => this.now().getTime() - new Date(r.createdAt).getTime() > 24 * 3600_000).length;
    const partners = new Set(all.map((r) => `${r.partnerName} · ${r.branch}`)).size;
    const consentOld = all.filter((r) => r.status === 'Awaiting consent' && r.consent.sentAt && this.now().getTime() - new Date(r.consent.sentAt).getTime() > 24 * 3600_000).length;
    const byInsurer = (s: RequestStatus) => {
      const counts = new Map<string, number>();
      all.filter((r) => r.status === s).forEach((r) => counts.set(r.quote.insurerName, (counts.get(r.quote.insurerName) ?? 0) + 1));
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      return top ? `${top[1]} with ${top[0]}` : 'None';
    };
    return {
      openSubmissions: open.length,
      olderThan24h: oldOpen,
      quotesToday: all.filter((r) => sriLankaDate(new Date(r.createdAt)) === today).length,
      policiesIssued: policies.length,
      branches: { count: activeBranches, note: `Across ${activePartners} partner${activePartners === 1 ? '' : 's'}` },
      averageTurnaround: {
        minutes: turnaround === null ? null : Math.round(turnaround * 10) / 10,
        label: formatTurnaround(turnaround),
        note: `Request to cover note · ${all.filter((r) => r.coverNote).length} cover notes`
      },
      pipeline: {
        quoting: { count: count('Quoting'), note: `Across ${partners} partner${partners === 1 ? '' : 's'}` },
        referred: { count: count('Referred'), note: byInsurer('Referred') },
        awaitingConsent: { count: count('Awaiting consent'), note: `${consentOld} over 24 hours` },
        binding: { count: count('Binding'), note: byInsurer('Binding') },
        documentsPending: { count: count('Documents pending'), note: 'ASIB collecting documents' },
        awaitingPolicy: { count: count('Awaiting policy'), note: byInsurer('Awaiting policy') }
      },
      attention: open.slice(0, 5)
    };
  }

  async asibQueue() {
    const all = await this.store.listRequests({ kind: 'asib' });
    return all.map((r) => ({ ...r, pathway: this.registry.get(r.quote.insurerCode)?.pricingMethod ?? 'Macro' }));
  }

  async listInsurers() {
    await this.syncInsurers();
    return this.registry.list();
  }

  async updateInsurer(actor: Actor, code: string, patch: { pricingMethod?: 'API' | 'Macro'; bindingMethod?: 'API' | 'Portal'; quoteApiUrl?: string; acceptReferrals?: boolean; referralHours?: number; active?: boolean }) {
    await this.syncInsurers();
    if (!this.registry.get(code)) throw new ApiError('LINK_INVALID', 'Insurer not found.');
    await this.store.saveInsurer(code, patch);
    const updated = this.registry.update(code, patch);
    await this.audit(actor, 'Updated insurer settings', updated.name, `Pricing ${updated.pricingMethod} · binding ${updated.bindingMethod}`);
    return updated;
  }

  async listAudit(filter: RowFilter = {}) {
    return this.store.listAudit(filter);
  }

  async listPricingExceptions() {
    const queued = new Map(this.pricingExceptions.map((item) => [item.id, item]));
    for (const entry of await this.store.listAudit()) {
      if (entry.action !== 'Pricing exception queued') continue;
      const item = JSON.parse(entry.details) as PricingException;
      if (!item.id || !item.insurerCode || !item.pricingVersion) {
        throw new Error('Stored pricing exception audit entry is malformed.');
      }
      queued.set(item.id, item);
    }
    return [...queued.values()].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  }

  // ---------- Pricing versions (WF-04) ----------

  async uploadPricingVersion(actor: Actor, input: { insurerCode: string; version: string; fileName: string; fileBuffer: Buffer }) {
    const insurer = this.registry.get(input.insurerCode);
    if (!insurer) throw new ApiError('VALIDATION', 'Choose an insurer.', { fields: { insurerCode: 'Choose an insurer.' } });
    if (!input.version.trim()) throw new ApiError('VALIDATION', 'Enter a version name.', { fields: { version: 'Enter a version name.' } });
    const id = crypto.randomUUID();
    const fileRef = path.join(PRICING_STORAGE, `${id}.xlsx`);
    const storedWorkbook = await makeInsurerWorkbook(input.fileBuffer, { insurerCode: insurer.code, version: input.version.trim() });
    const model = await this.workbookEngine.load(storedWorkbook);
    // Compared with what the insurer prices with now (Live version, or the seeded workbook).
    await this.restoreLiveVersions();
    const current = await this.registry.currentModel(insurer.code).catch(() => null);
    const test = runPricingTest(model, current);
    await mkdir(PRICING_STORAGE, { recursive: true });
    await writeFile(fileRef, storedWorkbook);
    this.registry.registerVersion(id, model);
    const version: PricingVersion = {
      id,
      insurerCode: insurer.code,
      insurerName: insurer.name,
      version: input.version.trim(),
      fileName: input.fileName,
      fileUrl: path.posix.join('storage', 'pricing', `${id}.xlsx`),
      fileRef,
      uploadedBy: { userCode: actor.userCode, name: actor.name },
      uploadedAt: this.iso(),
      test,
      status: test.failed ? 'Failed' : 'Testing'
    };
    const created = await this.store.createPricingVersion(version);
    await this.audit(actor, 'Uploaded pricing workbook', `${insurer.name} ${version.version}`, `${input.fileName} · ${test.passed} of ${test.total} passed`);
    return created;
  }

  async listPricingVersions() {
    return this.store.listPricingVersions();
  }

  async approvePricingVersion(actor: Actor, id: string, input: { decision: 'approve' | 'reject'; comment?: string }) {
    const version = await this.store.getPricingVersion(id);
    if (!version) throw new ApiError('LINK_INVALID', 'Pricing version not found.');
    if (version.uploadedBy.userCode === actor.userCode) {
      throw new ApiError('NOT_AUTHORISED', 'The approver must be a different person from the uploader.');
    }
    if (version.status !== 'Testing') {
      throw new ApiError('ALREADY_SUBMITTED', version.status === 'Failed' ? 'A version that failed its test run cannot go live.' : 'This version has already been decided.');
    }
    const model = await this.registry.modelForVersion(version.id, version.fileRef);
    const approve = input.decision === 'approve';
    // WF-04 "Approve Version" is an Input task: approvalResult first, then DONE.
    await this.store.completeTask({ workflow: 'WF-04', ref: id, taskName: 'Approve Version', action: 'DONE', comment: actor.name, fields: { approvedBy: actor.name, approvalResult: approve ? 'Approved' : 'Rejected' } });

    if (approve) {
      for (const other of await this.store.listPricingVersions()) {
        if (other.insurerCode === version.insurerCode && other.status === 'Live') {
          await this.store.savePricingVersion({ ...other, status: 'Retired' });
        }
      }
      this.registry.setLive(version.insurerCode, version.version, model, version.id);
    }
    const decided: PricingVersion = { ...version, status: approve ? 'Live' : 'Rejected', approvedBy: { userCode: actor.userCode, name: actor.name }, approvedAt: this.iso(), comment: input.comment };
    await this.store.savePricingVersion(decided);
    await this.audit(actor, approve ? 'Approved pricing version' : 'Rejected pricing version', `${version.insurerName} ${version.version}`, input.comment ?? '');
    return decided;
  }
}
