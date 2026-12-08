import { ApiError } from '../errors.js';
import type { WorkHub24Card, WorkHub24Client } from '../wh24/client.js';

/** Email-link screens. Screen 2 ("response") and Screen 4 ("binding") are both insurer screens. */
export type LinkedScreen = 'response' | 'compare' | 'binding' | 'payment';

interface AccessUser {
  role: 'finance' | 'insurer' | 'asib';
  partner?: string;
  insurer?: string;
  insurerCode?: string;
}

/**
 * Is the signed-in insurer the one this request is with? Never reads selectedInsurers (F1): the
 * API does not return table rows.
 * - currentInsurer (G4, a name) when filled;
 * - otherwise currentInsurerEmail (G5), mapped to an insurer through the insurers view (contactEmail);
 * - on Screen 4 (binding) and payment, also the selected insurer (I2), as a safety net in case the
 *   current* fields are not filled (only the selected insurer may bind).
 */
export async function isLinkedInsurer(
  client: WorkHub24Client,
  fields: Record<string, unknown>,
  insurer: { insurer?: string; insurerCode?: string },
  screen?: LinkedScreen
): Promise<boolean> {
  const name = String(insurer.insurer ?? '');
  const code = String(insurer.insurerCode ?? '');
  const matches = (value: string) => Boolean(value) && ((Boolean(name) && value === name) || (Boolean(code) && value === code));

  // Payment is closed to insurers; letting I2 through there shows "request closed", not "not linked".
  if ((screen === 'binding' || screen === 'payment') && matches(String(fields.I2 ?? '').trim())) return true;

  const currentName = String(fields.G4 ?? '').trim();
  if (currentName) return matches(currentName);

  const currentEmail = String(fields.G5 ?? '').trim().toLowerCase();
  if (!currentEmail) return false;
  const rows = await client.queryDatastore('ds_insurer', {});
  const row = rows.find((candidate) => String(candidate.contactEmail ?? '').trim().toLowerCase() === currentEmail);
  if (!row) return false;
  return matches(String(row.name ?? '')) || matches(String(row.insurerCode ?? ''));
}

/** Finance users may open requests of their own finance partner (WF-01 A4 holds the partner name). */
export function isLinkedFinanceUser(fields: Record<string, unknown>, user: { partner?: string }): boolean {
  const partner = String(user.partner ?? '');
  return Boolean(partner) && String(fields.A4 ?? '') === partner;
}

/**
 * The request check for a signed-in user on one screen. Run on every screen route as well as in
 * /otp/request: a /login session is not tied to a request, so the route must check it.
 */
export async function requireLinkedToRequest(
  client: WorkHub24Client,
  card: WorkHub24Card,
  user: AccessUser,
  screen?: LinkedScreen
): Promise<void> {
  // Legacy webform screens are for finance and insurer users only.
  if (user.role === 'asib') throw new ApiError('NOT_AUTHORISED', 'This screen is for finance and insurer users.');
  if (user.role === 'finance') {
    if (!isLinkedFinanceUser(card.fields, user)) {
      throw new ApiError('NOT_AUTHORISED', 'Finance user is not linked to this request.');
    }
    return;
  }
  if (!(await isLinkedInsurer(client, card.fields, user, screen))) {
    throw new ApiError('NOT_AUTHORISED', 'Insurer is not linked to this request.');
  }
}
