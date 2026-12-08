import { ApiError } from '../../errors.js';
import { filterAudit, filterPolicies, filterRequests, type RowFilter } from '../filters.js';
import type { GatewayStore, InsurerSettingsPatch, StoredQuote, TaskCompletion } from '../store.js';
import type { AuditEntry, GatewayRequest, Policy, PricingVersion, Scope } from '../types.js';
import { mapFields, placeholdersLeft, type GatewayWh24Config } from './gatewayConfig.js';
import { ViewRepository } from './repository.js';
import type { Wh24Rest } from './rest.js';

function parseJson<T>(raw: unknown, what: string): T {
  if (raw && typeof raw === 'object') return raw as T;
  if (typeof raw !== 'string' || !raw) throw new Error(`WorkHub24 row has no ${what}.`);
  return JSON.parse(raw) as T;
}

const str = (v: unknown) => (v === null || v === undefined || v === '' ? undefined : String(v));
const yes = (v: unknown) => v === true || /^(yes|true|1)$/i.test(String(v ?? ''));

/** IBG-2026-01234 -> 1234: the request number is built from the WF-01 card id. */
export function cardIdOf(requestNo: string): string | null {
  const m = /^IBG-\d{4}-(\d{1,12})$/.exec(requestNo);
  return m ? String(Number(m[1])) : null;
}

/**
 * WorkHub24 mode.
 * Writes: WF-01/WF-03/WF-04 cards, ds_quote, ds_policy, ds_pricing_version, ds_insurer and
 * ds_audit_log rows, task completions; each write drops the cached view of what it changed.
 * Reads: one view per source through ViewRepository (all rows, cached 30 s, filtered here by
 * scope before anything is returned), and a single request by GET card. The backend never
 * creates or changes workflows or datastores; it refuses to start while any ID is TODO_FROM_REN.
 */
export class Wh24GatewayStore implements GatewayStore {
  readonly mode = 'wh24' as const;
  readonly views: ViewRepository;

  constructor(private readonly rest: Wh24Rest, private readonly cfg: GatewayWh24Config, options: { ttlMs?: number; now?: () => number } = {}) {
    const missing = placeholdersLeft(cfg);
    if (missing.length) {
      throw new Error(`GATEWAY_MODE=wh24 needs backend/config/gateway-wh24.json filled in (${missing.length} TODO_FROM_REN left, first: ${missing[0]}).`);
    }
    this.views = new ViewRepository(rest, cfg, options);
  }

  // ---------- requests (WF-01 + ds_quote) ----------

  private wf01Fields(r: GatewayRequest): Record<string, unknown> {
    return mapFields(this.cfg.fields['WF-01'], {
      requestNo: r.requestNo || undefined,
      status: r.status,
      requestJson: r.requestNo ? JSON.stringify(r) : undefined,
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
      b_customerMobile: r.customer.mobile,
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
      e_disagreement: r.referral?.disagreement ?? ''
    });
  }

  private quoteFields(r: GatewayRequest): Record<string, unknown> {
    return mapFields(this.cfg.fields.ds_quote, {
      requestNo: r.requestNo,
      insurerCode: r.quote.insurerCode,
      plan: r.quote.planName,
      premium: r.referral?.revisedPremium ?? r.quote.final,
      validUntil: r.quote.validUntil,
      pricingVersion: r.quote.pricingVersion,
      breakdownJson: JSON.stringify(r.quote)
    });
  }

  async createRequest(request: Omit<GatewayRequest, 'requestNo'>): Promise<GatewayRequest> {
    const draft = { ...request, requestNo: '' } as GatewayRequest;
    try {
      const cardId = await this.rest.createCard(this.cfg.workflows['WF-01'], { title: `${draft.customer.name} · ${draft.vehicle.make} ${draft.vehicle.model}`, ...this.wf01Fields(draft) });
      const requestNo = `IBG-${request.createdAt.slice(0, 4)}-${cardId.padStart(5, '0')}`;
      const created: GatewayRequest = { ...draft, requestNo, cardId };
      created.quoteRecordId = await this.rest.createRecord(this.cfg.datastores.ds_quote, this.quoteFields(created));
      await this.rest.updateCard(this.cfg.workflows['WF-01'], cardId, { title: requestNo, ...this.wf01Fields(created) });
      return created;
    } finally {
      this.views.invalidate('WF-01', 'ds_quote');
    }
  }

  private rowToRequest(row: Record<string, unknown>): GatewayRequest | null {
    try {
      const request = parseJson<GatewayRequest>(row[this.cfg.fields['WF-01'].requestJson], 'request JSON');
      return { ...request, cardId: str(row[this.cfg.viewColumns.cardId]) ?? request.cardId };
    } catch {
      // A card created outside the gateway (or before its JSON was written) is skipped.
      return null;
    }
  }

  private async allRequests(): Promise<GatewayRequest[]> {
    const rows = await this.views.rows('requests');
    return rows.map((row) => this.rowToRequest(row)).filter((r): r is GatewayRequest => r !== null);
  }

  /** One request: GET the WF-01 card by the id inside the request number (no view). */
  async getRequest(requestNo: string) {
    const cardId = cardIdOf(requestNo);
    if (!cardId) return null;
    let card: Record<string, unknown>;
    try {
      card = await this.rest.getCard(this.cfg.workflows['WF-01'], cardId);
    } catch {
      return null;
    }
    const request = this.rowToRequest({ ...card, [this.cfg.viewColumns.cardId]: cardId });
    return request && request.requestNo === requestNo ? request : null;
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
    try {
      await this.rest.updateCard(this.cfg.workflows['WF-01'], request.cardId, this.wf01Fields(request));
      if (request.quoteRecordId) await this.rest.updateRecord(this.cfg.datastores.ds_quote, request.quoteRecordId, this.quoteFields(request));
    } finally {
      this.views.invalidate('WF-01', 'ds_quote');
    }
  }

  async writeConsentCode(request: GatewayRequest, code: string) {
    if (!request.cardId) throw new Error(`Request ${request.requestNo} has no WF-01 card id.`);
    try {
      await this.rest.updateCard(this.cfg.workflows['WF-01'], request.cardId, mapFields(this.cfg.fields['WF-01'], { e_consentCode: code, e_consentRound: request.consent.rounds }));
    } finally {
      this.views.invalidate('WF-01');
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
      const key = this.cfg.fields['WF-03'].requestNo;
      // Referrals view: every WF-03 card; the one for this request is found here.
      const row = (await this.views.rows('referrals')).find((r) => String(r[key] ?? '') === task.ref);
      const id = str(row?.[this.cfg.viewColumns.cardId]);
      if (!id) {
        this.views.invalidate('WF-03');
        throw new ApiError('PENDING', 'WorkHub24 has not opened the underwriting referral yet. Try again in a moment.');
      }
      return id;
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
        await this.rest.updateCard(workflowId, cardId, mapFields(this.cfg.fields[task.workflow], task.fields));
      }
      // The task-history view keeps its Card_id / Task_Name / Workflow_Id placeholders; never cached.
      const taskId = await this.rest.openTaskId(this.cfg.views.taskHistory, workflowId, cardId, task.taskName);
      if (!taskId) throw new ApiError('PENDING', `WorkHub24 has not opened "${task.taskName}" yet. Try again in a moment.`);
      await this.rest.completeTask(taskId, task.action, task.comment);
    } finally {
      this.views.invalidate(task.workflow);
    }
  }

  // ---------- policies (ds_policy) ----------

  private policyFields(p: Policy) {
    return mapFields(this.cfg.fields.ds_policy, {
      policyNo: p.policyNo,
      requestNo: p.requestNo,
      insurerCode: p.insurerCode,
      partnerCode: p.partnerCode,
      branch: p.branch,
      startDate: p.startDate,
      endDate: p.endDate,
      premium: p.premium,
      paymentStatus: p.paymentStatus,
      policyJson: JSON.stringify(p)
    });
  }

  async createPolicy(policy: Policy) {
    try {
      policy.recordId = await this.rest.createRecord(this.cfg.datastores.ds_policy, this.policyFields(policy));
    } finally {
      this.views.invalidate('ds_policy');
    }
  }

  private async allPolicies(): Promise<Policy[]> {
    return (await this.views.rows('policies')).flatMap((row) => {
      try {
        const p = parseJson<Policy>(row[this.cfg.fields.ds_policy.policyJson], 'policy JSON');
        return [{ ...p, recordId: str(row[this.cfg.viewColumns.recordId]) ?? p.recordId }];
      } catch {
        return [];
      }
    });
  }

  async getPolicy(policyNo: string) {
    return (await this.allPolicies()).find((p) => p.policyNo === policyNo) ?? null;
  }

  async listPolicies(scope: Scope, filter: RowFilter = {}) {
    return filterPolicies(await this.allPolicies(), scope, filter);
  }

  // ---------- pricing versions (ds_pricing_version + WF-04) ----------

  private versionRecordFields(v: PricingVersion) {
    return mapFields(this.cfg.fields.ds_pricing_version, { versionId: v.id, insurerCode: v.insurerCode, version: v.version, status: v.status, versionJson: JSON.stringify(v) });
  }

  private versionCardFields(v: PricingVersion) {
    return mapFields(this.cfg.fields['WF-04'], {
      versionId: v.id,
      insurerCode: v.insurerCode,
      version: v.version,
      fileUrl: v.fileRef ?? v.fileUrl ?? '',
      testResult: `${v.test.passed} of ${v.test.total} passed`,
      uploadedBy: v.uploadedBy.name,
      approvedBy: v.approvedBy?.name ?? '',
      versionJson: JSON.stringify(v)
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
      try {
        const v = parseJson<PricingVersion>(row[this.cfg.fields.ds_pricing_version.versionJson], 'version JSON');
        return [{ ...v, recordId: str(row[this.cfg.viewColumns.recordId]) ?? v.recordId }];
      } catch {
        return [];
      }
    });
  }

  async getPricingVersion(id: string) {
    return (await this.listPricingVersions()).find((v) => v.id === id) ?? null;
  }

  async savePricingVersion(version: PricingVersion) {
    try {
      if (version.recordId) await this.rest.updateRecord(this.cfg.datastores.ds_pricing_version, version.recordId, this.versionRecordFields(version));
      if (version.cardId) await this.rest.updateCard(this.cfg.workflows['WF-04'], version.cardId, this.versionCardFields(version));
    } finally {
      this.views.invalidate('ds_pricing_version');
    }
  }

  // ---------- audit (ds_audit_log) ----------

  async audit(entry: AuditEntry) {
    try {
      await this.rest.createRecord(this.cfg.datastores.ds_audit_log, mapFields(this.cfg.fields.ds_audit_log, { ...entry }));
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
        ...(Number(row[f.referralHours]) > 0 ? { referralHours: Number(row[f.referralHours]) } : {})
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
