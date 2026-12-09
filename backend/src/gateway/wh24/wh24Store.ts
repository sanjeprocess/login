import { ApiError } from '../../errors.js';
import { filterAudit, filterPolicies, filterRequests, type RowFilter } from '../filters.js';
import { ADD_ON_NAMES, normalizeUsage, PLAN_NAMES, type AddOnCode, type PlanCode, type PolicyType } from '../pricing/motorRating.js';
import type { GatewayStore, InsurerSettingsPatch, StoredQuote, TaskCompletion } from '../store.js';
import { POLICY_STATUSES, type AuditEntry, type CoverNote, type DocState, type DocumentsStatus, type GatewayRequest, type Policy, type PolicyStatus, type PolicyUpdateSource, type PricingVersion, type Scope } from '../types.js';
import type { QuoteBreakdown } from '../insurers/adapter.js';
import { mapFields, mapOptionalFields, placeholdersLeft, type GatewayWh24Config } from './gatewayConfig.js';
import { ViewRepository } from './repository.js';
import { JsonSidecar } from './jsonSidecar.js';
import { formatSmsMobile } from '../../wh24/mobileFormat.js';
import { Wh24HttpError, type Wh24Rest } from './rest.js';
import { openTaskRows } from '../../wh24/httpClient.js';


function parseJson<T>(raw: unknown, what: string): T {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as T;
  if (typeof raw !== 'string' || !raw) throw new Error(`WorkHub24 row has no ${what}.`);
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`WorkHub24 ${what} is not a JSON object.`);
  return parsed as T;
}

/** Default datastoreJsonMax: WorkHub24 rejected a 1,532-character ds_request requestJson; 255 is the safe default. */
export const DEFAULT_DATASTORE_JSON_MAX = 255;


function compactQuote(quote: QuoteBreakdown) {
  const { insurerCode: _insurerCode, insurerName: _insurerName, planName: _planName, exclusions: _exclusions, coverage: _coverage, addOnPrices: _addOnPrices, addOns, ...details } = quote;
  return {
    ...details,
    addOns: (addOns ?? []).map(({ code, amount, withTaxes }) => ({ code, amount, withTaxes }))
  };
}

function compactRequest(request: GatewayRequest) {
  const { requestNo: _requestNo, cardId: _cardId, requestRecordId: _requestRecordId, referralCardId: _referralCardId,
    partnerCode: _partnerCode, branch: _branch, status: _status, createdAt: _createdAt, updatedAt: _updatedAt,
    // Insurer contact and binding method repeat ds_insurer / WF-01 fields; add-on codes repeat quote.addOns.
    insurerEmail: _insurerEmail, bindingMethod: _bindingMethod,
    customer, vehicle, addOns: _addOns, quote, timeline, referral, finance, ...state } = request;
  return {
    ...state,
    customer: { name: customer.name, nic: customer.nic, mobile: customer.mobile, email: customer.email, address: customer.address },
    vehicle: { ...vehicle },
    finance: { reference: finance.reference, facilityAmount: finance.facilityAmount },
    quote: { ...compactQuote(quote), insurerName: quote.insurerName },
    referral,
    timeline: (timeline ?? []).map(({ detail: _detail, ...event }) => event)
  };
}

function compactPolicy(policy: Policy) {
  return {
    paymentDue: policy.paymentDue,
    issuedAt: policy.issuedAt,
    issuedBy: policy.issuedBy,
    ...(policy.history?.length ? { history: policy.history } : {})
  };
}

function compactPricingVersion(version: PricingVersion) {
  const { recordId: _recordId, fileUrl: _fileUrl, test, ...details } = version;
  return {
    ...details,
    test: {
      ...test,
      // changePct is recomputed from final and currentFinal on read; the label stands in for the long name.
      cases: test.cases.map(({ changePct: _changePct, name, expectedRefer: _expectedRefer, ...testCase }) => (testCase.label ? testCase : { name, ...testCase }))
    }
  };
}

/**
 * WorkHub24 returns datetime fields without a zone ("2026-12-09T03:28:42.773000"), with the same digits the
 * backend wrote in UTC ("…T03:28:42.773Z"): read them as UTC.
 */
export function utcDateTime(v: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(v)) return v;
  const parsed = new Date(`${v.replace(/(\.\d{3})\d+$/, '$1')}Z`);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : v;
}
/** Card value vs what the backend would write: empty is empty, numbers by value, datetimes as UTC. */
export function sameCardValue(current: unknown, next: unknown): boolean {
  const empty = (v: unknown) => v === null || v === undefined || v === '';
  if (empty(current) && empty(next)) return true;
  if (empty(current) || empty(next)) return false;
  if (typeof next === 'number' || typeof current === 'number') return Number(current) === Number(next);
  return utcDateTime(String(current)) === utcDateTime(String(next));
}
/** The customer mobile as WorkHub24 sends SMS to it; left as typed if it is not a Sri Lankan mobile. */
function smsMobile(mobile: string): string {
  try {
    return formatSmsMobile(mobile);
  } catch {
    return mobile;
  }
}
const str = (v: unknown) => (v === null || v === undefined || v === '' ? undefined : utcDateTime(String(v)));
const yes = (v: unknown) => v === true || /^(yes|true|1)$/i.test(String(v ?? ''));
const number = (v: unknown, fallback = 0) => {
  const parsed = Number(v);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const isPlanCode = (v: unknown): v is PlanCode => v === 'COMP' || v === 'TPFT' || v === 'TP';
const isPolicyType = (v: unknown): v is PolicyType => v === 'Individual' || v === 'Corporate';
const PERSISTED_STATUSES = ['Awaiting consent', 'Referred', 'Binding', 'Documents pending', 'Awaiting policy', 'Policy issued', 'Declined', 'Expired'] as const;
const isPersistedRequestStatus = (v: unknown): v is Exclude<GatewayRequest['status'], 'Quoting'> =>
  (PERSISTED_STATUSES as readonly unknown[]).includes(v);
const isRequestStatus = (v: unknown): v is GatewayRequest['status'] => v === 'Quoting' || isPersistedRequestStatus(v);
const docState = (v: unknown): DocState | undefined => (v === 'Received' || v === 'Pending' ? v : undefined);
const isVersionStatus = (v: unknown): v is PricingVersion['status'] =>
  v === 'Testing' || v === 'Failed' || v === 'Live' || v === 'Rejected' || v === 'Retired';
/** ds_policy paymentStatus is a WorkHub24 dropdown: Pending, Paid, Overdue. */
const paymentStatusIn = (v: unknown): Policy['paymentStatus'] | undefined =>
  v === 'Pending' || v === 'Payment pending' ? 'Payment pending' : v === 'Paid' || v === 'Overdue' ? v : undefined;
const paymentStatusOut = (v: Policy['paymentStatus']) => (v === 'Payment pending' ? 'Pending' : v);
const policyStatusOf = (v: unknown): PolicyStatus | undefined => (POLICY_STATUSES as unknown[]).includes(v) ? (v as PolicyStatus) : undefined;
const updateSourceOf = (v: unknown): PolicyUpdateSource | undefined => (v === 'Issued' || v === 'Portal' || v === 'API' ? v : undefined);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A stored test case back to its full form: name from the label, changePct from final and currentFinal. */
function expandCase(c: Partial<PricingVersion['test']['cases'][number]>): PricingVersion['test']['cases'][number] {
  const final = number(c.final);
  const currentFinal = c.currentFinal === undefined ? undefined : number(c.currentFinal);
  return {
    ...c,
    name: c.name ?? c.label ?? '',
    final,
    refer: Boolean(c.refer),
    expectedRefer: Boolean(c.expectedRefer ?? c.refer),
    passed: Boolean(c.passed),
    ...(currentFinal ? { currentFinal, changePct: Math.round(((final - currentFinal) / currentFinal) * 1000) / 10 } : {})
  };
}

function planCodeFrom(value: unknown): PlanCode | undefined {
  if (isPlanCode(value)) return value;
  if (value === 'Comprehensive') return 'COMP';
  if (value === 'Third Party Fire & Theft') return 'TPFT';
  if (value === 'Third Party') return 'TP';
  return undefined;
}

function addOnCodes(value: unknown): AddOnCode[] {
  const names = Object.entries(ADD_ON_NAMES);
  const values = Array.isArray(value) ? value : String(value ?? '').split(',');
  return [...new Set(values.flatMap((item) => {
    const text = typeof item === 'string' ? item.trim() : '';
    if (text in ADD_ON_NAMES) return [text as AddOnCode];
    const named = names.find(([, name]) => name === text)?.[0];
    return named ? [named as AddOnCode] : [];
  }))];
}

function maskedMobile(value: unknown): string {
  const digits = String(value ?? '').replace(/\D/g, '').replace(/^0/, '').replace(/^94/, '');
  return digits.length >= 6 ? `+94 ${digits.slice(0, 2)} ••• ${digits.slice(-4)}` : '';
}

function dateFromStart(startDate: string): string {
  const due = new Date(`${startDate}T00:00:00Z`);
  if (!Number.isFinite(due.getTime())) return startDate;
  due.setUTCMonth(due.getUTCMonth() + 1);
  return due.toISOString().slice(0, 10);
}

/** IBG-2026-01234 -> 1234: the request number is built from the WF-01 card id. */
export function cardIdOf(requestNo: string): string | null {
  const m = /^IBG-\d{4}-(\d{1,12})$/.exec(requestNo);
  return m ? String(Number(m[1])) : null;
}

/**
 * WorkHub24 mode.
 * Writes: WF-01/WF-03/WF-04 cards, ds_request, ds_quote, ds_policy, ds_pricing_version, ds_insurer and
 * ds_audit_log rows, task completions; each write drops the cached view of what it changed.
 * Reads: one datastore view per source through ViewRepository (all rows, cached 30 s, filtered here
 * by scope before anything is returned). WH24 views cannot read workflow cards, so requests come from
 * the ds_request mirror; a WF-01 card is fetched by cardId only when its own fields are needed, and a
 * referral's WF-03 card is found once through the openTasks (Tasks History) view. The backend never
 * creates or changes workflows or datastores; it refuses to start while any ID is TODO_FROM_REN.
 */
export class Wh24GatewayStore implements GatewayStore {
  readonly mode = 'wh24' as const;
  readonly views: ViewRepository;

  private readonly taskRetryMs: number;
  private readonly cardRetryMs: number;
  private readonly cardSettleMs: number;
  private readonly clock: () => number;
  /** Full JSON of each record (WorkHub24 text fields are too short for it). */
  readonly sidecar: JsonSidecar;

  constructor(private readonly rest: Wh24Rest, private readonly cfg: GatewayWh24Config, options: { ttlMs?: number; now?: () => number; taskRetryMs?: number; cardRetryMs?: number; cardSettleMs?: number; sidecarDir?: string } = {}) {
    this.taskRetryMs = options.taskRetryMs ?? 1_000;
    this.cardRetryMs = options.cardRetryMs ?? 2_000;
    this.cardSettleMs = options.cardSettleMs ?? 45_000;
    this.sidecar = new JsonSidecar(options.sidecarDir);
    this.clock = options.now ?? Date.now;
    const missing = placeholdersLeft(cfg);
    if (missing.length) {
      throw new Error(`GATEWAY_MODE=wh24 needs backend/config/gateway-wh24.json filled in (${missing.length} TODO_FROM_REN left, first: ${missing[0]}).`);
    }
    this.views = new ViewRepository(rest, cfg, options);
  }

  /**
   * JSON for a datastore text field, or undefined (left out of the row) when it is longer than datastoreJsonMax:
   * WorkHub24 rejects the whole write otherwise. Readers rebuild from the mapped columns and, for one request,
   * from the WF-01 card, which keeps the full JSON.
   */
  /**
   * A record's JSON: the backend's copy first (always the latest: a WorkHub24 field keeps an older short JSON once
   * the record outgrows it, seen live on a policy after an endorsement), else the WorkHub24 field, else {}.
   */
  private storedJson<T>(raw: unknown, kind: 'request' | 'policy' | 'version', key: string | undefined, label: string): T {
    for (const candidate of [this.sidecar.get(kind, key), raw]) {
      if (candidate === undefined || candidate === null || candidate === '') continue;
      try {
        return parseJson<T>(candidate, label);
      } catch {
        // try the next one
      }
    }
    console.warn(`WorkHub24 ${label} is unavailable; rebuilding from mapped fields.`);
    return {} as T;
  }

  /** Keeps the full JSON in the sidecar, and returns it for the WorkHub24 field only when it fits. */
  private keepJson(kind: 'request' | 'policy' | 'version', key: string, label: string, value: unknown): string | undefined {
    const json = JSON.stringify(value);
    if (json !== undefined) this.sidecar.put(kind, key, json);
    return this.dsJson(label, value);
  }

  private dsJson(label: string, value: unknown): string | undefined {
    const json = JSON.stringify(value);
    const max = this.cfg.datastoreJsonMax ?? DEFAULT_DATASTORE_JSON_MAX;
    if (json === undefined || json.length > max) {
      if (json !== undefined) console.warn(`WorkHub24 ${label}: ${json.length} characters is over ${max}; kept by the backend only.`);
      return undefined;
    }
    return json;
  }

  // ---------- requests (ds_request + WF-01 + ds_quote) ----------

  private wf01Fields(r: GatewayRequest): Record<string, unknown> {
    if (!isPersistedRequestStatus(r.status)) throw new Error(`Cannot write unsupported WF-01 status "${r.status}".`);
    return mapFields(this.cfg.fields['WF-01'], {
      requestNo: r.requestNo || undefined,
      status: r.status,
      requestJson: r.requestNo ? this.keepJson('request', r.requestNo, 'WF-01 requestJson', compactRequest(r)) : undefined,
      a_partnerCode: r.partnerCode,
      a_partnerName: r.partnerName,
      a_branch: r.branch,
      a_createdBy: r.createdBy.name,
      a_partnerEmail: r.partnerEmail ?? '',
      a_partnerMobile: r.partnerMobile ?? '',
      a_product: r.product,
      a_policyType: r.policyType,
      b_customerName: r.customer.name,
      b_customerNic: r.customer.nic,
      // The SMS gateway needs the same format as the sign-in SMS (SMS_MOBILE_FORMAT, default 94XXXXXXXXX).
      b_customerMobile: smsMobile(r.customer.mobile),
      b_customerEmail: r.customer.email ?? '',
      b_customerAddress: r.customer.address,
      c_vehicleCategory: r.vehicle.category,
      c_make: r.vehicle.make,
      c_model: r.vehicle.model,
      c_year: r.vehicle.year,
      c_value: r.vehicle.value,
      c_usage: r.vehicle.usage,
      c_registrationNo: r.vehicle.registrationNo,
      c_chassisNo: r.vehicle.chassisNo,
      c_engineNo: r.vehicle.engineNo,
      c_financeRef: r.finance.reference,
      d_insurerCode: r.quote.insurerCode,
      d_insurerName: r.quote.insurerName,
      d_insurerEmail: r.insurerEmail ?? '',
      d_plan: r.quote.planName,
      d_bindingMethod: r.bindingMethod ?? 'Portal',
      d_premium: r.referral?.revisedPremium ?? r.quote.final,
      d_sumInsured: r.quote.sumInsured ?? 0,
      d_addOns: r.addOns.join(', '),
      d_quoteRecordId: r.quoteRecordId,
      d_referralReasons: r.referral?.reasons.join('; ') ?? '',
      e_agreement: r.agreement,
      e_disagreement: r.referral?.disagreement ?? '',
      a_createdByEpf: r.createdBy.epfNo ?? '',
      ...this.coverNoteCardFields(r)
    });
  }

  /** Round 2 card fields: the cover note (g_coverNote*) and the document checklist (g_doc*), once they exist. */
  private coverNoteCardFields(r: GatewayRequest): Record<string, unknown> {
    return {
      ...(r.coverNote ? { g_coverNoteNo: r.coverNote.no, g_coverNoteUrl: r.coverNote.url, g_coverNoteAt: r.coverNote.at } : {}),
      ...(r.documentsStatus
        ? { g_docPhotos: r.documentsStatus.photos, g_docValuation: r.documentsStatus.valuation, g_docProposal: r.documentsStatus.proposal, g_docsUpdatedBy: r.documentsStatus.updatedBy ?? '' }
        : {})
    };
  }

  private requestFields(r: GatewayRequest): Record<string, unknown> {
    if (!isPersistedRequestStatus(r.status)) throw new Error(`Cannot write unsupported ds_request status "${r.status}".`);
    return { ...mapFields(this.cfg.fields.ds_request, {
      requestNo: r.requestNo,
      cardId: r.cardId ?? '',
      status: r.status,
      partnerCode: r.partnerCode,
      branch: r.branch,
      insurerCode: r.quote.insurerCode,
      customerName: r.customer.name,
      vehicleSummary: `${r.vehicle.make} ${r.vehicle.model} ${r.vehicle.year}`.trim(),
      plan: r.quote.planName,
      premium: r.referral?.revisedPremium ?? r.quote.final,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      referralCardId: r.referralCardId ?? '',
      coverNoteNo: r.coverNote?.no ?? '',
      coverNoteAt: r.coverNote?.at ?? '',
      // Dropdowns (Pending / Received): left unset until binding approval creates the checklist.
      docPhotos: r.documentsStatus?.photos,
      docValuation: r.documentsStatus?.valuation,
      docProposal: r.documentsStatus?.proposal,
      requestJson: this.keepJson('request', r.requestNo, 'ds_request requestJson', compactRequest(r))
    }), ...mapOptionalFields(this.cfg.fields.ds_request, {
      // Readable columns (optional keys).
      createdBy: r.createdBy.name,
      createdByEpf: r.createdBy.epfNo ?? ''
    }) };
  }

  private quoteFields(r: GatewayRequest): Record<string, unknown> {
    const reasons = r.referral?.reasons ?? r.quote.referral?.reasons ?? [];
    return { ...mapFields(this.cfg.fields.ds_quote, {
      requestNo: r.requestNo,
      insurerCode: r.quote.insurerCode,
      plan: r.quote.planName,
      premium: r.referral?.revisedPremium ?? r.quote.final,
      validUntil: r.quote.validUntil,
      pricingVersion: r.quote.pricingVersion,
      breakdownJson: this.dsJson('ds_quote breakdownJson', compactQuote(r.quote))
    }), ...mapOptionalFields(this.cfg.fields.ds_quote, {
      // Readable columns (optional keys).
      insurerName: r.quote.insurerName,
      lineOfBusiness: r.product ?? 'Motor',
      addOns: (r.quote.addOns ?? []).map((a) => a.name || ADD_ON_NAMES[a.code]).join(', '),
      sumInsured: r.quote.sumInsured ?? undefined,
      netPremium: r.quote.net,
      policyFee: r.quote.policyFee,
      taxesTotal: r.quote.taxes,
      referralFlag: reasons.length || r.referral ? 'Yes' : 'No',
      referralReason: reasons.join('; '),
      status: 'Selected',
      createdBy: r.createdBy.name
    }) };
  }

  async createRequest(request: Omit<GatewayRequest, 'requestNo'>): Promise<GatewayRequest> {
    const draft = { ...request, requestNo: '' } as GatewayRequest;
    try {
      const cardId = await this.rest.createCard(this.cfg.workflows['WF-01'], { title: `${draft.customer.name} · ${draft.vehicle.make} ${draft.vehicle.model}`, ...this.wf01Fields(draft) });
      const requestNo = `IBG-${request.createdAt.slice(0, 4)}-${cardId.padStart(5, '0')}`;
      const created: GatewayRequest = { ...draft, requestNo, cardId };
      created.requestRecordId = await this.rest.createRecord(this.cfg.datastores.ds_request, this.requestFields(created));
      created.quoteRecordId = await this.rest.createRecord(this.cfg.datastores.ds_quote, this.quoteFields(created));
      await this.rest.updateRecord(this.cfg.datastores.ds_request, created.requestRecordId, this.requestFields(created));
      await this.updateCardSettling(this.cfg.workflows['WF-01'], cardId, { title: requestNo, ...this.wf01Fields(created) });
      return created;
    } finally {
      this.views.invalidate('ds_request', 'ds_quote');
    }
  }

  /**
   * A card update while the workflow is still running automatic steps (just after the card is created or a task
   * is completed) is rejected (HTML page, HTTP 200); the same body is accepted moments later (seen live on WF-01
   * card 36). Every card update retries a rejected write for up to cardSettleMs.
   */
  private async updateCardSettling(workflowId: string, cardId: string, fields: Record<string, unknown>) {
    const deadline = this.clock() + this.cardSettleMs;
    for (let attempt = 1; ; attempt++) {
      try {
        await this.rest.updateCard(workflowId, cardId, fields);
        if (attempt > 1) console.warn(`WorkHub24 accepted the new card update on attempt ${attempt}.`);
        return;
      } catch (error) {
        if (!(error instanceof Wh24HttpError) || this.clock() >= deadline) throw error;
        await sleep(Math.max(0, Math.min(this.cardRetryMs, deadline - this.clock())));
      }
    }
  }

  /**
   * Saves only the card fields whose value differs from the card. WorkHub24 rejects a whole card update when it
   * touches a field that is read-only at the card's current step (seen live: the full save after consent, with the
   * card at "Binding Approval", was rejected; WF-01 had already set the status itself).
   * The card is read again before every retry, so a field the workflow sets itself (the status) drops out. If
   * WorkHub24 still refuses after cardSettleMs (seen live: card 42 after "Awaiting Policy Upload", when WF-01 had
   * ended), the save is a mirror of what WorkHub24 already accepted: the field names (never values) are logged and
   * the save goes on to the ds_request row. Task results are written by completeTask and still fail loudly.
   */
  private async updateCardChanges(workflowId: string, cardId: string, fields: Record<string, unknown>) {
    const deadline = this.clock() + this.cardSettleMs;
    let changed: Record<string, unknown> = {};
    for (let attempt = 1; ; attempt++) {
      const card = await this.rest.getCard(workflowId, cardId);
      changed = Object.fromEntries(Object.entries(fields).filter(([key, value]) => !sameCardValue(card[key], value)));
      if (!Object.keys(changed).length) return;
      try {
        await this.rest.updateCard(workflowId, cardId, changed);
        if (attempt > 1) console.warn(`WorkHub24 accepted the card save on attempt ${attempt}.`);
        return;
      } catch (error) {
        if (!(error instanceof Wh24HttpError)) throw error;
        if (this.clock() >= deadline) break;
        await sleep(Math.max(0, Math.min(this.cardRetryMs, deadline - this.clock())));
      }
    }
    console.warn(`WorkHub24 kept refusing the card save (${Object.keys(changed).join(', ')}); the ds_request row is updated.`);
  }

  private quoteFromRow(row: Record<string, unknown>, stored?: Partial<QuoteBreakdown>): QuoteBreakdown {
    const f = this.cfg.fields['WF-01'];
    const value = (designId: string) => row[f[designId]];
    const plan = planCodeFrom(value('d_plan')) ?? planCodeFrom(stored?.plan) ?? 'COMP';
    const insurerCode = str(value('d_insurerCode')) ?? stored?.insurerCode ?? '';
    const insurerName = str(value('d_insurerName')) ?? stored?.insurerName ?? insurerCode;
    const addOns = Array.isArray(stored?.addOns)
      ? stored.addOns.flatMap((addon) => {
          const code = addOnCodes([addon.code])[0];
          return code ? [{ code, name: ADD_ON_NAMES[code], amount: number(addon.amount), withTaxes: number(addon.withTaxes) }] : [];
        })
      : addOnCodes(value('d_addOns')).map((code) => ({ code, name: ADD_ON_NAMES[code], amount: 0, withTaxes: 0 }));
    const storedReferral = stored?.referral;
    const reasons = Array.isArray(storedReferral?.reasons)
      ? storedReferral.reasons
      : (str(value('d_referralReasons')) ?? '').split(';').map((reason) => reason.trim()).filter(Boolean);
    const storedLoadings = stored?.loadings;
    const sumInsuredValue = number(value('d_sumInsured'), number(stored?.sumInsured));
    const premium = number(value('d_premium'), number(stored?.final));

    return {
      insurerCode,
      insurerName,
      plan,
      planName: str(value('d_plan')) ?? PLAN_NAMES[plan],
      base: number(stored?.base),
      loadings: {
        commercialUse: number(storedLoadings?.commercialUse),
        vehicleAge: number(storedLoadings?.vehicleAge),
        youngDriver: number(storedLoadings?.youngDriver),
        claims: number(storedLoadings?.claims)
      },
      minimumTopUp: number(stored?.minimumTopUp),
      addOns,
      addOnTotal: number(stored?.addOnTotal),
      net: number(stored?.net, premium),
      policyFee: number(stored?.policyFee),
      vat: number(stored?.vat),
      sscl: number(stored?.sscl),
      roadSafetyLevy: number(stored?.roadSafetyLevy),
      taxes: number(stored?.taxes),
      final: premium,
      addOnPrices: Array.isArray(stored?.addOnPrices) ? stored.addOnPrices : [],
      referral: { refer: Boolean(storedReferral?.refer) || reasons.length > 0, reasons },
      vehicleAge: number(stored?.vehicleAge),
      validUntil: stored?.validUntil ?? '',
      pricingVersion: stored?.pricingVersion ?? '',
      sumInsured: plan === 'TP' ? null : sumInsuredValue || null,
      excess: number(stored?.excess),
      coverage: Array.isArray(stored?.coverage) ? stored.coverage : [],
      exclusions: Array.isArray(stored?.exclusions) ? stored.exclusions : [],
      pricingMethod: stored?.pricingMethod ?? 'Macro'
    };
  }

  private rowToRequest(row: Record<string, unknown>): GatewayRequest | null {
    const f = this.cfg.fields['WF-01'];
    const value = (designId: string) => row[f[designId]];
    const knownNo = str(value('requestNo')) ?? str(row.requestNo);
    const stored = this.storedJson<Partial<GatewayRequest>>(value('requestJson'), 'request', knownNo, 'WF-01 requestJson');
    const requestNo = knownNo ?? stored.requestNo;
    if (!requestNo) {
      console.warn('WorkHub24 WF-01 row has no requestNo; it cannot be reconstructed.');
      return null;
    }

    const year = /^IBG-(\d{4})-/.exec(requestNo)?.[1] ?? '1970';
    const createdAt = stored.createdAt ?? str(row.createdAt) ?? str(row.createdDate) ?? `${year}-01-01T00:00:00.000Z`;
    const updatedAt = stored.updatedAt ?? str(row.updatedAt) ?? createdAt;
    const partnerCode = str(value('a_partnerCode')) ?? stored.partnerCode ?? '';
    const partnerName = str(value('a_partnerName')) ?? stored.partnerName ?? '';
    const branch = str(value('a_branch')) ?? stored.branch ?? '';
    const customer = stored.customer ?? { name: '', nic: '', mobile: '', address: '' };
    const vehicle = stored.vehicle ?? { category: '', make: '', model: '', year: 0, value: 0, usage: 'Private' as const, registrationNo: '', chassisNo: '', engineNo: '' };
    const storedQuote = stored.quote;
    const statusValue = value('status');
    const status = isRequestStatus(statusValue) ? statusValue : stored.status ?? 'Quoting';
    const mappedAgreement = value('e_agreement');
    const agreement = mappedAgreement === 'Yes' || mappedAgreement === 'No' ? mappedAgreement : stored.agreement ?? 'Yes';
    const customerMobile = str(value('b_customerMobile')) ?? customer.mobile;
    const consentRounds = number(value('e_consentRound'), number(stored.consent?.rounds));
    const consentResult = value('e_consentResult');
    const referralReasons = (str(value('d_referralReasons')) ?? stored.referral?.reasons?.join('; ') ?? '')
      .split(';').map((reason) => reason.trim()).filter(Boolean);
    const storedReferral = stored.referral;
    const referral = storedReferral
      ? { ...storedReferral, reasons: referralReasons, disagreement: str(value('e_disagreement')) ?? storedReferral.disagreement }
      : status === 'Referred' || referralReasons.length
        ? {
            source: agreement === 'No' ? 'customer' as const : 'rules' as const,
            reasons: referralReasons,
            disagreement: str(value('e_disagreement')),
            referredAt: createdAt,
            dueBy: createdAt
          }
        : undefined;
    const createdByName = str(value('a_createdBy')) ?? stored.createdBy?.name ?? '';
    const documents = Array.isArray(stored.documents) ? stored.documents : [
      ['policy', 'Policy PDF', 'f_policyPdf'],
      ['card', 'Insurance card', 'f_insuranceCard'],
      ['qr', 'QR code', 'f_qrCode']
    ].flatMap(([kind, name, designId]) => {
      const url = str(value(designId!));
      return url ? [{
        kind: kind as GatewayRequest['documents'][number]['kind'],
        name: name!,
        size: 0,
        url,
        uploadedAt: updatedAt,
        uploadedBy: createdByName
      }] : [];
    });
    const policyTypeValue = value('a_policyType');
    const usageValue = value('c_usage');
    const plan = planCodeFrom(value('d_plan')) ?? planCodeFrom(storedQuote?.plan) ?? 'COMP';
    const addOns = addOnCodes(value('d_addOns')).length
      ? addOnCodes(value('d_addOns'))
      : stored.addOns ?? storedQuote?.addOns?.map((addon) => addon.code) ?? [];
    const masked = stored.consent?.maskedMobile ?? maskedMobile(customerMobile);
    const coverNoteNo = str(value('g_coverNoteNo')) ?? stored.coverNote?.no;
    const coverNote: CoverNote | undefined = coverNoteNo
      ? { no: coverNoteNo, url: str(value('g_coverNoteUrl')) ?? stored.coverNote?.url ?? '', at: str(value('g_coverNoteAt')) ?? stored.coverNote?.at ?? updatedAt }
      : undefined;
    const storedDocs = stored.documentsStatus;
    const docs = {
      photos: docState(value('g_docPhotos')) ?? storedDocs?.photos,
      valuation: docState(value('g_docValuation')) ?? storedDocs?.valuation,
      proposal: docState(value('g_docProposal')) ?? storedDocs?.proposal
    };
    const documentsStatus: DocumentsStatus | undefined = docs.photos || docs.valuation || docs.proposal || storedDocs
      ? {
          photos: docs.photos ?? 'Pending',
          valuation: docs.valuation ?? 'Pending',
          proposal: docs.proposal ?? 'Pending',
          updatedBy: str(value('g_docsUpdatedBy')) ?? storedDocs?.updatedBy,
          updatedAt: storedDocs?.updatedAt
        }
      : undefined;

    return {
      ...stored,
      requestNo,
      cardId: str(row[this.cfg.viewColumns.cardId]) ?? stored.cardId,
      quoteRecordId: str(value('d_quoteRecordId')) ?? stored.quoteRecordId,
      createdAt,
      updatedAt,
      createdBy: {
        userCode: stored.createdBy?.userCode ?? '',
        name: createdByName,
        ...((str(value('a_createdByEpf')) ?? stored.createdBy?.epfNo) ? { epfNo: str(value('a_createdByEpf')) ?? stored.createdBy?.epfNo } : {})
      },
      partnerCode,
      partnerName,
      branch,
      partnerEmail: str(value('a_partnerEmail')) ?? stored.partnerEmail,
      partnerMobile: str(value('a_partnerMobile')) ?? stored.partnerMobile,
      insurerEmail: str(value('d_insurerEmail')) ?? stored.insurerEmail,
      bindingMethod: value('d_bindingMethod') === 'API' ? 'API' : value('d_bindingMethod') === 'Portal' ? 'Portal' : stored.bindingMethod,
      product: (str(value('a_product')) as 'Motor' | undefined) ?? stored.product ?? 'Motor',
      policyType: isPolicyType(policyTypeValue) ? policyTypeValue : stored.policyType ?? 'Individual',
      prequal: stored.prequal ?? [],
      driverAge: number(stored.driverAge),
      claimsLast3Years: number(stored.claimsLast3Years),
      vehicle: {
        category: str(value('c_vehicleCategory')) ?? vehicle.category,
        make: str(value('c_make')) ?? vehicle.make,
        model: str(value('c_model')) ?? vehicle.model,
        year: number(value('c_year'), vehicle.year),
        value: number(value('c_value'), vehicle.value),
        // Requests stored before round 2 say "Business": read as Hiring.
        usage: normalizeUsage(usageValue) ?? normalizeUsage(vehicle.usage) ?? 'Private',
        registrationNo: str(value('c_registrationNo')) ?? vehicle.registrationNo,
        chassisNo: str(value('c_chassisNo')) ?? vehicle.chassisNo,
        engineNo: str(value('c_engineNo')) ?? vehicle.engineNo
      },
      customer: {
        name: str(value('b_customerName')) ?? customer.name,
        nic: str(value('b_customerNic')) ?? customer.nic,
        mobile: customerMobile,
        email: str(value('b_customerEmail')) ?? customer.email,
        address: str(value('b_customerAddress')) ?? customer.address
      },
      finance: {
        ...stored.finance,
        reference: str(value('c_financeRef')) ?? stored.finance?.reference ?? ''
      },
      quote: this.quoteFromRow(row, storedQuote),
      addOns,
      agreement,
      status,
      referral,
      consent: {
        maskedMobile: masked,
        rounds: consentRounds,
        attemptsLeft: number(stored.consent?.attemptsLeft, 3),
        sentAt: stored.consent?.sentAt,
        verifiedAt: stored.consent?.verifiedAt,
        result: consentResult === 'Verified' || consentResult === 'Failed' ? consentResult : stored.consent?.result
      },
      coverNote,
      documentsStatus,
      policyNo: str(value('f_policyNo')) ?? stored.policyNo,
      timeline: Array.isArray(stored.timeline) ? stored.timeline : [],
      documents
    };
  }

  private async allRequests(): Promise<GatewayRequest[]> {
    const rows = await this.views.rows('requests');
    return rows.map((row) => this.requestFromMirror(row)).filter((r): r is GatewayRequest => r !== null);
  }

  private requestFromMirror(row: Record<string, unknown>): GatewayRequest | null {
    const f = this.cfg.fields.ds_request;
    const value = (designId: string) => row[f[designId]];
    const requestNo = str(value('requestNo'));
    if (!requestNo) {
      console.warn('WorkHub24 ds_request row has no requestNo; it cannot be reconstructed.');
      return null;
    }

    const stored = this.storedJson<Partial<GatewayRequest>>(value('requestJson'), 'request', requestNo, 'ds_request requestJson');

    const wf = this.cfg.fields['WF-01'];
    const mappedStatus = value('status');
    const status = isPersistedRequestStatus(mappedStatus)
      ? mappedStatus
      : (isPersistedRequestStatus(stored.status) ? stored.status : 'Awaiting consent');
    const insurerCode = str(value('insurerCode')) ?? stored.quote?.insurerCode ?? '';
    const plan = str(value('plan')) ?? stored.quote?.planName ?? 'Comprehensive';
    const premium = number(value('premium'), number(stored.quote?.final));
    // vehicleSummary is "<make> <model words…> <year>"; only used when requestJson has no vehicle.
    const summary = (str(value('vehicleSummary')) ?? '').split(/\s+/).filter(Boolean);
    const summaryYear = /^\d{4}$/.test(summary.at(-1) ?? '') ? summary.pop() : undefined;
    const vehicleFromSummary = stored.vehicle ? {} : {
      [wf.c_make]: summary[0],
      [wf.c_model]: summary.slice(1).join(' ') || undefined,
      [wf.c_year]: summaryYear
    };
    const synthetic: Record<string, unknown> = {
      ...vehicleFromSummary,
      [wf.requestNo]: requestNo,
      [wf.status]: status,
      [wf.requestJson]: JSON.stringify(stored),
      [wf.a_partnerCode]: value('partnerCode'),
      [wf.a_branch]: value('branch'),
      [wf.b_customerName]: value('customerName'),
      [wf.d_insurerCode]: insurerCode,
      [wf.d_plan]: plan,
      [wf.d_premium]: premium,
      [wf.g_coverNoteNo]: value('coverNoteNo'),
      [wf.g_coverNoteAt]: value('coverNoteAt'),
      [wf.g_docPhotos]: value('docPhotos'),
      [wf.g_docValuation]: value('docValuation'),
      [wf.g_docProposal]: value('docProposal'),
      [this.cfg.viewColumns.cardId]: value('cardId')
    };
    const request = this.rowToRequest(synthetic);
    if (!request) return null;
    request.requestNo = requestNo;
    request.cardId = str(value('cardId')) ?? stored.cardId;
    request.requestRecordId = str(row[this.cfg.viewColumns.recordId]) ?? stored.requestRecordId;
    request.referralCardId = str(value('referralCardId')) ?? stored.referralCardId;
    request.partnerCode = str(value('partnerCode')) ?? request.partnerCode;
    request.branch = str(value('branch')) ?? request.branch;
    request.customer.name = str(value('customerName')) ?? request.customer.name;
    request.quote.insurerCode = insurerCode;
    request.quote.final = premium;
    request.quote.planName = plan;
    request.status = status;
    request.createdAt = str(value('createdAt')) ?? request.createdAt;
    request.updatedAt = str(value('updatedAt')) ?? request.updatedAt;
    return request;
  }

  /** One request: find it in ds_request, then GET its WF-01 card by the mapped cardId. */
  async getRequest(requestNo: string) {
    const row = (await this.views.rows('requests')).find((candidate) =>
      String(candidate[this.cfg.fields.ds_request.requestNo] ?? '') === requestNo);
    if (!row) return null;
    const mirror = this.requestFromMirror(row);
    if (!mirror) return null;
    const cardId = mirror.cardId;
    if (!cardId) return mirror;
    const card = await this.rest.getCard(this.cfg.workflows['WF-01'], cardId);
    const request = this.rowToRequest({
      ...card,
      [this.cfg.viewColumns.cardId]: cardId,
      [this.cfg.fields['WF-01'].requestJson]: card[this.cfg.fields['WF-01'].requestJson] ?? row[this.cfg.fields.ds_request.requestJson],
      [this.cfg.fields['WF-01'].requestNo]: requestNo
    });
    if (!request) return mirror;
    request.requestRecordId = mirror.requestRecordId;
    request.referralCardId = mirror.referralCardId;
    return request;
  }

  async listRequests(scope: Scope, filter: RowFilter = {}) {
    return filterRequests(await this.allRequests(), scope, filter);
  }

  async listQuotes(scope: Scope): Promise<StoredQuote[]> {
    const f = this.cfg.fields.ds_quote;
    const quotes = (await this.views.rows('quotes')).map((row) => ({
      requestNo: String(row[f.requestNo] ?? ''),
      insurerCode: String(row[f.insurerCode] ?? ''),
      plan: String(row[f.plan] ?? ''),
      premium: Number(row[f.premium] ?? 0),
      validUntil: String(row[f.validUntil] ?? ''),
      pricingVersion: String(row[f.pricingVersion] ?? '')
    }));
    if (scope.kind === 'asib') return quotes;
    if (scope.kind === 'insurer') return scope.insurerCode ? quotes.filter((q) => q.insurerCode === scope.insurerCode) : [];
    // ds_quote has no partner columns: a partner gets the quotes of its own (scoped) requests.
    const mine = new Set((await this.listRequests(scope)).map((r) => r.requestNo));
    return quotes.filter((q) => mine.has(q.requestNo));
  }

  async saveRequest(request: GatewayRequest) {
    if (!request.cardId) throw new Error(`Request ${request.requestNo} has no WF-01 card id.`);
    if (!request.requestRecordId) throw new Error(`Request ${request.requestNo} has no ds_request record id.`);
    try {
      await this.updateCardChanges(this.cfg.workflows['WF-01'], request.cardId, this.wf01Fields(request));
      await this.rest.updateRecord(this.cfg.datastores.ds_request, request.requestRecordId, this.requestFields(request));
      if (request.quoteRecordId) await this.rest.updateRecord(this.cfg.datastores.ds_quote, request.quoteRecordId, this.quoteFields(request));
    } finally {
      this.views.invalidate('ds_request', 'ds_quote');
    }
  }

  async writeConsentCode(request: GatewayRequest, code: string) {
    if (!request.cardId) throw new Error(`Request ${request.requestNo} has no WF-01 card id.`);
    if (!request.requestRecordId) throw new Error(`Request ${request.requestNo} has no ds_request record id.`);
    try {
      await this.updateCardSettling(this.cfg.workflows['WF-01'], request.cardId, mapFields(this.cfg.fields['WF-01'], { e_consentCode: code, e_consentRound: request.consent.rounds }));
      await this.rest.updateRecord(this.cfg.datastores.ds_request, request.requestRecordId, this.requestFields(request));
    } finally {
      this.views.invalidate('ds_request');
    }
  }

  async completeInitialConsentSend(request: GatewayRequest, comment: string) {
    await this.completeTask({
      workflow: 'WF-01',
      ref: request.requestNo,
      taskName: this.cfg.tasks['WF-01'].consentSend,
      action: 'DONE',
      comment,
      fields: {}
    });
  }

  // ---------- tasks ----------

  private async cardFor(task: TaskCompletion): Promise<string> {
    if (task.workflow === 'WF-04') {
      const version = await this.getPricingVersion(task.ref);
      if (!version?.cardId) throw new ApiError('NOT_READY', 'This pricing version has no WF-04 card yet.');
      return version.cardId;
    }
    if (task.workflow === 'WF-03') {
      const requestFields = this.cfg.fields.ds_request;
      const requestRow = (await this.views.rows('requests')).find((row) =>
        String(row[requestFields.requestNo] ?? '') === task.ref);
      if (!requestRow) throw new ApiError('LINK_INVALID', 'Request not found.');
      const cachedId = str(requestRow[requestFields.referralCardId]);
      if (cachedId) return cachedId;

      const workflowId = this.cfg.workflows['WF-03'];
      const tasks = await this.views.query('openTasks', {
        Workflow_Id: workflowId,
        Task_Name: this.cfg.tasks['WF-03'].review
      });
      const columns = this.cfg.viewColumns;
      const openTasks = openTaskRows(tasks.map((row) => ({
        ...row,
        completedDate: row[columns.taskCompletedDate],
        status: row[columns.taskStatus]
      })));
      const requestNoKey = this.cfg.fields['WF-03'].requestNo;
      for (const taskRow of openTasks) {
        const candidateId = str(taskRow[columns.taskCardId]);
        if (!candidateId) continue;
        const candidate = await this.rest.getCard(workflowId, candidateId);
        if (String(candidate[requestNoKey] ?? '') !== task.ref) continue;
        const request = this.requestFromMirror(requestRow);
        if (!request?.requestRecordId) throw new Error(`Request ${task.ref} has no ds_request record id.`);
        request.referralCardId = candidateId;
        await this.rest.updateRecord(this.cfg.datastores.ds_request, request.requestRecordId, this.requestFields(request));
        this.views.invalidate('ds_request');
        return candidateId;
      }
      throw new ApiError('PENDING', 'WorkHub24 has not opened the underwriting referral yet. Try again in a moment.');
    }
    const id = cardIdOf(task.ref);
    if (!id) throw new ApiError('LINK_INVALID', 'Request not found.');
    return id;
  }

  async completeTask(task: TaskCompletion) {
    const workflowId = this.cfg.workflows[task.workflow];
    const cardId = await this.cardFor(task);
    try {
      if (Object.keys(task.fields).length) {
        await this.updateCardSettling(workflowId, cardId, mapFields(this.cfg.fields[task.workflow], task.fields));
      }
      // The task-history view keeps its Card_id / Task_Name / Workflow_Id placeholders; never cached.
      let taskId = await this.rest.openTaskId(this.cfg.views.taskHistory, workflowId, cardId, task.taskName);
      // Some tasks open a moment later (WF-01 "Awaiting Referral Decision" after WF-03 ends): retry until waitMs.
      const deadline = this.clock() + (task.waitMs ?? 0);
      while (!taskId && this.clock() < deadline) {
        await sleep(Math.max(0, Math.min(this.taskRetryMs, deadline - this.clock())));
        taskId = await this.rest.openTaskId(this.cfg.views.taskHistory, workflowId, cardId, task.taskName);
      }
      if (!taskId) throw new ApiError('PENDING', `WorkHub24 has not opened "${task.taskName}" yet. Try again in a moment.`);
      await this.rest.completeTask(taskId, task.action, task.comment);
    } finally {
      this.views.invalidate(task.workflow);
    }
  }

  // ---------- policies (ds_policy) ----------

  private policyFields(p: Policy) {
    return { ...mapFields(this.cfg.fields.ds_policy, {
      policyNo: p.policyNo,
      requestNo: p.requestNo,
      insurerCode: p.insurerCode,
      partnerCode: p.partnerCode,
      branch: p.branch,
      startDate: p.startDate,
      endDate: p.endDate,
      premium: p.premium,
      paymentStatus: paymentStatusOut(p.paymentStatus),
      policyStatus: p.policyStatus,
      lastUpdatedAt: p.lastUpdatedAt,
      lastUpdatedBy: p.lastUpdatedBy,
      updateSource: p.updateSource,
      policyJson: this.keepJson('policy', p.policyNo, 'ds_policy policyJson', compactPolicy(p))
    }), ...mapOptionalFields(this.cfg.fields.ds_policy, {
      // Readable columns (optional keys).
      insurerName: p.insurerName,
      customerName: p.customerName,
      nicOrBrNo: p.customerNic,
      vehicleSummary: [p.vehicle, p.registrationNo].filter(Boolean).join(' · '),
      plan: p.plan,
      sumInsured: p.sumInsured ?? undefined,
      renewalDueDate: p.endDate,
      lineOfBusiness: 'Motor'
    }) };
  }

  async createPolicy(policy: Policy) {
    try {
      policy.recordId = await this.rest.createRecord(this.cfg.datastores.ds_policy, this.policyFields(policy));
    } finally {
      this.views.invalidate('ds_policy');
    }
  }

  async savePolicy(policy: Policy) {
    if (!policy.recordId) throw new Error(`Policy ${policy.policyNo} has no ds_policy record id.`);
    try {
      await this.rest.updateRecord(this.cfg.datastores.ds_policy, policy.recordId, this.policyFields(policy));
    } finally {
      this.views.invalidate('ds_policy');
    }
  }

  private policyFromRow(row: Record<string, unknown>, requests: Map<string, GatewayRequest>): Policy | null {
    const f = this.cfg.fields.ds_policy;
    const value = (designId: string) => row[f[designId]];
    const stored = this.storedJson<Partial<Policy>>(value('policyJson'), 'policy', str(value('policyNo')), 'ds_policy policyJson');

    const requestNo = str(value('requestNo')) ?? stored.requestNo ?? '';
    const policyNo = str(value('policyNo')) ?? stored.policyNo ?? '';
    if (!requestNo || !policyNo) {
      console.warn('WorkHub24 ds_policy row is missing its request or policy number; it cannot be reconstructed.');
      return null;
    }
    const request = requests.get(requestNo);
    const startDate = str(value('startDate')) ?? stored.startDate ?? '';
    const planCode = planCodeFrom(stored.planCode) ?? request?.quote.plan ?? 'COMP';
    const issuedEvent = request?.timeline.find((event) => event.key === 'issued');
    const paymentStatusValue = value('paymentStatus');
    const issuedAt = stored.issuedAt ?? issuedEvent?.at ?? request?.updatedAt ?? '';
    const issuedBy = stored.issuedBy ?? issuedEvent?.by ?? request?.createdBy.name ?? '';

    return {
      ...stored,
      policyNo,
      recordId: str(row[this.cfg.viewColumns.recordId]) ?? stored.recordId,
      requestNo,
      insurerCode: str(value('insurerCode')) ?? stored.insurerCode ?? request?.quote.insurerCode ?? '',
      insurerName: stored.insurerName ?? request?.quote.insurerName ?? '',
      partnerCode: str(value('partnerCode')) ?? stored.partnerCode ?? request?.partnerCode ?? '',
      partnerName: stored.partnerName ?? request?.partnerName ?? '',
      branch: str(value('branch')) ?? stored.branch ?? request?.branch ?? '',
      customerName: stored.customerName ?? request?.customer.name ?? '',
      customerNic: str(value('nicOrBrNo')) ?? stored.customerNic ?? request?.customer.nic,
      vehicle: stored.vehicle ?? (request ? `${request.vehicle.make} ${request.vehicle.model}`.trim() : ''),
      registrationNo: stored.registrationNo ?? request?.vehicle.registrationNo ?? '',
      plan: stored.plan ?? request?.quote.planName ?? PLAN_NAMES[planCode],
      planCode,
      premium: number(value('premium'), number(stored.premium)),
      sumInsured: stored.sumInsured ?? request?.quote.sumInsured ?? null,
      excess: number(stored.excess, number(request?.quote.excess)),
      addOns: Array.isArray(stored.addOns) ? stored.addOns : request?.quote.addOns.map((addon) => addon.name) ?? [],
      startDate,
      endDate: str(value('endDate')) ?? stored.endDate ?? '',
      paymentStatus: paymentStatusIn(paymentStatusValue) ?? paymentStatusIn(stored.paymentStatus) ?? 'Payment pending',
      paymentDue: stored.paymentDue ?? dateFromStart(startDate),
      documents: Array.isArray(stored.documents) ? stored.documents : request?.documents ?? [],
      issuedAt,
      issuedBy,
      policyStatus: policyStatusOf(value('policyStatus')) ?? policyStatusOf(stored.policyStatus) ?? 'Active',
      lastUpdatedAt: str(value('lastUpdatedAt')) ?? stored.lastUpdatedAt ?? issuedAt,
      lastUpdatedBy: str(value('lastUpdatedBy')) ?? stored.lastUpdatedBy ?? issuedBy,
      updateSource: updateSourceOf(value('updateSource')) ?? updateSourceOf(stored.updateSource) ?? 'Issued',
      history: Array.isArray(stored.history) ? stored.history : []
    };
  }

  private async allPolicies(): Promise<Policy[]> {
    const [rows, requests] = await Promise.all([this.views.rows('policies'), this.allRequests()]);
    const requestsByNo = new Map(requests.map((request) => [request.requestNo, request]));
    return rows.map((row) => this.policyFromRow(row, requestsByNo)).filter((policy): policy is Policy => policy !== null);
  }

  async getPolicy(policyNo: string) {
    return (await this.allPolicies()).find((p) => p.policyNo === policyNo) ?? null;
  }

  async listPolicies(scope: Scope, filter: RowFilter = {}) {
    return filterPolicies(await this.allPolicies(), scope, filter);
  }

  // ---------- pricing versions (ds_pricing_version + WF-04) ----------

  private versionRecordFields(v: PricingVersion) {
    return {
      ...mapFields(this.cfg.fields.ds_pricing_version, { versionId: v.id, insurerCode: v.insurerCode, version: v.version, status: v.status, versionJson: this.keepJson('version', v.id, 'ds_pricing_version versionJson', compactPricingVersion(v)) }),
      ...mapOptionalFields(this.cfg.fields.ds_pricing_version, {
        // Readable columns (optional keys).
        fileName: v.fileName,
        uploadedAt: v.uploadedAt,
        approvedAt: v.approvedAt,
        testSummary: `${v.test.passed} of ${v.test.total} passed`,
        wf04CardId: v.cardId && Number.isFinite(Number(v.cardId)) ? Number(v.cardId) : undefined,
        lineOfBusiness: 'Motor'
      })
    };
  }

  private versionCardFields(v: PricingVersion) {
    return mapFields(this.cfg.fields['WF-04'], {
      versionId: v.id,
      insurerCode: v.insurerCode,
      version: v.version,
      fileUrl: v.fileRef ?? v.fileUrl ?? '',
      // Dropdown (Passed / Failed); the per-case results stay in versionJson.
      testResult: v.test.failed ? 'Failed' : 'Passed',
      uploadedBy: v.uploadedBy.name,
      approvedBy: v.approvedBy?.name ?? '',
      versionJson: this.keepJson('version', v.id, 'WF-04 versionJson', compactPricingVersion(v))
    });
  }

  async createPricingVersion(version: PricingVersion) {
    const created = { ...version };
    try {
      created.recordId = await this.rest.createRecord(this.cfg.datastores.ds_pricing_version, this.versionRecordFields(created));
      created.cardId = await this.rest.createCard(this.cfg.workflows['WF-04'], { title: `${created.insurerName} ${created.version}`, ...this.versionCardFields(created) });
      // Written again so the row's JSON carries its own record and WF-04 card ids.
      await this.rest.updateRecord(this.cfg.datastores.ds_pricing_version, created.recordId, this.versionRecordFields(created));
      return created;
    } finally {
      this.views.invalidate('ds_pricing_version');
    }
  }

  async listPricingVersions() {
    return (await this.views.rows('pricingVersions')).flatMap((row) => {
      const f = this.cfg.fields.ds_pricing_version;
      const value = (designId: string) => row[f[designId]];
      const stored = this.storedJson<Partial<PricingVersion>>(value('versionJson'), 'version', str(value('versionId')), 'ds_pricing_version versionJson');
      const id = str(value('versionId')) ?? stored.id;
      if (!id) {
        console.warn('WorkHub24 ds_pricing_version row has no versionId; it cannot be reconstructed.');
        return [];
      }
      const status = value('status');
      const insurerCode = str(value('insurerCode')) ?? stored.insurerCode ?? '';
      return [{
        ...stored,
        id,
        recordId: str(row[this.cfg.viewColumns.recordId]) ?? stored.recordId,
        insurerCode,
        insurerName: stored.insurerName ?? insurerCode,
        version: str(value('version')) ?? stored.version ?? '',
        fileName: stored.fileName ?? '',
        uploadedBy: stored.uploadedBy ?? { userCode: '', name: 'Unknown' },
        uploadedAt: stored.uploadedAt ?? '',
        test: stored.test
          ? { ...stored.test, cases: (stored.test.cases ?? []).map(expandCase) }
          : { passed: 0, failed: 0, total: 0, largestChange: 'Stored test details unavailable', cases: [] },
        status: isVersionStatus(status) ? status : isVersionStatus(stored.status) ? stored.status : 'Failed'
      }];
    });
  }

  async getPricingVersion(id: string) {
    return (await this.listPricingVersions()).find((v) => v.id === id) ?? null;
  }

  async savePricingVersion(version: PricingVersion) {
    try {
      if (version.recordId) await this.rest.updateRecord(this.cfg.datastores.ds_pricing_version, version.recordId, this.versionRecordFields(version));
      if (version.cardId) await this.updateCardSettling(this.cfg.workflows['WF-04'], version.cardId, this.versionCardFields(version));
    } finally {
      this.views.invalidate('ds_pricing_version');
    }
  }

  // ---------- audit (ds_audit_log) ----------

  async audit(entry: AuditEntry) {
    try {
      const { userCode, recordType, ...core } = entry;
      await this.rest.createRecord(this.cfg.datastores.ds_audit_log, { ...mapFields(this.cfg.fields.ds_audit_log, core), ...mapOptionalFields(this.cfg.fields.ds_audit_log, { userCode, recordType }) });
    } finally {
      this.views.invalidate('ds_audit_log');
    }
  }

  async listAudit(filter: RowFilter = {}) {
    const f = this.cfg.fields.ds_audit_log;
    const rows = (await this.views.rows('auditLog')).map((row) => ({
      at: String(row[f.at] ?? ''),
      who: String(row[f.who] ?? ''),
      role: String(row[f.role] ?? ''),
      action: String(row[f.action] ?? ''),
      record: String(row[f.record] ?? ''),
      details: String(row[f.details] ?? '')
    }));
    return filterAudit(rows, filter).sort((a, b) => b.at.localeCompare(a.at));
  }

  // ---------- insurers (ds_insurer) ----------

  async loadInsurers() {
    const f = this.cfg.fields.ds_insurer;
    const out: Record<string, InsurerSettingsPatch> = {};
    for (const row of await this.views.rows('insurers')) {
      const code = str(row[f.code]);
      if (!code) continue;
      const pricing = str(row[f.pricingMethod]);
      const binding = str(row[f.bindingMethod]);
      out[code] = {
        name: str(row[f.name]),
        active: yes(row[f.active]),
        ...(pricing === 'API' || pricing === 'Macro' ? { pricingMethod: pricing } : {}),
        ...(binding === 'API' || binding === 'Portal' ? { bindingMethod: binding } : {}),
        quoteApiUrl: str(row[f.quoteApiUrl]) ?? '',
        contactEmail: str(row[f.contactEmail]),
        acceptReferrals: yes(row[f.acceptReferrals]),
        ...(Number(row[f.referralHours]) > 0 ? { referralHours: Number(row[f.referralHours]) } : {}),
        // Empty keeps the gateway-insurers.json rate.
        ...(f.partnerCommissionPct && String(row[f.partnerCommissionPct] ?? '').trim() !== '' && Number.isFinite(Number(row[f.partnerCommissionPct]))
          ? { partnerCommissionPct: Number(row[f.partnerCommissionPct]) }
          : {})
      };
      for (const k of Object.keys(out[code]) as (keyof InsurerSettingsPatch)[]) if (out[code][k] === undefined) delete out[code][k];
    }
    return out;
  }

  async saveInsurer(code: string, patch: InsurerSettingsPatch) {
    const f = this.cfg.fields.ds_insurer;
    const row = (await this.views.rows('insurers')).find((r) => String(r[f.code] ?? '') === code);
    const recordId = str(row?.[this.cfg.viewColumns.recordId]);
    if (!recordId) throw new ApiError('LINK_INVALID', 'Insurer not found in WorkHub24.');
    const values: Record<string, unknown> = { ...patch };
    if (patch.active !== undefined) values.active = patch.active ? 'Yes' : 'No';
    if (patch.acceptReferrals !== undefined) values.acceptReferrals = patch.acceptReferrals ? 'Yes' : 'No';
    try {
      await this.rest.updateRecord(this.cfg.datastores.ds_insurer, recordId, mapFields(f, values));
    } finally {
      this.views.invalidate('ds_insurer');
    }
  }
}
