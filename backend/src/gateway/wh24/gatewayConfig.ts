import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TODO = 'TODO_FROM_REN';
export const DEFAULT_GATEWAY_WH24_FILE = fileURLToPath(new URL('../../../config/gateway-wh24.json', import.meta.url));

/** Datastore views return every row; openTasks is queried with its two task-history placeholders. */
export type ViewKey =
  | 'requests' | 'openTasks' | 'quotes' | 'policies' | 'pricingVersions' | 'auditLog'
  | 'insurers' | 'financeUsers' | 'insurerUsers' | 'asibUsers' | 'taskHistory';

export interface GatewayWh24Config {
  workflows: Record<'WF-01' | 'WF-03' | 'WF-04', string>;
  datastores: Record<'ds_request' | 'ds_quote' | 'ds_policy' | 'ds_pricing_version' | 'ds_audit_log' | 'ds_insurer', string>;
  views: Record<ViewKey, string>;
  /** Column names returned by datastore, task-history, and system task-history views. */
  viewColumns: Record<'cardId' | 'recordId' | 'taskId' | 'taskCardId' | 'taskCompletedDate' | 'taskStatus', string>;
  tasks: {
    'WF-01': { consent: string; consentSend: string; binding: string; documents: string; upload: string };
    'WF-03': { review: string };
    'WF-04': { approve: string };
  };
  fields: {
    'WF-01': Record<string, string>;
    'WF-03': Record<string, string>;
    'WF-04': Record<string, string>;
    ds_request: Record<string, string>;
    ds_quote: Record<string, string>;
    ds_policy: Record<string, string>;
    ds_pricing_version: Record<string, string>;
    ds_audit_log: Record<string, string>;
    ds_insurer: Record<string, string>;
  };
}

/** Views that already have an .env.local key (the login uses them too). */
export const VIEW_ENV: Partial<Record<ViewKey, string>> = {
  financeUsers: 'WH24_VIEW_FINANCE_USERS',
  insurerUsers: 'WH24_VIEW_INSURER_USERS',
  asibUsers: 'WH24_VIEW_ASIB_USERS',
  insurers: 'WH24_VIEW_INSURERS',
  taskHistory: 'WH24_VIEW_TASKS',
};

/**
 * Loads the config. A view still at TODO_FROM_REN takes its .env.local value when there is one,
 * so the user, insurer and task-history views need filling in only once.
 */
export function loadGatewayWh24Config(file = DEFAULT_GATEWAY_WH24_FILE, env: Record<string, string | undefined> = process.env): GatewayWh24Config {
  const cfg = JSON.parse(readFileSync(file, 'utf8')) as GatewayWh24Config;
  for (const [view, key] of Object.entries(VIEW_ENV) as [ViewKey, string][]) {
    if (cfg.views[view] === TODO && env[key]) cfg.views[view] = env[key]!;
  }
  return cfg;
}

/** A view ID from the gateway config, or '' while it is still TODO_FROM_REN (used by the login's user lookups). */
export function gatewayViewId(view: ViewKey): string {
  try {
    const id = (JSON.parse(readFileSync(DEFAULT_GATEWAY_WH24_FILE, 'utf8')) as GatewayWh24Config).views[view];
    return id && id !== TODO ? id : '';
  } catch {
    return '';
  }
}

/** Every "TODO_FROM_REN" left in the config, as dotted paths (e.g. "fields.WF-01.status"). */
export function placeholdersLeft(value: unknown, path = ''): string[] {
  if (value === TODO) return [path];
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !key.startsWith('_'))
      .flatMap(([key, child]) => placeholdersLeft(child, path ? `${path}.${key}` : key));
  }
  return [];
}

/** Maps design field ids to WorkHub24 keys: { status: 'Binding' } -> { <status key>: 'Binding' }. */
export function mapFields(keys: Record<string, string>, values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(values)) {
    if (value === undefined) continue;
    const key = keys[id];
    if (!key || key === TODO) throw new Error(`WorkHub24 field key for "${id}" is not configured.`);
    out[key] = value;
  }
  return out;
}
