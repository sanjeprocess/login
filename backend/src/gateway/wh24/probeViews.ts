import type { GatewayWh24Config, ViewKey } from './gatewayConfig.js';

/** Datastore views and the datastore whose configured field keys their rows must carry. */
export const VIEW_DATASTORE: Partial<Record<ViewKey, keyof GatewayWh24Config['fields']>> = {
  requests: 'ds_request',
  quotes: 'ds_quote',
  policies: 'ds_policy',
  pricingVersions: 'ds_pricing_version',
  auditLog: 'ds_audit_log',
  insurers: 'ds_insurer'
};

/** User views are datastore views too, with no gateway field map. */
const USER_VIEWS: ViewKey[] = ['financeUsers', 'insurerUsers', 'asibUsers'];

export interface ViewProbe {
  view: ViewKey;
  /** Only the placeholder names are shown, never values that could identify a card. */
  query: string;
  ok: boolean;
  rows: number;
  columns: string[];
  problems: string[];
  note?: string;
}

/** The placeholders each view is queried with (read-only GET). */
export function viewQuery(cfg: GatewayWh24Config, view: ViewKey): Record<string, string> {
  if (view === 'openTasks') return { Workflow_Id: cfg.workflows['WF-01'], Task_Name: cfg.tasks['WF-01'].consentSend };
  if (view === 'taskHistory') return { Workflow_Id: cfg.workflows['WF-01'], Task_Name: cfg.tasks['WF-01'].consentSend, Card_id: '' };
  return {};
}

/** Checks one view's rows against the config. Looks at column names only, never at values. */
export function checkViewRows(cfg: GatewayWh24Config, view: ViewKey, rows: Record<string, unknown>[]): Omit<ViewProbe, 'view' | 'query'> {
  const columns = rows[0] ? Object.keys(rows[0]) : [];
  if (!rows.length) return { ok: true, rows: 0, columns, problems: [], note: 'no rows, columns not checked' };
  const has = (col: string) => rows.some((r) => Object.prototype.hasOwnProperty.call(r, col));
  const problems: string[] = [];
  const datastore = VIEW_DATASTORE[view];
  if (datastore || USER_VIEWS.includes(view)) {
    if (!has(cfg.viewColumns.recordId)) problems.push(`record id column "${cfg.viewColumns.recordId}" (viewColumns.recordId) missing`);
  }
  if (datastore) {
    const missing = Object.entries(cfg.fields[datastore]).filter(([id]) => !id.startsWith('_')).filter(([, key]) => !has(key));
    for (const [id, key] of missing) problems.push(`fields.${datastore}.${id} = "${key}" missing`);
  }
  if (view === 'openTasks') {
    if (!has(cfg.viewColumns.cardId)) problems.push(`card id column "${cfg.viewColumns.cardId}" (viewColumns.cardId) missing`);
    if (cfg.viewColumns.taskCardId !== cfg.viewColumns.cardId && !has(cfg.viewColumns.taskCardId)) problems.push(`task card column "${cfg.viewColumns.taskCardId}" (viewColumns.taskCardId) missing`);
  }
  if (view === 'taskHistory') {
    for (const k of ['taskId', 'taskCompletedDate'] as const) if (!has(cfg.viewColumns[k])) problems.push(`"${cfg.viewColumns[k]}" (viewColumns.${k}) missing`);
  }
  return { ok: problems.length === 0, rows: rows.length, columns, problems };
}

/** Removes the tenant id, bearer tokens and anything that looks like a mobile number or a 6-digit code. */
export function maskSecrets(text: string, tenant?: string): string {
  let out = text;
  if (tenant) out = out.split(tenant).join('<tenant>').split(encodeURIComponent(tenant)).join('<tenant>');
  return out
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <token>')
    .replace(/("?(?:access_token|token|refresh_token|client_secret)"?\s*[:=]\s*"?)[^",\s}]+/gi, '$1<hidden>')
    // Sri Lankan mobiles (07X…, 947X…, +94 7X…): only the last 2 digits are kept.
    .replace(/(?<![\d])(?:\+?94[\s-]?|0)?7\d[\s-]?\d{3}[\s-]?\d{4}(?!\d)/g, (m) => `•••${m.replace(/\D/g, '').slice(-2)}`)
    .replace(/\b\d{6}\b/g, '••••••');
}
