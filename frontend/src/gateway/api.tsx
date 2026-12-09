import { createContext, useContext, type ReactNode } from 'react';
import { ApiError, type ApiErrorCode } from '../api/types';
import { config } from '../config';
import { MockIbgApi } from './mock';
import type { IbgApi } from './types';

/** Calls the backend's gateway routes. The browser never talks to WorkHub24 or an insurer API. */
export class HttpIbgApi implements IbgApi {
  constructor(private baseUrl: string) {}

  private async call<T>(method: string, path: string, token: string, opts: { body?: unknown; form?: FormData } = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json', Authorization: `Bearer ${token}` };
    let body: BodyInit | undefined;
    if (opts.form) body = opts.form;
    else if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, { method, headers, body });
    } catch {
      throw new ApiError('NETWORK', 'Could not reach the server. Check your connection and try again.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = (data && data.error) || {};
      const code = (e.code as ApiErrorCode) || (res.status === 401 ? 'SESSION_EXPIRED' : 'UNKNOWN');
      throw new ApiError(code, e.message, { fields: e.fields, attemptsLeft: e.attemptsLeft });
    }
    return data as T;
  }

  private e = encodeURIComponent;

  price: IbgApi['price'] = (t, input) => this.call('POST', '/quotes/price', t, { body: input });
  submit: IbgApi['submit'] = (t, input) => this.call('POST', '/requests', t, { body: input });
  listRequests: IbgApi['listRequests'] = (t) => this.call('GET', '/requests', t);
  getRequest: IbgApi['getRequest'] = (t, no) => this.call('GET', `/requests/${this.e(no)}`, t);
  sendConsent: IbgApi['sendConsent'] = (t, no) => this.call('POST', `/requests/${this.e(no)}/consent/send`, t);
  verifyConsent: IbgApi['verifyConsent'] = (t, no, code) => this.call('POST', `/requests/${this.e(no)}/consent/verify`, t, { body: { code } });

  insurerQueue: IbgApi['insurerQueue'] = (t, type) => this.call('GET', `/insurer/queue?type=${type}`, t);
  referralDecision: IbgApi['referralDecision'] = (t, no, input) => this.call('POST', `/insurer/requests/${this.e(no)}/referral-decision`, t, { body: input });
  binding: IbgApi['binding'] = (t, no, input) => this.call('POST', `/insurer/requests/${this.e(no)}/binding`, t, { body: input });
  uploadPolicy: IbgApi['uploadPolicy'] = (t, no, input) => {
    const form = new FormData();
    form.append('policyNo', input.policyNo);
    form.append('startDate', input.startDate);
    form.append('endDate', input.endDate);
    if (input.policyPdf) form.append('policyPdf', input.policyPdf);
    if (input.card) form.append('card', input.card);
    if (input.qr) form.append('qr', input.qr);
    return this.call('POST', `/insurer/requests/${this.e(no)}/policy`, t, { form });
  };

  listPolicies: IbgApi['listPolicies'] = (t) => this.call('GET', '/policies', t);
  getPolicy: IbgApi['getPolicy'] = (t, no) => this.call('GET', `/policies/${this.e(no)}`, t);
  updatePolicy: IbgApi['updatePolicy'] = (t, no, input) => {
    const form = new FormData();
    form.append('change', input.change);
    if (input.startDate) form.append('startDate', input.startDate);
    if (input.endDate) form.append('endDate', input.endDate);
    if (input.premium !== undefined) form.append('premium', String(input.premium));
    form.append('note', input.note);
    if (input.document) form.append('document', input.document);
    return this.call('POST', `/insurer/policies/${this.e(no)}/update`, t, { form });
  };

  partnerDashboard: IbgApi['partnerDashboard'] = (t, period) => this.call('GET', `/partner/dashboard?period=${period}`, t);

  asibOverview: IbgApi['asibOverview'] = (t) => this.call('GET', '/asib/overview', t);
  updateDocuments: IbgApi['updateDocuments'] = (t, no, patch) => this.call('POST', `/asib/requests/${this.e(no)}/documents`, t, { body: patch });
  asibQueue: IbgApi['asibQueue'] = (t) => this.call('GET', '/asib/queue', t);
  listInsurers: IbgApi['listInsurers'] = (t) => this.call('GET', '/asib/insurers', t);
  updateInsurer: IbgApi['updateInsurer'] = (t, code, patch) => this.call('PUT', `/asib/insurers/${this.e(code)}`, t, { body: patch });
  listAudit: IbgApi['listAudit'] = (t) => this.call('GET', '/asib/audit', t);
  listPricingVersions: IbgApi['listPricingVersions'] = (t) => this.call('GET', '/pricing-versions', t);
  uploadPricingVersion: IbgApi['uploadPricingVersion'] = (t, input) => {
    const form = new FormData();
    form.append('insurerCode', input.insurerCode);
    form.append('version', input.version);
    form.append('file', input.file);
    return this.call('POST', '/pricing-versions', t, { form });
  };
  approvePricingVersion: IbgApi['approvePricingVersion'] = (t, id, input) => this.call('POST', `/pricing-versions/${this.e(id)}/approve`, t, { body: input });
}

export function createIbgApi(): IbgApi {
  return config.useMockApi ? new MockIbgApi() : new HttpIbgApi(config.apiBaseUrl);
}

const IbgContext = createContext<IbgApi | null>(null);

export function IbgApiProvider({ api, children }: { api: IbgApi; children: ReactNode }) {
  return <IbgContext.Provider value={api}>{children}</IbgContext.Provider>;
}

export function useIbg(): IbgApi {
  const api = useContext(IbgContext);
  if (!api) throw new Error('useIbg must be used inside <IbgApiProvider>');
  return api;
}
