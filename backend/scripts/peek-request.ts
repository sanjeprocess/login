/**
 * Read-only look at one request in WorkHub24 (npm run peek -- IBG-2026-00044).
 * Prints the ds_request status, the WF-01 card status and consent/referral fields, and which WF-01 tasks
 * are open for the card. Never writes anything and never sends an SMS. Prints no mobile, no code value
 * (only whether a consent code is set) and no token.
 */
import { config } from '../src/config.js';
import { loadGatewayWh24Config } from '../src/gateway/wh24/gatewayConfig.js';
import { maskSecrets } from '../src/gateway/wh24/probeViews.js';
import { Wh24Rest } from '../src/gateway/wh24/rest.js';

const requestNo = process.argv[2];
if (!requestNo) {
  console.error('Usage: npm run peek -- IBG-2026-00044');
  process.exit(2);
}
const cfg = loadGatewayWh24Config();
const rest = new Wh24Rest({ baseUrl: config.WH24_BASE_URL, tenant: config.WH24_TENANT_ID, clientId: config.WH24_CLIENT_ID, clientSecret: config.WH24_CLIENT_SECRET, grantType: config.WH24_GRANT_TYPE });
const mask = (t: string) => maskSecrets(t, config.WH24_TENANT_ID);

try {
  const ds = cfg.fields.ds_request;
  const row = (await rest.view(cfg.views.requests, {})).find((r) => String(r[ds.requestNo] ?? '') === requestNo);
  if (!row) {
    console.log(`${requestNo}: no ds_request row.`);
    process.exit(1);
  }
  const cardId = String(row[ds.cardId] ?? '');
  console.log(`ds_request status: ${String(row[ds.status] ?? '')}  card: ${cardId || '(none)'}`);
  if (!cardId) process.exit(0);
  const card = await rest.getCard(cfg.workflows['WF-01'], cardId);
  const f = cfg.fields['WF-01'];
  const pick = (k: string) => String(card[k] ?? '');
  console.log(`WF-01 card status: ${pick(f.status)}`);
  console.log(`  referralReasons: ${pick(f.d_referralReasons) || '(empty)'}  referralResult: ${pick(f.referralResult) || '(empty)'}`);
  console.log(`  consentCode set: ${pick(f.e_consentCode) ? 'yes' : 'no'}  consentRound: ${pick(f.e_consentRound) || '(empty)'}  consentResult: ${pick(f.e_consentResult) || '(empty)'}`);
  for (const [key, name] of Object.entries(cfg.tasks['WF-01'])) {
    const rows = await rest.view(cfg.views.openTasks, { Workflow_Id: cfg.workflows['WF-01'], Task_Name: name });
    const mine = rows.filter((r) => String(r[cfg.viewColumns.taskCardId] ?? '') === cardId);
    const open = mine.filter((r) => !r[cfg.viewColumns.taskCompletedDate]);
    console.log(`  task ${key} "${name}": ${open.length ? 'OPEN' : mine.length ? 'done' : '-'}`);
  }
} catch (error) {
  console.error(mask(error instanceof Error ? error.message : String(error)));
  process.exit(1);
}
