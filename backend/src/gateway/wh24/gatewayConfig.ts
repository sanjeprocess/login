import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TODO = 'TODO_FROM_REN';
export const DEFAULT_GATEWAY_WH24_FILE = fileURLToPath(new URL('../../../config/gateway-wh24.json', import.meta.url));

export interface GatewayWh24Config {
  workflows: Record<'WF-01' | 'WF-03' | 'WF-04', string>;
  datastores: Record<'ds_quote' | 'ds_policy' | 'ds_pricing_version' | 'ds_audit_log', string>;
  views: Record<'taskHistory' | 'requests' | 'requestByNo' | 'referralByRequest' | 'policies' | 'policyByNo' | 'pricingVersions' | 'auditLog', string>;
  viewPlaceholders: Record<'requestNo' | 'policyNo' | 'partnerCode' | 'branch' | 'insurerCode', string>;
  viewColumns: Record<'requestJson' | 'cardId' | 'quoteRecordId' | 'referralCardId' | 'policyJson' | 'versionJson' | 'versionCardId', string>;
  tasks: {
    'WF-01': { consent: string; binding: string; upload: string };
    'WF-03': { review: string };
    'WF-04': { approve: string };
  };
  fields: {
    'WF-01': Record<string, string>;
    'WF-03': Record<string, string>;
    'WF-04': Record<string, string>;
    ds_quote: Record<string, string>;
    ds_policy: Record<string, string>;
    ds_pricing_version: Record<string, string>;
    ds_audit_log: Record<string, string>;
  };
}

export function loadGatewayWh24Config(file = DEFAULT_GATEWAY_WH24_FILE): GatewayWh24Config {
  return JSON.parse(readFileSync(file, 'utf8')) as GatewayWh24Config;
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
