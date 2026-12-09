import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import type { InsurerConfig } from './insurers/adapter.js';
import { normalizeUsage } from './pricing/motorRating.js';
import { filterAudit, filterPolicies, filterRequests, inScope, policyOwner, requestOwner, type RowFilter } from './filters.js';
import type { AuditEntry, GatewayRequest, Policy, PricingVersion, Scope } from './types.js';

export { inScope, policyOwner, requestOwner, type RowFilter };

/** A ds_quote row: the chosen quote of one request. */
export interface StoredQuote {
  requestNo: string;
  insurerCode: string;
  plan: string;
  premium: number;
  validUntil: string;
  pricingVersion: string;
}

/** Insurer settings ASIB edits (ds_insurer). */
export type InsurerSettingsPatch = Partial<Pick<InsurerConfig, 'name' | 'active' | 'pricingMethod' | 'bindingMethod' | 'contactEmail' | 'quoteApiUrl' | 'acceptReferrals' | 'referralHours' | 'partnerCommissionPct'>>;

export type GatewayWorkflow = 'WF-01' | 'WF-03' | 'WF-04';
/** Every gateway task is completed with DONE; Input tasks carry their result in a card field (e.g. f_bindingResult). */
export type TaskAction = 'DONE';

/** A WorkHub24 task the backend completes: the card's fields are written first, then the task. */
export interface TaskCompletion {
  workflow: GatewayWorkflow;
  /** Request no (WF-01, WF-03) or pricing version id (WF-04). */
  ref: string;
  taskName: string;
  action: TaskAction;
  /** The signed-in user's name (WorkHub24 "comment"). */
  comment: string;
  fields: Record<string, unknown>;
  /**
   * How long WorkHub24 may take to open the task, in ms (the store retries until then). Used for WF-01
   * "Awaiting Referral Decision", which opens just after the WF-03 sub-workflow ends.
   */
  waitMs?: number;
}

/**
 * Where the gateway keeps its records. Mock mode keeps them in memory (optionally a JSON file);
 * WorkHub24 mode writes cards, datastore rows and task completions and reads through views.
 * Every list is filtered by the caller's scope here, so no route can forget it.
 */
export interface GatewayStore {
  readonly mode: 'mock' | 'wh24';
  /** Writes the chosen quote to ds_quote and creates the WF-01 card; returns the request with its number. */
  createRequest(request: Omit<GatewayRequest, 'requestNo'>): Promise<GatewayRequest>;
  getRequest(requestNo: string): Promise<GatewayRequest | null>;
  listRequests(scope: Scope, filter?: RowFilter): Promise<GatewayRequest[]>;
  /** ds_quote rows in scope (an insurer only ever gets its own quotes). */
  listQuotes(scope: Scope): Promise<StoredQuote[]>;
  /** Saves the request (WF-01 card fields and the ds_quote row in WorkHub24 mode). */
  saveRequest(request: GatewayRequest): Promise<void>;
  /** Writes the customer's consent code to the WF-01 card (WorkHub24 sends the SMS). No-op in mock mode. */
  writeConsentCode(request: GatewayRequest, code: string): Promise<void>;
  completeInitialConsentSend(request: GatewayRequest, comment: string): Promise<void>;
  completeTask(task: TaskCompletion): Promise<void>;

  createPolicy(policy: Policy): Promise<void>;
  /** Writes an updated policy (renewal, endorsement, cancellation) to its ds_policy row. */
  savePolicy(policy: Policy): Promise<void>;
  getPolicy(policyNo: string): Promise<Policy | null>;
  listPolicies(scope: Scope, filter?: RowFilter): Promise<Policy[]>;

  /** Saves the version and creates its WF-04 card. */
  createPricingVersion(version: PricingVersion): Promise<PricingVersion>;
  getPricingVersion(id: string): Promise<PricingVersion | null>;
  listPricingVersions(): Promise<PricingVersion[]>;
  savePricingVersion(version: PricingVersion): Promise<void>;

  /** ds_audit_log: one row for every write. */
  audit(entry: AuditEntry): Promise<void>;
  listAudit(filter?: RowFilter): Promise<AuditEntry[]>;

  /** ds_insurer rows as settings patches by insurer code (null in mock mode: the config file is used). */
  loadInsurers(): Promise<Record<string, InsurerSettingsPatch> | null>;
  saveInsurer(code: string, patch: InsurerSettingsPatch): Promise<void>;
}

interface MemoryState {
  seq: number;
  requests: GatewayRequest[];
  policies: Policy[];
  versions: PricingVersion[];
  audit: AuditEntry[];
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Status, last update and history for a policy stored before policy updates existed. */
export function withPolicyDefaults(p: Partial<Policy> & Pick<Policy, 'policyNo'>): Policy {
  return {
    ...p,
    policyStatus: p.policyStatus ?? 'Active',
    lastUpdatedAt: p.lastUpdatedAt ?? p.issuedAt ?? '',
    lastUpdatedBy: p.lastUpdatedBy ?? p.issuedBy ?? '',
    updateSource: p.updateSource ?? 'Issued',
    history: Array.isArray(p.history) ? p.history : []
  } as Policy;
}

/** Mock mode. Pass a file to keep records across restarts (backend/data/, gitignored). */
export class MemoryGatewayStore implements GatewayStore {
  readonly mode = 'mock' as const;
  readonly tasks: TaskCompletion[] = [];
  private state: MemoryState = { seq: 1480, requests: [], policies: [], versions: [], audit: [] };

  constructor(private readonly file?: string) {
    if (file && existsSync(file)) {
      try {
        this.state = { ...this.state, ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<MemoryState>) };
        // Requests saved before round 2 have usage "Business": read as Hiring.
        for (const r of this.state.requests) r.vehicle.usage = normalizeUsage(r.vehicle.usage) ?? 'Private';
        // Policies saved before round 3 have no status or history.
        this.state.policies = this.state.policies.map(withPolicyDefaults);
      } catch {
        console.warn('Gateway mock store file could not be read; starting empty.');
      }
    }
  }

  private persist() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.state, null, 2));
  }

  async createRequest(request: Omit<GatewayRequest, 'requestNo'>): Promise<GatewayRequest> {
    this.state.seq += 1;
    const year = request.createdAt.slice(0, 4);
    const created = { ...clone(request), requestNo: `IBG-${year}-${String(this.state.seq).padStart(5, '0')}` } as GatewayRequest;
    this.state.requests.unshift(created);
    this.persist();
    return clone(created);
  }

  async getRequest(requestNo: string) {
    const found = this.state.requests.find((r) => r.requestNo === requestNo);
    return found ? clone(found) : null;
  }

  async listRequests(scope: Scope, filter: RowFilter = {}) {
    return clone(filterRequests(this.state.requests, scope, filter));
  }

  async listQuotes(scope: Scope) {
    return filterRequests(this.state.requests, scope).map((r) => ({
      requestNo: r.requestNo,
      insurerCode: r.quote.insurerCode,
      plan: r.quote.planName,
      premium: r.referral?.revisedPremium ?? r.quote.final,
      validUntil: r.quote.validUntil,
      pricingVersion: r.quote.pricingVersion
    }));
  }

  async saveRequest(request: GatewayRequest) {
    const i = this.state.requests.findIndex((r) => r.requestNo === request.requestNo);
    if (i < 0) throw new Error(`Unknown request ${request.requestNo}.`);
    this.state.requests[i] = clone(request);
    this.persist();
  }

  async writeConsentCode(_request: GatewayRequest, _code: string) {
    // Mock mode sends nothing; the code is never stored in clear.
  }

  async completeInitialConsentSend(request: GatewayRequest, comment: string) {
    this.tasks.push({ workflow: 'WF-01', ref: request.requestNo, taskName: 'Awaiting Consent Send', action: 'DONE', comment, fields: {} });
  }

  async completeTask(task: TaskCompletion) {
    this.tasks.push(clone(task));
  }

  async createPolicy(policy: Policy) {
    this.state.policies.unshift(clone(policy));
    this.persist();
  }

  async savePolicy(policy: Policy) {
    const i = this.state.policies.findIndex((p) => p.policyNo === policy.policyNo);
    if (i < 0) throw new Error(`Unknown policy ${policy.policyNo}.`);
    this.state.policies[i] = clone(policy);
    this.persist();
  }

  async getPolicy(policyNo: string) {
    const found = this.state.policies.find((p) => p.policyNo === policyNo);
    return found ? clone(found) : null;
  }

  async listPolicies(scope: Scope, filter: RowFilter = {}) {
    return clone(filterPolicies(this.state.policies, scope, filter));
  }

  async createPricingVersion(version: PricingVersion) {
    this.state.versions.unshift(clone(version));
    this.persist();
    return clone(version);
  }

  async getPricingVersion(id: string) {
    const found = this.state.versions.find((v) => v.id === id);
    return found ? clone(found) : null;
  }

  async listPricingVersions() {
    return clone(this.state.versions);
  }

  async savePricingVersion(version: PricingVersion) {
    const i = this.state.versions.findIndex((v) => v.id === version.id);
    if (i < 0) throw new Error(`Unknown pricing version ${version.id}.`);
    this.state.versions[i] = clone(version);
    this.persist();
  }

  async audit(entry: AuditEntry) {
    this.state.audit.unshift(clone(entry));
    this.persist();
  }

  async listAudit(filter: RowFilter = {}) {
    return clone(filterAudit(this.state.audit, filter));
  }

  async loadInsurers() {
    return null;
  }

  async saveInsurer(_code: string, _patch: InsurerSettingsPatch) {
    // Mock mode: the registry holds the settings in memory.
  }
}
