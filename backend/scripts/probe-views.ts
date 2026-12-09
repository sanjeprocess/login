/**
 * Read-only live check of every view in config/gateway-wh24.json (npm run probe:views).
 * Uses .env.local (WH24_* settings and the user, insurer and task-history view fallbacks).
 * Gets a token, then one GET per view. Never creates or changes a card, record or task, and never sends an SMS.
 * Prints column names only: no token, no row values (so no mobiles or OTP codes).
 */
import { config } from '../src/config.js';
import { loadGatewayWh24Config, placeholdersLeft, type ViewKey } from '../src/gateway/wh24/gatewayConfig.js';
import { checkViewRows, maskSecrets, viewQuery } from '../src/gateway/wh24/probeViews.js';
import { Wh24Rest } from '../src/gateway/wh24/rest.js';

const missing = (['WH24_BASE_URL', 'WH24_TENANT_ID', 'WH24_CLIENT_ID', 'WH24_CLIENT_SECRET'] as const).filter((k) => !config[k]);
if (missing.length) {
  console.error(`Missing in backend/.env.local: ${missing.join(', ')}. Nothing was sent.`);
  process.exit(2);
}
const cfg = loadGatewayWh24Config();
const left = placeholdersLeft(cfg);
if (left.length) console.log(`Note: ${left.length} TODO_FROM_REN left (${left.join(', ')}); those views are skipped.\n`);

const rest = new Wh24Rest({ baseUrl: config.WH24_BASE_URL, tenant: config.WH24_TENANT_ID, clientId: config.WH24_CLIENT_ID, clientSecret: config.WH24_CLIENT_SECRET, grantType: config.WH24_GRANT_TYPE });
const mask = (t: string) => maskSecrets(t, config.WH24_TENANT_ID);

let failed = 0;
for (const view of Object.keys(cfg.views) as ViewKey[]) {
  const id = cfg.views[view];
  const query = viewQuery(cfg, view);
  const label = `${view}${Object.keys(query).length ? ` (${Object.keys(query).join(', ')})` : ''}`;
  if (!id || id === 'TODO_FROM_REN') {
    console.log(`SKIP  ${label}: view id not configured`);
    continue;
  }
  try {
    const rows = await rest.view(id, query);
    const r = checkViewRows(cfg, view, rows);
    if (!r.ok) failed += 1;
    console.log(`${r.ok ? 'OK  ' : 'FAIL'}  ${label}: ${r.rows} row${r.rows === 1 ? '' : 's'}${r.note ? `, ${r.note}` : ''}`);
    if (r.columns.length) console.log(`      columns: ${r.columns.join(', ')}`);
    for (const p of r.problems) console.log(`      missing: ${p}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${label}: ${mask(error instanceof Error ? error.message : String(error))}`);
  }
}
console.log(`\n${failed ? `${failed} view(s) FAILED` : 'All configured views OK'} (read-only: no cards, records, tasks or SMS).`);
process.exit(failed ? 1 : 0);
