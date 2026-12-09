import { newestTaskRow, openTaskRows } from '../../wh24/httpClient.js';

export interface Wh24RestOptions {
  baseUrl: string;
  tenant: string;
  clientId?: string;
  clientSecret?: string;
  grantType: string;
  fetch?: typeof fetch;
}

/**
 * A failed WorkHub24 call: method, path, HTTP status and the start of the response body. The body and path are
 * raw (they may hold the tenant id, mobiles or codes): mask them before printing (maskSecrets).
 */
export class Wh24HttpError extends Error {
  constructor(message: string, readonly method: string, readonly path: string, readonly status: number, readonly body: string) {
    super(message);
    this.name = 'Wh24HttpError';
  }
}

/** The most recent WorkHub24 call and the most recent failure: the live e2e prints them when a step fails. */
export const wh24Trace: { method?: string; path?: string; error?: Wh24HttpError } = {};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The WorkHub24 REST calls the gateway makes. Token from POST /api/auth/token, sent as
 * "Bearer <token>" (capital B). Any non-JSON response is a failure (the tenant answers some
 * bad requests with an HTML page and status 200).
 */
export class Wh24Rest {
  private token?: { value: string; expiresAt: number };
  private readonly fetchFn: typeof fetch;

  constructor(private readonly options: Wh24RestOptions) {
    this.fetchFn = options.fetch ?? fetch;
  }

  private base() {
    const base = this.options.baseUrl.replace(/\/+$/, '');
    if (!base || !this.options.tenant) throw new Error('WH24_BASE_URL and WH24_TENANT_ID must be configured.');
    return base;
  }

  private get t() {
    return encodeURIComponent(this.options.tenant);
  }

  private async json(response: Response, what: string, method = 'POST', path = '/api/auth/token'): Promise<unknown> {
    const type = response.headers.get('content-type') ?? '';
    const text = await response.text();
    const fail = (message: string) => (wh24Trace.error = new Wh24HttpError(message, method, path, response.status, text.slice(0, 500)));
    if (!response.ok) throw fail(`WH24 ${what} failed: ${response.status}.`);
    if (!type.toLowerCase().includes('json')) throw fail(`WH24 ${what} returned non-JSON content.`);
    try {
      return text ? (JSON.parse(text) as unknown) : {};
    } catch {
      throw fail(`WH24 ${what} returned invalid JSON.`);
    }
  }

  private async bearer(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 30_000) return this.token.value;
    const response = await this.fetchFn(`${this.base()}/api/auth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: this.options.clientId, client_secret: this.options.clientSecret, grant_type: this.options.grantType })
    });
    const payload = await this.json(response, 'authentication');
    const value = isRecord(payload) ? payload.access_token ?? payload.token : undefined;
    if (typeof value !== 'string' || !value) throw new Error('WH24 authentication response did not contain a token.');
    const seconds = isRecord(payload) && typeof payload.expires_in === 'number' ? payload.expires_in : 3000;
    this.token = { value, expiresAt: Date.now() + seconds * 1000 };
    return value;
  }

  async call(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<unknown> {
    wh24Trace.method = method;
    wh24Trace.path = path;
    const response = await this.fetchFn(`${this.base()}${path}`, {
      method,
      headers: { authorization: `Bearer ${await this.bearer()}`, 'content-type': 'application/json', accept: 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    return this.json(response, `${method} ${path.split('?')[0]}`, method, path);
  }

  private static idOf(payload: unknown, what: string): string {
    const raw = isRecord(payload) ? payload.id ?? payload.iD ?? payload.recordId : undefined;
    if (typeof raw !== 'number' && typeof raw !== 'string') throw new Error(`WH24 ${what} response did not contain an id.`);
    return String(raw);
  }

  async createCard(workflowId: string, fields: Record<string, unknown>): Promise<string> {
    const payload = await this.call('POST', `/api/workflows/${this.t}/${encodeURIComponent(workflowId)}/cards`, fields);
    return Wh24Rest.idOf(payload, 'card create');
  }

  async getCard(workflowId: string, cardId: string): Promise<Record<string, unknown>> {
    const payload = await this.call('GET', `/api/workflows/${this.t}/${encodeURIComponent(workflowId)}/cards/${encodeURIComponent(cardId)}`);
    if (!isRecord(payload)) throw new Error('WH24 card response was not an object.');
    return payload;
  }

  async updateCard(workflowId: string, cardId: string, fields: Record<string, unknown>): Promise<void> {
    await this.call('PUT', `/api/workflows/${this.t}/${encodeURIComponent(workflowId)}/cards/${encodeURIComponent(cardId)}`, fields);
  }

  /**
   * Datastore bodies: WorkHub24 rejects the whole write (HTML page, HTTP 200) for an empty string in a datetime
   * or dropdown field, so empty strings and undefined are left out. A value is never cleared this way.
   */
  static recordBody(fields: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== '' && v !== undefined));
  }

  async createRecord(datastoreId: string, fields: Record<string, unknown>): Promise<string> {
    const payload = await this.call('POST', `/api/datatables/${this.t}/${encodeURIComponent(datastoreId)}/records`, Wh24Rest.recordBody(fields));
    return Wh24Rest.idOf(payload, 'record create');
  }

  /** recordid is a number in WorkHub24 (the "id" a create returns, or the view's iD column). */
  async updateRecord(datastoreId: string, recordId: string | number, fields: Record<string, unknown>): Promise<void> {
    const id = String(recordId).trim();
    if (!/^\d+$/.test(id)) throw new Error(`WH24 record id must be a number (got "${id.slice(0, 20)}").`);
    await this.call('PUT', `/api/datatables/${this.t}/${encodeURIComponent(datastoreId)}/records/${id}`, Wh24Rest.recordBody(fields));
  }

  async view(viewId: string, placeholders: Record<string, string> = {}): Promise<Record<string, unknown>[]> {
    const query = new URLSearchParams(placeholders).toString();
    const payload = await this.call('GET', `/api/view/${this.t}/${encodeURIComponent(viewId)}${query ? `?${query}` : ''}`);
    if (!Array.isArray(payload) || !payload.every(isRecord)) throw new Error('WH24 view response was not a JSON array of rows.');
    return payload;
  }

  /** The open task with this exact name on a card (task-history view, completedDate null). */
  async openTaskId(taskViewId: string, workflowId: string, cardId: string, taskName: string): Promise<string | null> {
    const rows = await this.view(taskViewId, { Task_Name: taskName, Card_id: cardId, Workflow_Id: workflowId });
    const open = openTaskRows(rows.filter((row) => row.Task_Name === undefined || String(row.Task_Name) === taskName));
    if (!open.length) return null;
    return String(newestTaskRow(open).iD);
  }

  async completeTask(taskId: string, action: 'DONE', comment: string): Promise<void> {
    await this.call('POST', `/api/tasks/${this.t}/tasks/${encodeURIComponent(taskId)}`, { action, comment });
  }
}
