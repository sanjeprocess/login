import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import type { AuditEntry, GatewayRequest, Policy, PricingVersion, Scope } from './types.js';

export type GatewayWorkflow = 'WF-01' | 'WF-03' | 'WF-04';
export type TaskAction = 'DONE' | 'APPROVED' | 'REJECTED';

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
  listRequests(scope: Scope): Promise<GatewayRequest[]>;
  /** Saves the request (WF-01 card fields and the ds_quote row in WorkHub24 mode). */
  saveRequest(request: GatewayRequest): Promise<void>;
  /** Writes the customer's consent code to the WF-01 card (WorkHub24 sends the SMS). No-op in mock mode. */
  writeConsentCode(request: GatewayRequest, code: string): Promise<void>;
  completeTask(task: TaskCompletion): Promise<void>;

  createPolicy(policy: Policy): Promise<void>;
  getPolicy(policyNo: string): Promise<Policy | null>;
  listPolicies(scope: Scope): Promise<Policy[]>;

  /** Saves the version and creates its WF-04 card. */
  createPricingVersion(version: PricingVersion): Promise<PricingVersion>;
  getPricingVersion(id: string): Promise<PricingVersion | null>;
  listPricingVersions(): Promise<PricingVersion[]>;
  savePricingVersion(version: PricingVersion): Promise<void>;

  /** ds_audit_log: one row for every write. */
  audit(entry: AuditEntry): Promise<void>;
  listAudit(): Promise<AuditEntry[]>;
}

export function inScope(scope: Scope, owner: { partnerCode: string; branch: string; insurerCode: string }): boolean {
  if (scope.kind === 'asib') return true;
  if (scope.kind === 'insurer') return owner.insurerCode === scope.insurerCode;
  return owner.partnerCode === scope.partnerCode && owner.branch === scope.branch;
}

export const requestOwner = (r: GatewayRequest) => ({ partnerCode: r.partnerCode, branch: r.branch, insurerCode: r.quote.insurerCode });
export const policyOwner = (p: Policy) => ({ partnerCode: p.partnerCode, branch: p.branch, insurerCode: p.insurerCode });

interface MemoryState {
  seq: number;
  requests: GatewayRequest[];
  policies: Policy[];
  versions: PricingVersion[];
  audit: AuditEntry[];
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Mock mode. Pass a file to keep records across restarts (backend/data/, gitignored). */
export class MemoryGatewayStore implements GatewayStore {
  readonly mode = 'mock' as const;
  readonly tasks: TaskCompletion[] = [];
  private state: MemoryState = { seq: 1480, requests: [], policies: [], versions: [], audit: [] };

  constructor(private readonly file?: string) {
    if (file && existsSync(file)) {
      try {
        this.state = { ...this.state, ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<MemoryState>) };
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

  async listRequests(scope: Scope) {
    return clone(this.state.requests.filter((r) => inScope(scope, requestOwner(r))));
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

  async completeTask(task: TaskCompletion) {
    this.tasks.push(clone(task));
  }

  async createPolicy(policy: Policy) {
    this.state.policies.unshift(clone(policy));
    this.persist();
  }

  async getPolicy(policyNo: string) {
    const found = this.state.policies.find((p) => p.policyNo === policyNo);
    return found ? clone(found) : null;
  }

  async listPolicies(scope: Scope) {
    return clone(this.state.policies.filter((p) => inScope(scope, policyOwner(p))));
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

  async listAudit() {
    return clone(this.state.audit);
  }
}
