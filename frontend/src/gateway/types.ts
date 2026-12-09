/* Gateway v2 API types (mirror backend/src/gateway). */

export type PlanCode = 'COMP' | 'TPFT' | 'TP';
export type AddOnCode = 'SRCC' | 'TERR' | 'FLOOD' | 'PA' | 'WIND' | 'TOW';
export type RequestStatus =
  | 'Quoting' | 'Awaiting consent' | 'Referred' | 'Binding' | 'Documents pending' | 'Awaiting policy'
  | 'Policy issued' | 'Declined' | 'Expired';
export type Usage = 'Private' | 'Hiring' | 'Rent';
export type DocState = 'Pending' | 'Received';
export type DocumentKey = 'photos' | 'valuation' | 'proposal';
export const DOCUMENT_ROWS: [DocumentKey, string][] = [['photos', 'Vehicle photos'], ['valuation', 'Valuation report'], ['proposal', 'Signed proposal']];
/** Statuses that count as a policy still pending (management dashboard). */
export const PENDING_STATUSES: RequestStatus[] = ['Awaiting consent', 'Referred', 'Binding', 'Documents pending', 'Awaiting policy'];
/** Closed statuses (nothing left to do). */
export const CLOSED_STATUSES: RequestStatus[] = ['Policy issued', 'Declined', 'Expired'];

export interface QuoteInput {
  policyType: 'Individual' | 'Corporate';
  category: string;
  make: string;
  model: string;
  year: number;
  value: number;
  driverAge: number;
  usage: Usage;
  claimsLast3Years: number;
  addOns: AddOnCode[];
  prequal: boolean[];
}

export interface AddOnPrice {
  code: AddOnCode;
  name: string;
  amount: number;
  withTaxes: number;
}

export interface Quote {
  insurerCode: string;
  insurerName: string;
  plan: PlanCode;
  planName: string;
  base: number;
  loadings: { commercialUse: number; vehicleAge: number; youngDriver: number; claims: number };
  minimumTopUp: number;
  addOns: AddOnPrice[];
  addOnTotal: number;
  addOnPrices: AddOnPrice[];
  net: number;
  policyFee: number;
  vat: number;
  sscl: number;
  roadSafetyLevy: number;
  taxes: number;
  final: number;
  sumInsured: number | null;
  /** "What's covered" (3-5 lines from the insurer config). */
  coverage: string[];
  /** Key exclusions; empty hides the tile's dropdown. */
  exclusions: string[];
  referral: { refer: boolean; reasons: string[] };
  validUntil: string;
  pricingVersion: string;
  pricingMethod: 'API' | 'Macro';
}

export interface PriceResult {
  quoteDate: string;
  stopped: boolean;
  stopReasons: string[];
  referReasons: string[];
  quotes: Quote[];
  unavailable: { insurerCode: string; insurerName: string; reason: string }[];
}

export interface SubmitInput {
  quote: QuoteInput;
  choice: { insurerCode: string; plan: PlanCode };
  customer: { name: string; nic: string; mobile: string; email?: string; address: string };
  vehicle: { registrationNo: string; chassisNo: string; engineNo: string };
  finance: { reference: string; facilityAmount?: number };
  agreement: 'Yes' | 'No';
  disagreement?: string;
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

export interface CoverNote {
  no: string;
  url: string;
  at: string;
}

export interface DocumentsStatus {
  photos: DocState;
  valuation: DocState;
  proposal: DocState;
  updatedBy?: string;
  updatedAt?: string;
}

export interface GatewayRequest {
  requestNo: string;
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
  policyType: 'Individual' | 'Corporate';
  prequal: boolean[];
  driverAge: number;
  claimsLast3Years: number;
  vehicle: { category: string; make: string; model: string; year: number; value: number; usage: string; registrationNo: string; chassisNo: string; engineNo: string };
  customer: { name: string; nic: string; mobile: string; email?: string; address: string };
  finance: { reference: string; facilityAmount?: number };
  /** The stored quote keeps the excess (policy documents); tiles never show it. */
  quote: Quote & { excess?: number };
  addOns: AddOnCode[];
  agreement: 'Yes' | 'No';
  status: RequestStatus;
  referral?: {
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
  };
  consent: { maskedMobile: string; rounds: number; attemptsLeft: number; sentAt?: string; verifiedAt?: string; result?: 'Verified' | 'Failed' };
  binding?: { decision: 'Approved' | 'Rejected'; coverStart: string; note?: string; by: string; at: string };
  coverNote?: CoverNote;
  documentsStatus?: DocumentsStatus;
  policyNo?: string;
  timeline: TimelineEvent[];
  documents: StoredDocument[];
  /** ASIB queue only: the insurer's pricing method. */
  pathway?: 'API' | 'Macro';
}

export type PolicyStatus = 'Active' | 'Renewed' | 'Endorsed' | 'Cancelled' | 'Expired';
export const POLICY_STATUSES: PolicyStatus[] = ['Active', 'Renewed', 'Endorsed', 'Cancelled', 'Expired'];
export type PolicyChange = 'Renewal' | 'Endorsement' | 'Cancellation';
export const POLICY_CHANGES: PolicyChange[] = ['Renewal', 'Endorsement', 'Cancellation'];

/** One change to an issued policy, newest last. */
export interface PolicyHistoryEntry {
  at: string;
  by: string;
  source: 'Portal' | 'API';
  change: PolicyChange;
  fromStatus: PolicyStatus;
  toStatus: PolicyStatus;
  startDate: string;
  endDate: string;
  premium: number;
  note: string;
  documentUrl?: string;
}

export interface PolicyUpdateInput {
  change: PolicyChange;
  startDate?: string;
  endDate?: string;
  premium?: number;
  note: string;
  document?: File;
}

export interface Policy {
  policyNo: string;
  requestNo: string;
  insurerCode: string;
  insurerName: string;
  partnerCode: string;
  partnerName: string;
  branch: string;
  customerName: string;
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
  /** Active at issue; Renewed, Endorsed or Cancelled after an insurer update; Expired after the end date. */
  policyStatus: PolicyStatus;
  lastUpdatedAt: string;
  lastUpdatedBy: string;
  updateSource: 'Issued' | 'Portal' | 'API';
  history: PolicyHistoryEntry[];
}

export interface ConsentState {
  maskedMobile: string;
  sentAt?: string;
  expiresInSeconds: number;
  attemptsLeft: number;
  round: number;
}

export interface VerifyResult extends ConsentState {
  result: 'verified' | 'incorrect' | 'new_code_sent' | 'failed';
  status?: RequestStatus;
}

export interface InsurerSettings {
  code: string;
  name: string;
  active: boolean;
  products: string;
  pricingMethod: 'API' | 'Macro';
  bindingMethod: 'API' | 'Portal';
  pricingVersion: string;
  contactEmail?: string;
  acceptReferrals: boolean;
  referralHours: number;
  quoteApiUrl: string;
}

/** One test case of a pricing version: the new price against the insurer's current one. */
export interface PricingTestCase {
  name: string;
  /** e.g. "Private Car COMP 2019, LKR 8.0M" */
  label?: string;
  final: number;
  currentFinal?: number;
  changePct?: number;
  refer: boolean;
  passed: boolean;
}

export interface PricingVersion {
  id: string;
  insurerCode: string;
  insurerName: string;
  version: string;
  fileName: string;
  uploadedBy: { userCode: string; name: string };
  uploadedAt: string;
  test: { passed: number; failed: number; total: number; largestChange: string; cases?: PricingTestCase[] };
  status: 'Testing' | 'Failed' | 'Live' | 'Rejected' | 'Retired';
  approvedBy?: { userCode: string; name: string };
  approvedAt?: string;
}

export interface AuditEntry {
  at: string;
  who: string;
  role: string;
  action: string;
  record: string;
  details: string;
}

export interface AsibOverview {
  openSubmissions: number;
  olderThan24h: number;
  quotesToday: number;
  policiesIssued: number;
  /** Distinct active partner branches in the finance users view. */
  branches: { count: number; note: string };
  /** Mean time from request to cover note, all partners. */
  averageTurnaround: { minutes: number | null; label: string; note: string };
  pipeline: Record<'quoting' | 'referred' | 'awaitingConsent' | 'binding' | 'documentsPending' | 'awaitingPolicy', { count: number; note: string }>;
  attention: GatewayRequest[];
}

export type DashboardPeriod = 'month' | 'quarter' | 'year';

/** GET /partner/dashboard: a branch user's branch, or every branch for partner management. */
export interface PartnerDashboard {
  period: DashboardPeriod;
  from: string;
  to: string;
  scope: { partnerCode: string; branch: string; allBranches: boolean };
  kpis: {
    policiesCompleted: number;
    policiesPending: number;
    commissionEarned: number;
    premiumEarned: number;
    averageTurnaround: { minutes: number | null; label: string; count: number };
  };
  monthly: { month: number; issued: number; premium: number; commission: number }[];
  branches: { branch: string; requests: number; pending: number; issued: number; premium: number; commission: number }[];
  insurers: { insurerCode: string; insurerName: string; issued: number; premium: number; commission: number; sharePct: number }[];
  collection: { status: 'Paid' | 'Payment pending' | 'Overdue'; count: number; premium: number }[];
  renewals: { policyNo: string; customerName: string; vehicle: string; insurerName: string; branch: string; endDate: string; premium: number; daysLeft: number }[];
}

export interface GatewayMeta {
  categories: string[];
  prequalQuestions: string[];
  addOns: { code: AddOnCode; name: string }[];
  insurers: { code: string; name: string }[];
}

/** Everything the gateway screens need. Implemented by HttpIbgApi and MockIbgApi. */
export interface IbgApi {
  price(token: string, input: QuoteInput): Promise<PriceResult>;
  submit(token: string, input: SubmitInput): Promise<{ requestNo: string; status: RequestStatus }>;
  listRequests(token: string): Promise<GatewayRequest[]>;
  getRequest(token: string, requestNo: string): Promise<GatewayRequest>;
  sendConsent(token: string, requestNo: string): Promise<ConsentState>;
  verifyConsent(token: string, requestNo: string, code: string): Promise<VerifyResult>;

  insurerQueue(token: string, type: 'referrals' | 'bindings' | 'uploads' | 'all'): Promise<GatewayRequest[]>;
  referralDecision(token: string, requestNo: string, input: { decision: 'Approved' | 'Approved with loading' | 'Declined'; loadingPct?: number; reason: string }): Promise<{ status: RequestStatus; revisedPremium?: number }>;
  binding(token: string, requestNo: string, input: { decision: 'approve' | 'reject'; coverStart: string; note?: string }): Promise<{ status: RequestStatus; coverNote?: CoverNote }>;
  uploadPolicy(token: string, requestNo: string, input: { policyNo: string; startDate: string; endDate: string; policyPdf?: File; card?: File; qr?: File }): Promise<{ status: RequestStatus; policyNo: string }>;

  listPolicies(token: string): Promise<Policy[]>;
  getPolicy(token: string, policyNo: string): Promise<Policy>;
  /** Insurer only, own policies: renewal, endorsement or cancellation (portal). */
  updatePolicy(token: string, policyNo: string, input: PolicyUpdateInput): Promise<Policy>;

  partnerDashboard(token: string, period: DashboardPeriod): Promise<PartnerDashboard>;

  asibOverview(token: string): Promise<AsibOverview>;
  /** ASIB marks cover-note documents received (true) or back to pending (false). */
  updateDocuments(token: string, requestNo: string, patch: Partial<Record<DocumentKey, boolean>>): Promise<{ status: RequestStatus; documentsStatus: DocumentsStatus }>;
  asibQueue(token: string): Promise<GatewayRequest[]>;
  listInsurers(token: string): Promise<InsurerSettings[]>;
  updateInsurer(token: string, code: string, patch: Partial<Pick<InsurerSettings, 'pricingMethod' | 'bindingMethod' | 'quoteApiUrl' | 'acceptReferrals' | 'referralHours'>>): Promise<InsurerSettings>;
  listAudit(token: string): Promise<AuditEntry[]>;
  listPricingVersions(token: string): Promise<PricingVersion[]>;
  uploadPricingVersion(token: string, input: { insurerCode: string; version: string; file: File }): Promise<PricingVersion>;
  approvePricingVersion(token: string, id: string, input: { decision: 'approve' | 'reject'; comment?: string }): Promise<PricingVersion>;
}
