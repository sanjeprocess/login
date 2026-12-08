import { ApiError } from '../../errors.js';
import { inScope, policyOwner, requestOwner, type GatewayStore, type TaskCompletion } from '../store.js';
import type { AuditEntry, GatewayRequest, Policy, PricingVersion, Scope } from '../types.js';
import { mapFields, placeholdersLeft, type GatewayWh24Config } from './gatewayConfig.js';
import type { Wh24Rest } from './rest.js';

function parseJson<T>(raw: unknown, what: string): T {
  if (raw && typeof raw === 'object') return raw as T;
  if (typeof raw !== 'string' || !raw) throw new Error(`WH24 view row has no ${what}.`);
  return JSON.parse(raw) as T;
}

const str = (v: unknown) => (v === null || v === undefined || v === '' ? undefined : String(v));

/**
 * WorkHub24 mode. Writes: WF-01/WF-03/WF-04 cards, ds_quote, ds_policy, ds_pricing_version and
 * ds_audit_log rows, task completions. Reads: views only. The backend never creates or changes
 * workflows or datastores themselves; it refuses to start while any ID is still TODO_FROM_REN.
 */
export class Wh24GatewayStore implements GatewayStore {
  readonly mode = 'wh24' as const;

  constructor(private readonly rest: Wh24Rest, private readonly cfg: GatewayWh24Config) {
    const missing = placeholdersLeft(cfg);
    if (missing.length) {
      throw new Error(`GATEWAY_MODE=wh24 needs backend/config/gateway-wh24.json filled in (${missing.length} TODO_FROM_REN left, first: ${missing[0]}).`);
    }
  }

  private wf01Fields(r: GatewayRequest): Record<string, unknown> {
    return mapFields(this.cfg.fields['WF-01'], {
      requestNo: r.requestNo || undefined,
      status: r.status,
      requestJson: r.requestNo ? JSON.stringify(r) : undefined,
      a_partnerCode: r.partnerCode,
      a_partnerName: r.partnerName,
      a_branch: r.branch,
      a_createdBy: r.createdBy.name,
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
      d_plan: r.quote.planName,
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
    const cardId = await this.rest.createCard(this.cfg.workflows['WF-01'], { title: `${draft.customer.name} · ${draft.vehicle.make} ${draft.vehicle.model}`, ...this.wf01Fields(draft) });
    const requestNo = `IBG-${request.createdAt.slice(0, 4)}-${cardId.padStart(5, '0')}`;
    const created: GatewayRequest = { ...draft, requestNo, cardId };
    created.quoteRecordId = await this.rest.createRecord(this.cfg.datastores.ds_quote, this.quoteFields(created));
    await this.rest.updateCard(this.cfg.workflows['WF-01'], cardId, { title: requestNo, ...this.wf01Fields(created) });
    return created;
  }

  private rowToRequest(row: Record<string, unknown>): GatewayRequest {
    const c = this.cfg.viewColumns;
    const request = parseJson<GatewayRequest>(row[c.requestJson], 'request JSON');
    return {
      ...request,
      cardId: str(row[c.cardId]) ?? request.cardId,
      quoteRecordId: str(row[c.quoteRecordId]) ?? request.quoteRecordId,
      referralCardId: str(row[c.referralCardId]) ?? request.referralCardId
    };
  }

  private scopePlaceholders(scope: Scope): Record<string, string> {
    const p = this.cfg.viewPlaceholders;
    if (scope.kind === 'partner') return { [p.partnerCode]: scope.partnerCode, [p.branch]: scope.branch };
    if (scope.kind === 'insurer') return { [p.insurerCode]: scope.insurerCode };
    return {};
  }

  async getRequest(requestNo: string) {
    const rows = await this.rest.view(this.cfg.views.requestByNo, { [this.cfg.viewPlaceholders.requestNo]: requestNo });
    const row = rows.find((candidate) => {
      try {
        return this.rowToRequest(candidate).requestNo === requestNo;
      } catch {
        return false;
      }
    });
    return row ? this.rowToRequest(row) : null;
  }

  async listRequests(scope: Scope) {
    const rows = await this.rest.view(this.cfg.views.requests, this.scopePlaceholders(scope));
    // The view filters by scope; checked again here so a mis-set view can never widen access.
    return rows.map((row) => this.rowToRequest(row)).filter((r) => inScope(scope, requestOwner(r)));
  }

  async saveRequest(request: GatewayRequest) {
    if (!request.cardId) throw new Error(`Request ${request.requestNo} has no WF-01 card id.`);
    await this.rest.updateCard(this.cfg.workflows['WF-01'], request.cardId, this.wf01Fields(request));
    if (request.quoteRecordId) await this.rest.updateRecord(this.cfg.datastores.ds_quote, request.quoteRecordId, this.quoteFields(request));
  }

  async writeConsentCode(request: GatewayRequest, code: string) {
    if (!request.cardId) throw new Error(`Request ${request.requestNo} has no WF-01 card id.`);
    await this.rest.updateCard(this.cfg.workflows['WF-01'], request.cardId, mapFields(this.cfg.fields['WF-01'], { e_consentCode: code, e_consentRound: request.consent.rounds }));
  }

  private async cardFor(task: TaskCompletion): Promise<string> {
    if (task.workflow === 'WF-04') {
      const version = await this.getPricingVersion(task.ref);
      if (!version?.cardId) throw new ApiError('NOT_READY', 'This pricing version has no WF-04 card yet.');
      return version.cardId;
    }
    if (task.workflow === 'WF-03') {
      const rows = await this.rest.view(this.cfg.views.referralByRequest, { [this.cfg.viewPlaceholders.requestNo]: task.ref });
      const id = str(rows[0]?.[this.cfg.viewColumns.referralCardId]);
      if (!id) throw new ApiError('PENDING', 'WorkHub24 has not opened the underwriting referral yet. Try again in a moment.');
      return id;
    }
    const request = await this.getRequest(task.ref);
    if (!request?.cardId) throw new ApiError('LINK_INVALID', 'Request not found.');
    return request.cardId;
  }

  async completeTask(task: TaskCompletion) {
    const workflowId = this.cfg.workflows[task.workflow];
    const cardId = await this.cardFor(task);
    if (Object.keys(task.fields).length) {
      await this.rest.updateCard(workflowId, cardId, mapFields(this.cfg.fields[task.workflow], task.fields));
    }
    const taskId = await this.rest.openTaskId(this.cfg.views.taskHistory, workflowId, cardId, task.taskName);
    if (!taskId) throw new ApiError('PENDING', `WorkHub24 has not opened "${task.taskName}" yet. Try again in a moment.`);
    await this.rest.completeTask(taskId, task.action, task.comment);
  }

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
    policy.recordId = await this.rest.createRecord(this.cfg.datastores.ds_policy, this.policyFields(policy));
  }

  async getPolicy(policyNo: string) {
    const rows = await this.rest.view(this.cfg.views.policyByNo, { [this.cfg.viewPlaceholders.policyNo]: policyNo });
    const found = rows.map((row) => parseJson<Policy>(row[this.cfg.viewColumns.policyJson], 'policy JSON')).find((p) => p.policyNo === policyNo);
    return found ?? null;
  }

  async listPolicies(scope: Scope) {
    const rows = await this.rest.view(this.cfg.views.policies, this.scopePlaceholders(scope));
    return rows.map((row) => parseJson<Policy>(row[this.cfg.viewColumns.policyJson], 'policy JSON')).filter((p) => inScope(scope, policyOwner(p)));
  }

  private versionRecordFields(v: PricingVersion) {
    return mapFields(this.cfg.fields.ds_pricing_version, {
      versionId: v.id,
      insurerCode: v.insurerCode,
      version: v.version,
      status: v.status,
      versionJson: JSON.stringify(v)
    });
  }

  private versionCardFields(v: PricingVersion) {
    return mapFields(this.cfg.fields['WF-04'], {
      versionId: v.id,
      insurerCode: v.insurerCode,
      version: v.version,
      fileUrl: v.fileUrl ?? '',
      testResult: `${v.test.passed} of ${v.test.total} passed`,
      uploadedBy: v.uploadedBy.name,
      approvedBy: v.approvedBy?.name ?? '',
      versionJson: JSON.stringify(v)
    });
  }

  async createPricingVersion(version: PricingVersion) {
    const created = { ...version };
    created.recordId = await this.rest.createRecord(this.cfg.datastores.ds_pricing_version, this.versionRecordFields(created));
    created.cardId = await this.rest.createCard(this.cfg.workflows['WF-04'], { title: `${created.insurerName} ${created.version}`, ...this.versionCardFields(created) });
    await this.rest.updateRecord(this.cfg.datastores.ds_pricing_version, created.recordId, this.versionRecordFields(created));
    return created;
  }

  async listPricingVersions() {
    const rows = await this.rest.view(this.cfg.views.pricingVersions);
    return rows.map((row) => {
      const v = parseJson<PricingVersion>(row[this.cfg.viewColumns.versionJson], 'version JSON');
      return { ...v, cardId: str(row[this.cfg.viewColumns.versionCardId]) ?? v.cardId };
    });
  }

  async getPricingVersion(id: string) {
    return (await this.listPricingVersions()).find((v) => v.id === id) ?? null;
  }

  async savePricingVersion(version: PricingVersion) {
    if (version.recordId) await this.rest.updateRecord(this.cfg.datastores.ds_pricing_version, version.recordId, this.versionRecordFields(version));
    if (version.cardId) await this.rest.updateCard(this.cfg.workflows['WF-04'], version.cardId, this.versionCardFields(version));
  }

  async audit(entry: AuditEntry) {
    await this.rest.createRecord(this.cfg.datastores.ds_audit_log, mapFields(this.cfg.fields.ds_audit_log, { ...entry }));
  }

  async listAudit() {
    const rows = await this.rest.view(this.cfg.views.auditLog);
    const f = this.cfg.fields.ds_audit_log;
    return rows.map((row) => ({
      at: String(row[f.at] ?? ''),
      who: String(row[f.who] ?? ''),
      role: String(row[f.role] ?? ''),
      action: String(row[f.action] ?? ''),
      record: String(row[f.record] ?? ''),
      details: String(row[f.details] ?? '')
    }));
  }
}
