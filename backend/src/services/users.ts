import { financePartnerName } from './partners.js';
import { financeAccessOf, type FinanceAccess } from '../types.js';
import type { WorkHub24Client } from '../wh24/client.js';

/** A signed-in user, built from a row of the finance users or insurer users view. */
export interface DirectoryUser {
  role: 'finance' | 'insurer' | 'asib';
  userCode: string;
  name: string;
  email: string;
  mobile: string;
  /** Finance partner NAME, as WF-01 A4 (dynamic dropdown) stores and compares it. */
  partner?: string;
  /** Partner organisation code and branch (finance users; branch column TODO_FROM_REN in the live view). */
  partnerCode?: string;
  branch?: string;
  /** Finance users: EPF number (epf_no column). */
  epfNo?: string;
  /** Finance users: "All branches" (partner management) or "Branch" (access column; Branch when empty). */
  access?: FinanceAccess;
  /** ASIB team (ASIB users). */
  team?: string;
  /** Insurer name (requests, offers and packages identify the insurer by name). */
  insurer?: string;
  insurerCode?: string;
}

export type UserView = 'ds_finance_user' | 'ds_insurer_user' | 'ds_asib_user';

/** Sri Lankan mobiles as 94XXXXXXXXX, so "076 907 3851", "+94769073851" and "94769073851" all match. */
export function normalizeMobile94(value: unknown): string {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 9) digits = `94${digits}`;
  return digits;
}

/**
 * First ACTIVE row of a users view matching `predicate`; inactive rows count as not found.
 * Several active matches: the first is used and a warning is logged (no personal data).
 */
export async function findActiveUserRow(
  client: WorkHub24Client,
  view: UserView,
  predicate: (row: Record<string, unknown>) => boolean,
  matchedOn: string
): Promise<Record<string, unknown> | undefined> {
  const rows = await client.queryDatastore(view, {});
  const matches = rows.filter((row) => row.active === 'Yes' && predicate(row));
  if (matches.length > 1) {
    const label = view === 'ds_finance_user' ? 'finance users' : view === 'ds_asib_user' ? 'ASIB users' : 'insurer users';
    console.warn(`Several active rows in the ${label} view matched one ${matchedOn}; using the first.`, { count: matches.length });
  }
  return matches[0];
}

/** Finance users view keys (probed): iD, userCode, name, email, mobile, partnerCode, active; round 2 adds epf_no and access. */
export async function toFinanceUser(client: WorkHub24Client, row: Record<string, unknown>): Promise<DirectoryUser> {
  return {
    role: 'finance',
    userCode: String(row.userCode ?? ''),
    name: String(row.name ?? ''),
    email: String(row.email ?? ''),
    mobile: String(row.mobile ?? ''),
    partner: await financePartnerName(client, String(row.partnerCode ?? '')),
    partnerCode: String(row.partnerCode ?? ''),
    branch: String(row.branch ?? ''),
    ...(row.epf_no !== undefined && row.epf_no !== null && String(row.epf_no).trim() ? { epfNo: String(row.epf_no).trim() } : {}),
    access: financeAccessOf(row.access)
  };
}

/** ASIB users view keys (TODO_FROM_REN; fake data): userCode, name, email, mobile, team, active. */
export function toAsibUser(row: Record<string, unknown>): DirectoryUser {
  return {
    role: 'asib',
    userCode: String(row.userCode ?? ''),
    name: String(row.name ?? ''),
    email: String(row.email ?? ''),
    mobile: String(row.mobile ?? ''),
    team: String(row.team ?? '')
  };
}

/** Insurer users view keys (probed): iD, userCode, name, email, mobile, insurerCode, active. */
export async function toInsurerUser(client: WorkHub24Client, row: Record<string, unknown>): Promise<DirectoryUser> {
  const insurerCode = String(row.insurerCode ?? '');
  // The insurers view (iD, insurerCode, name, connectionType, contactEmail, apiUrl, active) maps code -> name.
  const insurers = await client.queryDatastore('ds_insurer', {});
  const insurerRow = insurers.find((candidate) => String(candidate.insurerCode ?? '') === insurerCode);
  if (!insurerRow) {
    console.warn('Insurer user has an insurerCode with no row in the insurers view.', { insurerCode });
  }
  return {
    role: 'insurer',
    userCode: String(row.userCode ?? ''),
    name: String(row.name ?? ''),
    email: String(row.email ?? ''),
    mobile: String(row.mobile ?? ''),
    insurer: String(insurerRow?.name ?? '') || insurerCode,
    insurerCode
  };
}

export function toDirectoryUser(client: WorkHub24Client, view: UserView, row: Record<string, unknown>): Promise<DirectoryUser> {
  if (view === 'ds_asib_user') return Promise.resolve(toAsibUser(row));
  return view === 'ds_finance_user' ? toFinanceUser(client, row) : toInsurerUser(client, row);
}

/** The session user both sign-ins issue: same shape, so one browser session serves every screen. */
export function sessionUserOf(user: DirectoryUser) {
  return {
    name: user.name,
    email: user.email,
    mobile: user.mobile,
    role: user.role,
    userCode: user.userCode,
    ...(user.role === 'finance'
      ? { partner: user.partner, partnerCode: user.partnerCode, branch: user.branch, epfNo: user.epfNo, access: user.access ?? 'Branch' }
      : user.role === 'asib'
        ? { department: user.team }
        : { insurer: user.insurer, insurerCode: user.insurerCode })
  };
}
