import { config } from '../config.js';
import { MAX_TASK_WAIT_MS, type WorkHub24Client } from '../wh24/client.js';
import { formatSmsMobile } from '../wh24/mobileFormat.js';
import type { DirectoryUser } from './users.js';

/** WF-02 step the backend completes with the result of a sign-in code. */
export const WF02_RESULT_TASK = 'Awaiting Verification';

export type Wf02Result = 'Verified' | 'Failed' | 'Expired';

export function wf02Purpose(role: DirectoryUser['role']): string {
  // ASIB staff: the WF-02 purpose value is TODO_FROM_REN (WH24_WF02_ASIB_PURPOSE) until Ren confirms the option.
  if (role === 'asib') return config.WH24_WF02_ASIB_PURPOSE;
  return role === 'finance' ? 'Finance User Sign-in' : 'Insurer Sign-in';
}

/** Mobile shown on the WF-02 card and in logs: last 4 digits only. */
export function maskMobile(mobile: string) {
  const digits = mobile.replace(/\D/g, '');
  if (digits.length < 4) return mobile;
  return `●●● ●●● ${digits.slice(-4)}`;
}

/**
 * Creates the WF-02 card that sends a sign-in code by SMS. Used by both sign-ins (email link and
 * /login), so every code goes through the same WF-02 workflow (config WH24_WF02_ID).
 */
export async function createSignInCodeCard(
  client: WorkHub24Client,
  user: Pick<DirectoryUser, 'role' | 'email' | 'mobile'>,
  code: string,
  requestRef = ''
): Promise<string> {
  const purpose = wf02Purpose(user.role);
  const masked = maskMobile(user.mobile);
  const created = await client.createItem('WF-02', {
    receipentEmail: user.email,
    oTPMobile: formatSmsMobile(user.mobile),
    mobile: masked,
    oTPCode: code,
    purpose,
    requestRef,
    sentAt: new Date().toISOString(),
    title: `OTP · ${purpose} · ${masked}`
  });
  // No personal data in logs: never the email, mobile or code.
  console.info('WF-02 card created', { id: created.itemId, purpose });
  if (!created.title?.trim()) {
    console.warn('WorkHub24 created a WF-02 card without a title.', { itemId: created.itemId });
  }
  return created.itemId;
}

/** Records the code's outcome on its WF-02 card and completes "Awaiting Verification". */
export async function updateWf02Result(client: WorkHub24Client, cardId: string, result: Wf02Result): Promise<void> {
  // The WF-02 card was created moments ago; "Awaiting Verification" opens only once WH24 has
  // finished "Send OTP Code", so this is the one lookup allowed to wait for its task.
  await client.updateAndCompleteTaskForWorkflow('WF-02', cardId, WF02_RESULT_TASK, { oTPResult: result }, {
    waitForTaskMs: MAX_TASK_WAIT_MS
  });
}
