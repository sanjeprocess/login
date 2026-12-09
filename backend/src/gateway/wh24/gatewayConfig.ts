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
    /** referral: the Input task WF-01 waits in after the Underwriting Referral sub-workflow (referralResult carries the result). */
    'WF-01': { consent: string; consentSend: string; referral: string; binding: string; documents: string; upload: string };
    'WF-03': { review: string };
    'WF-04': { approve: string };
  };
  /**
   * Longest JSON written to a datastore text field (requestJson, quoteJson, policyJson, versionJson). Longer JSON is
   * left out of the datastore row (WorkHub24 rejects the whole write); the full JSON stays on the workflow card.
   * Default 255.
   */
  datastoreJsonMax?: number;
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

/**
 * Like mapFields, for optional "readable" columns: a design id whose key is not in the config (or still
 * TODO_FROM_REN) is skipped instead of throwing, and so is an undefined value.
 */
export function mapOptionalFields(keys: Record<string, string>, values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(values)) {
    const key = keys[id];
    if (value === undefined || !key || key === TODO) continue;
    out[key] = value;
  }
  return out;
}

/** Every key the backend reads or writes, by config section (a missing key fails only when it is first used). */
export const REQUIRED_CONFIG_KEYS = {
  workflows: ['WF-01', 'WF-03', 'WF-04'],
  datastores: ['ds_request', 'ds_quote', 'ds_policy', 'ds_pricing_version', 'ds_audit_log', 'ds_insurer'],
  views: ['requests', 'openTasks', 'quotes', 'policies', 'pricingVersions', 'auditLog', 'insurers', 'financeUsers', 'insurerUsers', 'asibUsers', 'taskHistory'],
  viewColumns: ['cardId', 'recordId', 'taskId', 'taskCardId', 'taskCompletedDate', 'taskStatus'],
  'tasks.WF-01': ['consent', 'consentSend', 'referral', 'binding', 'documents', 'upload'],
  'tasks.WF-03': ['review'],
  'tasks.WF-04': ['approve'],
  'fields.WF-01': [
    'requestNo', 'status', 'requestJson', 'a_partnerCode', 'a_partnerName', 'a_branch', 'a_createdBy', 'a_createdByEpf', 'a_partnerEmail', 'a_partnerMobile',
    'a_product', 'a_policyType', 'b_customerName', 'b_customerNic', 'b_customerMobile', 'b_customerEmail', 'b_customerAddress', 'c_vehicleCategory', 'c_make',
    'c_model', 'c_year', 'c_value', 'c_usage', 'c_registrationNo', 'c_chassisNo', 'c_engineNo', 'c_financeRef', 'd_insurerCode', 'd_insurerName', 'd_insurerEmail',
    'd_plan', 'd_bindingMethod', 'd_premium', 'd_sumInsured', 'd_addOns', 'd_quoteRecordId', 'd_referralReasons', 'referralResult', 'e_agreement', 'e_disagreement',
    'e_consentCode', 'e_consentRound', 'e_consentResult', 'f_coverStart', 'f_bindingNote', 'f_bindingResult', 'f_policyNo', 'f_policyStart', 'f_policyEnd',
    'f_policyPdf', 'f_insuranceCard', 'f_qrCode', 'g_coverNoteNo', 'g_coverNoteUrl', 'g_coverNoteAt', 'g_docPhotos', 'g_docValuation', 'g_docProposal', 'g_docsUpdatedBy'
  ],
  'fields.WF-03': ['requestNo', 'result', 'loadingPct', 'revisedPremium', 'reason'],
  'fields.WF-04': ['versionId', 'insurerCode', 'version', 'fileUrl', 'testResult', 'uploadedBy', 'approvedBy', 'versionJson', 'approvalResult'],
  'fields.ds_quote': ['requestNo', 'insurerCode', 'plan', 'premium', 'validUntil', 'pricingVersion', 'breakdownJson'],
  'fields.ds_request': ['requestNo', 'cardId', 'status', 'partnerCode', 'branch', 'insurerCode', 'customerName', 'vehicleSummary', 'plan', 'premium', 'createdAt', 'updatedAt', 'referralCardId', 'coverNoteNo', 'coverNoteAt', 'docPhotos', 'docValuation', 'docProposal', 'requestJson'],
  'fields.ds_policy': ['policyNo', 'requestNo', 'insurerCode', 'partnerCode', 'branch', 'startDate', 'endDate', 'premium', 'paymentStatus', 'policyStatus', 'lastUpdatedAt', 'lastUpdatedBy', 'updateSource', 'policyJson'],
  'fields.ds_pricing_version': ['versionId', 'insurerCode', 'version', 'status', 'versionJson'],
  'fields.ds_audit_log': ['at', 'who', 'role', 'action', 'record', 'details'],
  'fields.ds_insurer': ['code', 'name', 'active', 'pricingMethod', 'bindingMethod', 'quoteApiUrl', 'acceptReferrals', 'referralHours', 'contactEmail', 'partnerCommissionPct']
} as const;

export interface ConfigCheck {
  /** Dotted paths still at TODO_FROM_REN. */
  placeholders: string[];
  /** Dotted paths that are missing, not a string, empty, or padded with spaces. */
  invalid: { path: string; problem: string }[];
}

/**
 * Dry check of the gateway config (probe-wh24 --dry): lists every placeholder left and every view, view column,
 * task or field key that is not a usable string. Sends nothing to WorkHub24.
 */
export function checkGatewayConfig(cfg: unknown): ConfigCheck {
  const invalid: ConfigCheck['invalid'] = [];
  const at = (path: string) => path.split('.').reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), cfg);
  const sections = Object.entries(REQUIRED_CONFIG_KEYS) as [string, readonly string[]][];
  for (const [section, keys] of sections) {
    const node = section.startsWith('fields.') || section.startsWith('tasks.') ? at(section.split('.')[0]!) : at(section);
    const holder = section.includes('.') ? (node as Record<string, unknown> | undefined)?.[section.slice(section.indexOf('.') + 1)] : node;
    for (const key of keys) {
      const path = `${section}.${key}`;
      const value = holder && typeof holder === 'object' ? (holder as Record<string, unknown>)[key] : undefined;
      if (value === undefined) invalid.push({ path, problem: 'missing' });
      else if (typeof value !== 'string') invalid.push({ path, problem: `not a string (${typeof value})` });
      else if (!value.trim()) invalid.push({ path, problem: 'empty' });
      else if (value !== value.trim()) invalid.push({ path, problem: 'leading or trailing spaces' });
    }
    // Any extra key in a section must be a usable string too.
    if (holder && typeof holder === 'object') {
      for (const [key, value] of Object.entries(holder as Record<string, unknown>)) {
        if (keys.includes(key) || key.startsWith('_')) continue;
        if (typeof value !== 'string' || !value.trim()) invalid.push({ path: `${section}.${key}`, problem: 'not a non-empty string' });
      }
    }
  }
  return { placeholders: placeholdersLeft(cfg), invalid };
}
