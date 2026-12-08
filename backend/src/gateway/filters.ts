import type { AuditEntry, GatewayRequest, Policy, RequestStatus, Scope } from './types.js';

/**
 * In-memory filtering of rows read from WorkHub24 views (which return every row) and of the mock
 * store. This is the security boundary: every list the backend returns goes through scopeRows,
 * so partners see only their organisation and branch, insurers only their own insurer_code
 * (never another insurer's quote), ASIB everything.
 */

export interface RowFilter {
  /** request_ref */
  requestNo?: string;
  status?: RequestStatus | RequestStatus[];
  /** Inclusive dates, YYYY-MM-DD (Sri Lanka), on the row's created / issued / event time. */
  from?: string;
  to?: string;
}

export interface Owned {
  partnerCode: string;
  branch: string;
  insurerCode: string;
}

export function inScope(scope: Scope, owner: Owned): boolean {
  if (scope.kind === 'asib') return true;
  if (scope.kind === 'insurer') return Boolean(scope.insurerCode) && owner.insurerCode === scope.insurerCode;
  if (!scope.partnerCode || owner.partnerCode !== scope.partnerCode) return false;
  return scope.allBranches === true || owner.branch === scope.branch;
}

export const requestOwner = (r: GatewayRequest): Owned => ({ partnerCode: r.partnerCode, branch: r.branch, insurerCode: r.quote.insurerCode });
export const policyOwner = (p: Policy): Owned => ({ partnerCode: p.partnerCode, branch: p.branch, insurerCode: p.insurerCode });

/** Sri Lanka calendar date of an ISO time. */
export const lkDate = (iso: string) => new Date(new Date(iso).getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

function inRange(iso: string | undefined, f: RowFilter): boolean {
  if (!f.from && !f.to) return true;
  if (!iso) return false;
  const d = lkDate(iso);
  return (!f.from || d >= f.from) && (!f.to || d <= f.to);
}

export function scopeRows<T>(rows: T[], scope: Scope, owner: (row: T) => Owned): T[] {
  return rows.filter((row) => inScope(scope, owner(row)));
}

export function filterRequests(rows: GatewayRequest[], scope: Scope, f: RowFilter = {}): GatewayRequest[] {
  const statuses = f.status === undefined ? null : Array.isArray(f.status) ? f.status : [f.status];
  return scopeRows(rows, scope, requestOwner).filter(
    (r) => (!f.requestNo || r.requestNo === f.requestNo) && (!statuses || statuses.includes(r.status)) && inRange(r.createdAt, f)
  );
}

export function filterPolicies(rows: Policy[], scope: Scope, f: RowFilter = {}): Policy[] {
  return scopeRows(rows, scope, policyOwner).filter((p) => (!f.requestNo || p.requestNo === f.requestNo) && inRange(p.issuedAt, f));
}

export function filterAudit(rows: AuditEntry[], f: RowFilter = {}): AuditEntry[] {
  return rows.filter((e) => (!f.requestNo || e.record === f.requestNo) && inRange(e.at, f));
}
