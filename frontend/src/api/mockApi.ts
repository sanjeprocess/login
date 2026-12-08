import {
  ApiError,
  type BindingInput,
  type BindingView,
  type CompareView,
  type GatewayApi,
  type InsurerResponseInput,
  type InsurerResponseView,
  type Offer,
  type PaymentInput,
  type PaymentView,
  type Purpose,
  type RequestPayload,
  type RequestSummary,
  type Session,
  type StoredPackage,
  type VerifyCustomerOtpResult,
  type LoginChallenge,
  type LoginResult,
} from './types';

/**
 * In-memory stand-in for the webform backend, so the screens run and can be tested
 * without WorkHub24. Codes below are shown in the yellow dev bar.
 */
export const MOCK = {
  signInCode: '123456',
  customerCode: '654321',
  financeEmail: 'nadeesha.fernando@northgate.lk',
  insurerEmail: 'dilani.w@insurer-a.lk',
  /** /login User IDs and mobiles (national, without the leading 0) */
  financeUserCode: 'FU-01',
  insurerUserCode: 'IU-01',
  financeMobile: '771234567',
  insurerMobile: '772345678',
  /** A mobile registered in both the finance users and insurer users lists */
  sharedMobile: '779999999',
  requestNo: 'MIG-2026-0148',
  notAuthorisedRequest: 'MIG-2026-0999',
  closedRequest: 'MIG-2026-0100',
  existingChassis: 'NHP10-0000001',
};

const SUMMARY: RequestSummary = {
  requestNo: MOCK.requestNo,
  vehicle: 'Toyota Aqua, 2019',
  category: 'Motor car',
  usage: 'Private',
  coverType: 'Comprehensive',
  sumInsured: 8500000,
  policyStartDate: '2026-11-10',
  optionalCovers: ['SRCC', 'Terrorism'],
};

const PACKAGES: StoredPackage[] = [
  { packageRef: 'A-COMP-STD', name: 'Comprehensive Standard', premiumRate: 2.8, premium: 238000, taxes: 49980, total: 287980, excess: 25000, validUntil: '2026-12-31', standardCovers: 'Own damage, theft, third party liability, windscreen', optionalCovers: ['SRCC', 'Terrorism'] },
  { packageRef: 'A-COMP-PLUS', name: 'Comprehensive Plus', premiumRate: 3.1, premium: 263500, taxes: 55335, total: 318835, excess: 15000, validUntil: '2026-12-31', standardCovers: 'Standard covers plus roadside assistance and a courtesy vehicle', optionalCovers: ['SRCC', 'Terrorism', 'Flood'] },
];

const OTHER_OFFERS: Offer[] = [
  { insurer: 'Orient Insurance', source: 'webform', packageRef: 'B-COMP-01', packageName: 'Motor Comprehensive', premium: 229500, taxes: 48195, total: 277695, sumInsured: 8500000, excess: 30000, standardCovers: 'Own damage, theft, third party liability', optionalCovers: ['SRCC'], validUntil: '2026-12-15', remarks: 'One free windscreen replacement a year.' },
  { insurer: 'HNB General Insurance', source: 'api', packageRef: 'C-API-PRIME', packageName: 'Prime Motor', premium: 246500, taxes: 51765, total: 298265, sumInsured: 8500000, excess: 20000, standardCovers: 'Own damage, theft, third party liability, windscreen', optionalCovers: ['SRCC', 'Terrorism', 'Flood'], validUntil: '2026-11-30', remarks: 'Quoted automatically through the insurer API.' },
];

interface MockLoginUser {
  userCode: string;
  name: string;
  email: string;
  role: 'finance' | 'insurer' | 'asib';
  mobiles: string[];
  partner?: string;
  branch?: string;
  epfNo?: string;
  access?: 'Branch' | 'All branches';
  insurer?: string;
  team?: string;
}

const LOGIN_USERS: MockLoginUser[] = [
  { userCode: 'FU-01', name: 'Nadeesha Fernando', email: 'nadeesha.fernando@northgate.lk', role: 'finance', mobiles: ['771234567', '779999999'], partner: 'Bank of Ceylon', branch: 'Colombo 02', epfNo: 'BOC-10482', access: 'Branch' },
  { userCode: 'FU-02', name: 'Kamal Wijeratne', email: 'kamal.w@northgate.lk', role: 'finance', mobiles: ['770000006'], partner: 'Bank of Ceylon', branch: 'Kandy City', epfNo: 'BOC-11307', access: 'Branch' },
  { userCode: 'FU-03', name: 'Chaminda Rathnayake', email: 'chaminda.r@boc.lk', role: 'finance', mobiles: ['770000008'], partner: 'Bank of Ceylon', branch: 'Head office', epfNo: 'BOC-04415', access: 'All branches' },
  { userCode: 'IU-01', name: 'Dilani Wickramasinghe', email: 'dilani.w@insurer-a.lk', role: 'insurer', mobiles: ['772345678', '779999999'], insurer: 'Fairfirst Insurance' },
  { userCode: 'IU-02', name: 'Dilan Jayasuriya', email: 'dilan.j@insurer-b.lk', role: 'insurer', mobiles: ['770000005'], insurer: 'Orient Insurance' },
  { userCode: 'AU-01', name: 'Shehani Wickramasinghe', email: 'shehani.w@asib.lk', role: 'asib', mobiles: ['770000003'], team: 'Motor desk' },
  { userCode: 'AU-02', name: 'Ravindu Kumarasinghe', email: 'ravindu.k@asib.lk', role: 'asib', mobiles: ['770000004'], team: 'Desk' },
];

interface MockState {
  otpAttempts: Record<string, number>;
  challenges: Record<string, { user: MockLoginUser; attemptsLeft: number }>;
  insurerSubmission?: InsurerResponseView['submission'];
  compareStatus: CompareView['status'];
  selected?: CompareView['selected'];
  customerAttempts: number;
  binding?: BindingView['submitted'];
  payment?: PaymentView['paid'];
  requests: number;
}

function freshState(): MockState {
  return { otpAttempts: {}, challenges: {}, compareStatus: 'awaiting_selection', customerAttempts: 3, requests: 148 };
}

export class MockApi implements GatewayApi {
  private s: MockState = freshState();
  constructor(private delayMs = 450) {}

  /** Test helper: start every test from the same data. */
  reset() {
    this.s = freshState();
  }

  private wait<T>(v: T): Promise<T> {
    return new Promise((r) => setTimeout(() => r(v), this.delayMs));
  }
  private async fail(e: ApiError): Promise<never> {
    await this.wait(null);
    throw e;
  }
  private checkToken(token: string) {
    if (!token) throw new ApiError('SESSION_EXPIRED', 'Your session has ended. Verify again to continue.');
  }
  private checkRequest(no: string) {
    if (no === MOCK.notAuthorisedRequest) throw new ApiError('NOT_AUTHORISED');
    if (no === MOCK.closedRequest) throw new ApiError('REQUEST_CLOSED');
    if (no !== MOCK.requestNo) throw new ApiError('LINK_INVALID');
  }

  async requestOtp(p: { email: string; purpose: Purpose; requestNo?: string }) {
    if (p.requestNo) {
      try {
        this.checkRequest(p.requestNo);
      } catch (e) {
        return this.fail(e as ApiError);
      }
    }
    this.s.otpAttempts[p.email.toLowerCase()] = 3;
    return this.wait({ resendAfterSeconds: 60 });
  }

  async verifyOtp(p: { email: string; code: string; purpose: Purpose; requestNo?: string }): Promise<Session> {
    const email = p.email.toLowerCase();
    const left = this.s.otpAttempts[email] ?? 3;
    if (left <= 0) return this.fail(new ApiError('OTP_LOCKED', 'Too many attempts. Request a new code.', { attemptsLeft: 0 }));
    const known = p.purpose === 'finance_signin' ? email === MOCK.financeEmail : email === MOCK.insurerEmail;
    if (!known || p.code !== MOCK.signInCode) {
      this.s.otpAttempts[email] = left - 1;
      return this.fail(new ApiError(left - 1 <= 0 ? 'OTP_LOCKED' : 'OTP_INCORRECT', 'That code is not correct.', { attemptsLeft: left - 1 }));
    }
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const user =
      p.purpose === 'finance_signin'
        ? { name: 'Nadeesha Fernando', email, role: 'finance' as const, userCode: MOCK.financeUserCode, partner: 'FP-01' }
        : { name: 'Dilani Wickramasinghe', email, role: 'insurer' as const, userCode: MOCK.insurerUserCode, insurer: 'Fairfirst Insurance', department: 'Underwriting' };
    return this.wait({ token: `mock-${p.purpose}-${Date.now()}`, user, expiresAt });
  }

  /** Same rules as the backend: next /insurer... -> insurer users, other next -> finance users, none -> both. */
  async loginRequestOtp(p: { mode: 'emp' | 'phone'; value: string; next?: string }): Promise<LoginChallenge> {
    const roles = p.next === undefined
      ? ['finance', 'insurer', 'asib']
      : /^\/(?:insurer|i)(?:[/?#]|$)/.test(p.next) ? ['insurer'] : /^\/a(?:[/?#]|$)/.test(p.next) ? ['asib'] : ['finance'];
    const wanted = p.mode === 'emp' ? p.value.trim().toUpperCase() : p.value.replace(/\D/g, '').replace(/^94/, '').replace(/^0/, '');
    const found = LOGIN_USERS.filter((u) => roles.includes(u.role) && (p.mode === 'emp' ? u.userCode === wanted : u.mobiles.includes(wanted)));
    if (!found.length) {
      return this.fail(new ApiError('NOT_FOUND', p.mode === 'phone'
        ? 'This mobile number is not registered. Please contact HR or IT Support.'
        : 'This User ID is not registered. Please contact HR or IT Support.'));
    }
    if (found.length > 1) {
      return this.fail(new ApiError('AMBIGUOUS', 'This number is registered more than once. Sign in with your User ID instead.'));
    }
    const user = found[0];
    const challengeId = `mock-challenge-${Object.keys(this.s.challenges).length + 1}`;
    this.s.challenges[challengeId] = { user, attemptsLeft: 3 };
    return this.wait({ challengeId, userCode: user.userCode, fullName: user.name, maskedPhone: `+94 •• ••• ${user.mobiles[0].slice(-4)}`, expiresInSeconds: 300 });
  }

  async loginVerifyOtp(p: { challengeId: string; code: string }): Promise<LoginResult> {
    const challenge = this.s.challenges[p.challengeId];
    if (!challenge) return this.fail(new ApiError('OTP_EXPIRED', 'This code has expired. Please request a new code.'));
    if (challenge.attemptsLeft <= 0) return this.fail(new ApiError('OTP_LOCKED', 'Too many incorrect attempts. Please request a new code.', { attemptsLeft: 0 }));
    if (p.code !== MOCK.signInCode) {
      challenge.attemptsLeft -= 1;
      return this.fail(challenge.attemptsLeft > 0
        ? new ApiError('OTP_INCORRECT', 'That code is not correct.', { attemptsLeft: challenge.attemptsLeft })
        : new ApiError('OTP_LOCKED', 'Too many incorrect attempts. Please request a new code.', { attemptsLeft: 0 }));
    }
    delete this.s.challenges[p.challengeId];
    const u = challenge.user;
    return this.wait({
      token: `mock-login-${u.role}-${u.userCode}-${Date.now()}`,
      expiresInSeconds: 1800,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      user: { userCode: u.userCode, fullName: u.name, role: u.role, name: u.name, email: u.email, partner: u.partner, branch: u.branch, epfNo: u.epfNo, access: u.access, insurer: u.insurer, team: u.team },
    });
  }

  async logout() {
    await this.wait(null);
  }

  async checkChassis(token: string, chassisNo: string) {
    this.checkToken(token);
    return this.wait({ exists: chassisNo.trim().toUpperCase() === MOCK.existingChassis });
  }

  async submitRequest(token: string, payload: RequestPayload) {
    this.checkToken(token);
    if (payload.vehicle.chassisNo.toUpperCase() === MOCK.existingChassis) {
      return this.fail(new ApiError('DUPLICATE_CHASSIS', 'A request already exists for this chassis number.', { fields: { 'v-chassis': 'A request already exists for this chassis number' } }));
    }
    this.s.requests += 1;
    return this.wait({ requestNo: `MIG-2026-${String(this.s.requests).padStart(4, '0')}` });
  }

  async getInsurerResponse(token: string, requestNo: string): Promise<InsurerResponseView> {
    try {
      this.checkToken(token);
      this.checkRequest(requestNo);
    } catch (e) {
      return this.fail(e as ApiError);
    }
    return this.wait({
      request: SUMMARY,
      insurerName: 'Fairfirst Insurance',
      recommended: PACKAGES,
      vehicleCategories: ['Motor car', 'Dual purpose (van / cab)', 'SUV / Jeep', 'Motorcycle', 'Three-wheeler', 'Lorry', 'Bus'],
      submission: this.s.insurerSubmission,
    });
  }

  async submitInsurerResponse(token: string, requestNo: string, input: InsurerResponseInput) {
    this.checkToken(token);
    this.checkRequest(requestNo);
    if (this.s.insurerSubmission) return this.fail(new ApiError('ALREADY_SUBMITTED'));
    const packages: StoredPackage[] = [];
    for (const ref of new Set(input.packageRefs)) {
      const found = PACKAGES.find((p) => p.packageRef === ref);
      if (!found) return this.fail(new ApiError('VALIDATION', 'Selected package not found for insurer.'));
      packages.push(found);
    }
    if (input.newPackage) {
      const n = input.newPackage;
      const premium = Math.round((SUMMARY.sumInsured * n.premiumRate) / 100 * 100) / 100;
      packages.push({
        packageRef: 'A-NEW-' + Date.now().toString().slice(-4),
        name: n.name,
        premiumRate: n.premiumRate,
        premium,
        taxes: n.taxes,
        total: premium + n.taxes,
        excess: n.excess,
        validUntil: n.validUntil,
        standardCovers: n.standardCovers,
        optionalCovers: n.optionalCovers,
      });
    }
    if (!packages.length) return this.fail(new ApiError('VALIDATION', 'Choose at least one package or enter a new one.'));
    this.s.insurerSubmission = { submittedBy: MOCK.insurerEmail, submittedAt: new Date().toISOString(), packages };
    await this.wait(null);
  }

  private offers(): Offer[] {
    // Every package Fairfirst Insurance offered on Screen 2 is a separate offer.
    const offered = this.s.insurerSubmission?.packages ?? [PACKAGES[0]];
    const mine: Offer[] = offered.map((a) => ({
      insurer: 'Fairfirst Insurance', source: 'webform', packageRef: a.packageRef, packageName: a.name, premium: a.premium, taxes: a.taxes,
      total: a.total, sumInsured: SUMMARY.sumInsured, excess: a.excess, standardCovers: a.standardCovers, optionalCovers: a.optionalCovers,
      validUntil: a.validUntil, remarks: 'Inspection waived for vehicles under 8 years old.',
    }));
    return [...OTHER_OFFERS, ...mine].sort((x, y) => x.total - y.total);
  }

  async getCompare(token: string, requestNo: string): Promise<CompareView> {
    try {
      this.checkToken(token);
      this.checkRequest(requestNo);
    } catch (e) {
      return this.fail(e as ApiError);
    }
    return this.wait({ request: SUMMARY, customer: { name: 'Kasun Perera', mobileLast3: '123' }, offers: this.offers(), status: this.s.compareStatus, selected: this.s.selected });
  }

  async selectPackage(token: string, requestNo: string, p: { insurer: string; packageRef: string }) {
    this.checkToken(token);
    this.checkRequest(requestNo);
    if (this.s.compareStatus === 'confirmed') return this.fail(new ApiError('ALREADY_SUBMITTED'));
    const offer = this.offers().find((o) => o.insurer === p.insurer && o.packageRef === p.packageRef);
    if (!offer) return this.fail(new ApiError('VALIDATION', 'Choose a package.'));
    this.s.selected = { insurer: offer.insurer, packageRef: offer.packageRef, total: offer.total };
    this.s.compareStatus = 'awaiting_customer_otp';
    this.s.customerAttempts = 3;
    return this.wait({ mobileLast3: '123' });
  }

  async verifyCustomerOtp(token: string, requestNo: string, code: string): Promise<VerifyCustomerOtpResult> {
    this.checkToken(token);
    this.checkRequest(requestNo);
    if (code === MOCK.customerCode) {
      this.s.compareStatus = 'confirmed';
      if (this.s.selected) this.s.selected.acceptedAt = new Date().toISOString();
      return this.wait({ result: 'verified', attemptsLeft: this.s.customerAttempts });
    }
    this.s.customerAttempts -= 1;
    if (this.s.customerAttempts <= 0) {
      this.s.customerAttempts = 3;
      return this.wait({ result: 'new_code_sent', attemptsLeft: 3 });
    }
    return this.wait({ result: 'incorrect', attemptsLeft: this.s.customerAttempts });
  }

  async getBinding(token: string, requestNo: string): Promise<BindingView> {
    try {
      this.checkToken(token);
      this.checkRequest(requestNo);
    } catch (e) {
      return this.fail(e as ApiError);
    }
    return this.wait({
      request: SUMMARY,
      insurerName: 'Fairfirst Insurance',
      accepted: { packageName: 'Comprehensive Standard', packageRef: 'A-COMP-STD', total: 287980, acceptedAt: '2026-11-05T12:04:00+05:30' },
      customer: { name: 'Kasun Perera', idNumber: '199012345678', mobile: '+94 77 456 7123', address: '42/1 Peradeniya Road, Kandy 20000' },
      vehicle: { description: 'Toyota Aqua, 2019', registrationNo: 'CAB-4521', chassisNo: 'NHP10-6789012', engineNo: '1NZ-X123456' },
      interestedParty: 'Bank of Ceylon (Lease)',
      policyStartDate: SUMMARY.policyStartDate,
      submitted: this.s.binding,
    });
  }

  async submitBinding(token: string, requestNo: string, input: BindingInput) {
    this.checkToken(token);
    this.checkRequest(requestNo);
    if (this.s.binding) return this.fail(new ApiError('ALREADY_SUBMITTED'));
    this.s.binding = { policyNumber: input.policyNumber, submittedAt: new Date().toISOString(), expiryDate: input.policyExpiryDate, documents: 1 + input.policyFiles.length };
    await this.wait(null);
  }

  async getPayment(token: string, requestNo: string): Promise<PaymentView> {
    try {
      this.checkToken(token);
      this.checkRequest(requestNo);
    } catch (e) {
      return this.fail(e as ApiError);
    }
    return this.wait({
      requestNo,
      policyNumber: 'A/MV/2026/004512',
      insurerName: 'Fairfirst Insurance',
      customerName: 'Kasun Perera',
      premiumDue: 287980,
      dueDate: '2026-12-10',
      status: this.s.payment ? 'Paid' : 'Outstanding',
      paid: this.s.payment,
    });
  }

  async submitPayment(token: string, requestNo: string, input: PaymentInput) {
    this.checkToken(token);
    this.checkRequest(requestNo);
    if (this.s.payment) return this.fail(new ApiError('ALREADY_SUBMITTED'));
    this.s.payment = { paidDate: input.paidDate, reference: input.reference, amount: input.amount };
    await this.wait(null);
  }
}
