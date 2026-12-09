import type { QuoteBreakdown } from './insurers/adapter.js';
import type { AddOnCode, PlanCode, PolicyType, Usage } from './pricing/motorRating.js';

/**
 * WF-01 status values (the card's status field). "Quoting" is a priced quote not yet submitted.
 * After binding approval the cover note is issued (Documents pending); once ASIB has the vehicle
 * photos, valuation report and signed proposal the request waits for the insurer (Awaiting policy).
 */
export type RequestStatus =
  | 'Quoting' | 'Awaiting consent' | 'Referred' | 'Binding' | 'Documents pending' | 'Awaiting policy'
  | 'Policy issued' | 'Declined' | 'Expired';

export const REQUEST_STATUSES: RequestStatus[] = ['Quoting', 'Awaiting consent', 'Referred', 'Binding', 'Documents pending', 'Awaiting policy', 'Policy issued', 'Declined', 'Expired'];

/** Statuses a policy is still pending in (management dashboard). */
export const PENDING_STATUSES: RequestStatus[] = ['Awaiting consent', 'Referred', 'Binding', 'Documents pending', 'Awaiting policy'];

export type GatewayRole = 'finance' | 'insurer' | 'asib';

/** Who may see what: partners their organisation and branch, insurers their own insurer_code, ASIB everything. */
export type Scope =
  | { kind: 'partner'; partnerCode: string; branch: string; /** Partner management ("All branches"): every branch of the partner. */ allBranches?: boolean }
  | { kind: 'insurer'; insurerCode: string }
  | { kind: 'asib' };

export interface Actor {
  userCode: string;
  name: string;
  role: GatewayRole;
  /** Finance users: EPF number from the finance users view. */
  epfNo?: string;
}

export interface QuoteRequestInput {
  policyType: PolicyType;
  /** Design label, e.g. "Motor car". */
  category: string;
  make: string;
  model: string;
  year: number;
  value: number;
  driverAge: number;
  usage: Usage;
  claimsLast3Years: number;
  addOns: AddOnCode[];
  /** The 5 pre-qualification answers (true = Yes). */
  prequal: boolean[];
}

export interface Customer {
  name: string;
  nic: string;
  mobile: string;
  email?: string;
  address: string;
}

export interface VehicleIds {
  registrationNo: string;
  chassisNo: string;
  engineNo: string;
}

export interface FinanceDetails {
  reference: string;
  facilityAmount?: number;
}

export interface TimelineEvent {
  key: string;
  label: string;
  at: string;
  by?: string;
  detail?: string;
}

export interface StoredDocument {
  kind: 'policy' | 'card' | 'qr' | 'other';
  name: string;
  size: number;
  url: string;
  uploadedAt: string;
  uploadedBy: string;
}

export interface Referral {
  source: 'rules' | 'customer';
  reasons: string[];
  disagreement?: string;
  referredAt: string;
  dueBy: string;
  decision?: 'Approved' | 'Approved with loading' | 'Declined';
  loadingPct?: number;
  revisedPremium?: number;
  reason?: string;
  decidedBy?: string;
  decidedAt?: string;
}

export interface Consent {
  maskedMobile: string;
  /** Code rounds sent so far (a round ends after 3 wrong attempts). */
  rounds: number;
  attemptsLeft: number;
  sentAt?: string;
  verifiedAt?: string;
  result?: 'Verified' | 'Failed';
}

/** The system-generated cover note (one-page PDF, issued when the insurer approves binding). */
export interface CoverNote {
  /** CN-<requestNo> */
  no: string;
  /** Signed backend download URL (never a WorkHub24 file). */
  url: string;
  at: string;
}

export type DocState = 'Pending' | 'Received';
export type DocumentKey = 'photos' | 'valuation' | 'proposal';
export const DOCUMENT_KEYS: DocumentKey[] = ['photos', 'valuation', 'proposal'];
export const DOCUMENT_LABELS: Record<DocumentKey, string> = { photos: 'Vehicle photos', valuation: 'Valuation report', proposal: 'Signed proposal' };

/** Documents the cover note is subject to; ASIB collects them from the customer (WhatsApp or email). */
export interface DocumentsStatus {
  photos: DocState;
  valuation: DocState;
  proposal: DocState;
  updatedBy?: string;
  updatedAt?: string;
}

export interface Binding {
  decision: 'Approved' | 'Rejected';
  coverStart: string;
  note?: string;
  by: string;
  at: string;
}

export interface GatewayRequest {
  requestNo: string;
  /** WF-01 card id (WorkHub24 mode). */
  cardId?: string;
  /** ds_quote record id (WorkHub24 mode). */
  quoteRecordId?: string;
  /** ds_request record id (WorkHub24 mode). */
  requestRecordId?: string;
  /** WF-03 card id once the request is referred (WorkHub24 mode, found through openTasks). */
  referralCardId?: string;
  createdAt: string;
  updatedAt: string;
  createdBy: { userCode: string; name: string; epfNo?: string };
  partnerCode: string;
  partnerName: string;
  branch: string;
  partnerEmail?: string;
  partnerMobile?: string;
  insurerEmail?: string;
  bindingMethod?: 'API' | 'Portal';
  product: 'Motor';
  policyType: PolicyType;
  prequal: boolean[];
  driverAge: number;
  claimsLast3Years: number;
  vehicle: { category: string; make: string; model: string; year: number; value: number; usage: Usage } & VehicleIds;
  customer: Customer;
  finance: FinanceDetails;
  /** The chosen insurer and plan: the ONLY quote stored (insurers never see a comparison). */
  quote: QuoteBreakdown;
  addOns: AddOnCode[];
  agreement: 'Yes' | 'No';
  status: RequestStatus;
  referral?: Referral;
  consent: Consent;
  binding?: Binding;
  coverNote?: CoverNote;
  documentsStatus?: DocumentsStatus;
  policyNo?: string;
  timeline: TimelineEvent[];
  documents: StoredDocument[];
}

export type PolicyStatus = 'Active' | 'Renewed' | 'Endorsed' | 'Cancelled' | 'Expired';
export const POLICY_STATUSES: PolicyStatus[] = ['Active', 'Renewed', 'Endorsed', 'Cancelled', 'Expired'];
/** Where the latest change to a policy came from: the issue itself, the insurer portal, or (later) an insurer API. */
export type PolicyUpdateSource = 'Issued' | 'Portal' | 'API';
export type PolicyChange = 'Renewal' | 'Endorsement' | 'Cancellation';
export const POLICY_CHANGES: PolicyChange[] = ['Renewal', 'Endorsement', 'Cancellation'];

/** One change to an issued policy (kept in policyJson). */
export interface PolicyHistoryEntry {
  at: string;
  by: string;
  source: Exclude<PolicyUpdateSource, 'Issued'>;
  change: PolicyChange;
  fromStatus: PolicyStatus;
  toStatus: PolicyStatus;
  startDate: string;
  endDate: string;
  premium: number;
  note: string;
  documentUrl?: string;
}

export interface Policy {
  policyNo: string;
  /** ds_policy record id (WorkHub24 mode). */
  recordId?: string;
  requestNo: string;
  insurerCode: string;
  insurerName: string;
  partnerCode: string;
  partnerName: string;
  branch: string;
  customerName: string;
  /** Customer NIC (individual) or business registration No (corporate). */
  customerNic?: string;
  vehicle: string;
  registrationNo: string;
  plan: string;
  planCode: PlanCode;
  premium: number;
  sumInsured: number | null;
  excess: number;
  addOns: string[];
  startDate: string;
  endDate: string;
  paymentStatus: 'Payment pending' | 'Paid' | 'Overdue';
  paymentDue: string;
  documents: StoredDocument[];
  issuedAt: string;
  issuedBy: string;
  /** Active at issue; Renewed, Endorsed or Cancelled after an insurer update. */
  policyStatus: PolicyStatus;
  lastUpdatedAt: string;
  lastUpdatedBy: string;
  updateSource: PolicyUpdateSource;
  history: PolicyHistoryEntry[];
}

export type PricingVersionStatus = 'Testing' | 'Failed' | 'Live' | 'Rejected' | 'Retired';

export interface PricingTestCase {
  name: string;
  final: number;
  expectedFinal?: number;
  refer: boolean;
  expectedRefer: boolean;
  passed: boolean;
  /** Change against the insurer's current (Live or seeded) price, in % with one decimal. */
  changePct?: number;
  /** The current price of the same case (absent when the current workbook could not price it). */
  currentFinal?: number;
  /** Short case description for the approver, e.g. "Private Car COMP 2019, LKR 8.0M". */
  label?: string;
}

export interface PricingVersion {
  id: string;
  cardId?: string;
  /** ds_pricing_version record id (WorkHub24 mode). */
  recordId?: string;
  insurerCode: string;
  insurerName: string;
  version: string;
  fileName: string;
  fileUrl?: string;
  fileRef?: string;
  uploadedBy: { userCode: string; name: string };
  uploadedAt: string;
  test: { passed: number; failed: number; total: number; largestChange: string; cases: PricingTestCase[] };
  status: PricingVersionStatus;
  approvedBy?: { userCode: string; name: string };
  approvedAt?: string;
  comment?: string;
}

export type AuditRecordType = 'Request' | 'Quote' | 'Policy' | 'Pricing version' | 'User';

export interface AuditEntry {
  at: string;
  who: string;
  role: string;
  action: string;
  record: string;
  details: string;
  /** The signed-in user's code (System entries have none). */
  userCode?: string;
  /** ds_audit_log recordType dropdown; left empty for actions that fit none (insurer settings). */
  recordType?: AuditRecordType;
}
