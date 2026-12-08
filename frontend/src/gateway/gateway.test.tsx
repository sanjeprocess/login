import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { setAppSession } from '../lib/session';
import { currentLocation, renderApp } from '../test/utils';
import { MOCK_GATEWAY } from './mock';

const SLOW = { timeout: 4000 };

const USERS = {
  'FU-01': { role: 'finance', name: 'Nadeesha Fernando', partner: 'Northgate Finance PLC', branch: 'Colombo 02' },
  'IU-01': { role: 'insurer', name: 'Dilani Wickramasinghe', insurer: 'Insurer A' },
  'IU-02': { role: 'insurer', name: 'Dilan Jayasuriya', insurer: 'Insurer B' },
  'AU-01': { role: 'asib', name: 'Shehani Wickramasinghe', team: 'Motor desk' },
  'AU-02': { role: 'asib', name: 'Ravindu Kumarasinghe', team: 'Desk' },
} as const;

/** A signed-in session as /login would leave it (mock tokens carry the user code). */
function signInAs(code: keyof typeof USERS) {
  const u = USERS[code];
  setAppSession({ token: `mock-login-${u.role}-${code}-1`, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(), user: { ...u, email: '', userCode: code } });
}

async function type(user: ReturnType<typeof renderApp>['user'], label: RegExp, value: string) {
  const el = screen.getByLabelText(label);
  await user.clear(el);
  await user.type(el, value);
}

async function enterCode(user: ReturnType<typeof renderApp>['user'], code: string) {
  await user.click(screen.getByLabelText('Digit 1'));
  await user.paste(code);
}

describe('Quick quote wizard (Partner)', () => {
  it('runs all 11 steps: stop state, plans, live add-ons, consent with a new code after 3 wrong, submitted', async () => {
    signInAs('FU-01');
    const { user } = renderApp('/quote', { seed: false });
    await screen.findByRole('heading', { name: 'Choose a product' });
    expect(screen.getByRole('radio', { name: /motor/i })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('button', { name: /^continue/i }));
    await screen.findByRole('heading', { name: 'Policy type' });
    await user.click(screen.getByRole('button', { name: /^continue/i }));

    // Pre-qualification: No to Q1 stops the quote.
    await screen.findByRole('heading', { name: 'Pre-qualification' });
    const q1 = screen.getByRole('group', { name: 'The driver holds a valid driving licence' });
    await user.click(within(q1).getByRole('button', { name: 'No' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Quote stopped');
    expect(screen.getByRole('button', { name: /quote stopped/i })).toBeDisabled();
    await user.click(within(q1).getByRole('button', { name: 'Yes' }));
    for (const g of screen.getAllByRole('group').slice(1)) await user.click(within(g).getByRole('button', { name: 'Yes' }));
    await user.click(screen.getByRole('button', { name: /^continue/i }));

    await screen.findByRole('heading', { name: 'Pre-quote details' });
    await type(user, /^make$/i, 'Toyota');
    await type(user, /^model$/i, 'Aqua');
    await type(user, /year of manufacture/i, '2019');
    await type(user, /vehicle value/i, '8000000');
    expect(screen.getByLabelText(/vehicle value/i)).toHaveValue('8,000,000');
    await type(user, /main driver age/i, '34');
    await user.click(screen.getByRole('button', { name: /get quotes/i }));

    await screen.findByRole('heading', { name: 'Plans and premium' }, SLOW);
    const cards = screen.getAllByRole('button', { name: /select this plan|selected/i });
    expect(cards).toHaveLength(3);
    // Insurer A comprehensive for this vehicle (no add-ons yet): 231,453.
    expect(screen.getByText('LKR 231,453.00')).toBeInTheDocument();
    const insurerA = screen.getByText('LKR 231,453.00').closest('.ibg-quote') as HTMLElement;
    await user.click(within(insurerA).getByRole('button', { name: /select this plan/i }));
    await user.click(screen.getByRole('button', { name: /continue with insurer a/i }));

    await screen.findByRole('heading', { name: 'Add-on covers' });
    const summary = screen.getByRole('complementary', { name: 'Premium summary' });
    expect(within(summary).getByText('LKR 231,453.00')).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'SRCC' }));
    await user.click(screen.getByRole('switch', { name: 'Terrorism' }));
    await user.click(screen.getByRole('switch', { name: 'Personal Accident' }));
    // Live recalculation: 240,565 is the unit-test case (SRCC + Terrorism + PA).
    await waitFor(() => expect(within(summary).getByText('LKR 240,565.00')).toBeInTheDocument(), SLOW);
    await user.click(screen.getByRole('button', { name: /^continue/i }));

    await screen.findByRole('heading', { name: 'Policyholder details' });
    await user.click(screen.getByRole('button', { name: /^preview/i }));
    expect(screen.getByText('Enter the full name.')).toBeInTheDocument();
    await type(user, /full name/i, 'Kasun Perera');
    await type(user, /^nic$/i, '199012345678');
    await type(user, /^mobile$/i, '077 456 7123');
    await type(user, /^address$/i, '42/1 Peradeniya Road, Kandy');
    await type(user, /chassis no/i, 'NHP10-6789012');
    await type(user, /engine no/i, '1NZ-X123456');
    await user.click(screen.getByRole('button', { name: /^preview/i }));

    await screen.findByRole('heading', { name: 'Preview' });
    expect(screen.getAllByText('Insurer A · Comprehensive').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: /^continue/i }));

    await screen.findByRole('heading', { name: 'Customer agreement' });
    await user.click(screen.getByRole('button', { name: 'Yes, agrees' }));
    await user.click(screen.getByRole('button', { name: /^continue/i }));

    await screen.findByRole('heading', { name: 'Customer consent' }, SLOW);
    expect(await screen.findByText('+94 77 ••• 7123')).toBeInTheDocument();
    for (let i = 0; i < 3; i++) {
      await enterCode(user, '000000');
      await user.click(screen.getByRole('button', { name: /verify and submit/i }));
      if (i < 2) await screen.findByText(`That code is not correct. ${2 - i} attempt${2 - i === 1 ? '' : 's'} left.`);
    }
    expect(await screen.findByText('3 incorrect attempts')).toBeInTheDocument();
    expect(screen.getByText(/attempts remaining: 3 of 3/i)).toBeInTheDocument();

    await enterCode(user, MOCK_GATEWAY.consentCode);
    await user.click(screen.getByRole('button', { name: /verify and submit/i }));
    await screen.findByRole('heading', { name: 'Request submitted' }, SLOW);
    expect(screen.getByText(/^IBG-\d{4}-01481$/)).toBeInTheDocument();
    expect(screen.getByText('Binding')).toBeInTheDocument();
    expect(screen.getByText('Insurer A approves and binds cover, then uploads the policy, card and QR.')).toBeInTheDocument();
  }, 30_000);

  it('customer says No: the request goes to the underwriter without consent', async () => {
    signInAs('FU-01');
    const { user, ibg } = renderApp('/quote', { seed: false });
    await screen.findByRole('heading', { name: 'Choose a product' });
    await user.click(screen.getByRole('button', { name: /^continue/i }));
    await user.click(await screen.findByRole('button', { name: /^continue/i }));
    await screen.findByRole('heading', { name: 'Pre-qualification' });
    for (const g of screen.getAllByRole('group')) await user.click(within(g).getByRole('button', { name: 'Yes' }));
    await user.click(screen.getByRole('button', { name: /^continue/i }));
    await type(user, /^make$/i, 'Honda');
    await type(user, /^model$/i, 'Vezel');
    await type(user, /year of manufacture/i, '2021');
    await type(user, /vehicle value/i, '11500000');
    await type(user, /main driver age/i, '40');
    await user.click(screen.getByRole('button', { name: /get quotes/i }));
    await user.click(await screen.findByRole('button', { name: /continue with insurer c/i }, SLOW));
    await user.click(await screen.findByRole('button', { name: /skip add-ons/i }));
    await type(user, /full name/i, 'Tharindu Silva');
    await type(user, /^nic$/i, '921543876V');
    await type(user, /^mobile$/i, '0761182209');
    await type(user, /^address$/i, '15 Station Road, Dehiwala');
    await type(user, /chassis no/i, 'RU3-1204417');
    await type(user, /engine no/i, 'LEB-7781203');
    await user.click(screen.getByRole('button', { name: /^preview/i }));
    await user.click(await screen.findByRole('button', { name: /^continue/i }));
    await user.click(await screen.findByRole('button', { name: 'No' }));
    expect(screen.getByText("This goes to Insurer C's underwriter")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /send to underwriter/i }));
    expect(screen.getByText('Say what the customer disagrees with.')).toBeInTheDocument();
    await type(user, /what does the customer disagree with/i, 'Wants a lower excess');
    await user.click(screen.getByRole('button', { name: /send to underwriter/i }));
    await screen.findByRole('heading', { name: 'Request submitted' }, SLOW);
    expect(screen.getByText('Referred')).toBeInTheDocument();
    const [r] = await ibg.listRequests('mock-login-finance-FU-01-1');
    expect(r).toMatchObject({ status: 'Referred', agreement: 'No', referral: { source: 'customer', disagreement: 'Wants a lower excess' } });
  }, 30_000);
});

describe('Partner workspace', () => {
  it('lists only this branch\'s requests and opens the request detail', async () => {
    signInAs('FU-01');
    const { user } = renderApp('/p/requests');
    await screen.findByRole('heading', { name: 'My requests' });
    const table = await screen.findByRole('table', {}, SLOW);
    expect(within(table).getByText('Kasun Perera')).toBeInTheDocument();
    // Sanduni Peiris belongs to the Kandy City branch.
    expect(within(table).queryByText('Sanduni Peiris')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Referred' }));
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    await user.click(within(table).getByRole('link', { name: /IBG-\d{4}-01484/ }));
    await screen.findByRole('heading', { name: /^request IBG-\d{4}-01484$/i }, SLOW);
    expect(screen.getByRole('region', { name: 'Chosen quote' })).toHaveTextContent('Insurer A');
  });

  it('sends a workspace without the right role to /login with next', async () => {
    signInAs('FU-01');
    renderApp('/i/home');
    await screen.findByRole('heading', { name: /^sign in$/i });
    expect(currentLocation()).toBe(`/login?next=${encodeURIComponent('/i/home')}`);
  });
});

describe('Insurer workspace', () => {
  it('approves binding, then uploads the policy: status Policy issued', async () => {
    signInAs('IU-01');
    const { user } = renderApp('/i/bindings');
    await screen.findByRole('heading', { name: 'Binding queue' });
    const table = await screen.findByRole('table', {}, SLOW);
    await user.click(within(table).getByRole('link', { name: /01483/ }));
    await screen.findByRole('heading', { name: /approve binding · IBG-\d{4}-01483/i }, SLOW);
    expect(screen.getByRole('region', { name: 'Binding checks' })).toHaveTextContent('Customer consent verified by OTP');
    await user.click(screen.getByRole('button', { name: 'Approve binding' }));
    await screen.findByText('Cover bound', {}, SLOW);
    await user.click(screen.getByRole('button', { name: 'Upload policy' }));

    await screen.findByRole('heading', { name: /upload policy · IBG-\d{4}-01483/i }, SLOW);
    await user.click(screen.getByRole('button', { name: 'Submit policy' }));
    expect(screen.getByText('Enter the policy number.')).toBeInTheDocument();
    expect(screen.getByText('Attach the policy PDF.')).toBeInTheDocument();
    await type(user, /policy number/i, 'A/MV/26/000101');
    await user.upload(screen.getByLabelText('Policy PDF'), new File(['%PDF'], 'policy.pdf', { type: 'application/pdf' }));
    expect(screen.getByText('policy.pdf')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Submit policy' }));
    expect(await screen.findByText('Policy issued', {}, SLOW)).toBeInTheDocument();
    expect(screen.getByText('Policy A/MV/26/000101 is now with the partner and the customer.')).toBeInTheDocument();
  }, 20_000);

  it("never shows another insurer's requests", async () => {
    signInAs('IU-02');
    const { ibg } = renderApp('/i/bindings');
    const table = await screen.findByRole('table', {}, SLOW);
    expect(within(table).queryByText('Nuwan Jayawardena')).not.toBeInTheDocument();
    const all = await ibg.listRequests('mock-login-insurer-IU-02-1');
    expect(all.every((r) => r.quote.insurerCode === 'INSB')).toBe(true);
    await expect(ibg.getRequest('mock-login-insurer-IU-02-1', `IBG-${new Date().getFullYear()}-01483`)).rejects.toThrow('Request not found.');
  });

  it('decides a referral with a loading', async () => {
    signInAs('IU-01');
    const { user } = renderApp('/i/referrals');
    const table = await screen.findByRole('table', {}, SLOW);
    await user.click(within(table).getByRole('link', { name: /01484/ }));
    await screen.findByRole('heading', { name: /referral IBG-\d{4}-01484/i }, SLOW);
    expect(screen.getByText('Why this was referred')).toBeInTheDocument();
    await type(user, /^reason$/i, 'Young driver. Approved with 15% loading.');
    await user.click(screen.getByRole('button', { name: 'Submit decision' }));
    expect(await screen.findByText('Decision sent', {}, SLOW)).toBeInTheDocument();
  });
});

describe('ASIB workspace', () => {
  it('pricing versions: the uploader cannot approve; a second person can', async () => {
    signInAs('AU-01');
    const first = renderApp('/a/pricing', { seed: false });
    await first.user.click(await screen.findByRole('button', { name: /upload macro/i }, SLOW));
    await type(first.user, /^version$/i, 'INS-A-v2');
    await type(first.user, /comprehensive rate change/i, '0.1');
    await first.user.upload(screen.getByLabelText('Rating workbook'), new File(['x'], 'Insurer_A_v2.xlsx'));
    await first.user.click(screen.getByRole('button', { name: /upload and test/i }));
    expect(await screen.findByText(/12 of 12 test cases passed/, {}, SLOW)).toBeInTheDocument();
    expect(screen.getByText('No · you uploaded it')).toBeInTheDocument();
    first.unmount();

    signInAs('AU-02');
    const { user } = renderApp('/a/pricing', { ibg: first.ibg });
    await user.click(await screen.findByRole('button', { name: 'Approve version' }, SLOW));
    expect(await screen.findByText('Insurer A INS-A-v2 is live.', {}, SLOW)).toBeInTheDocument();
  });

  it('renders a designed static screen (claims)', async () => {
    signInAs('AU-01');
    renderApp('/a/claims');
    expect(await screen.findByRole('heading', { name: 'Claims' })).toBeInTheDocument();
    expect(screen.getByText('CLM-2026-0312')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Claims' })).toHaveAttribute('aria-current', 'page');
  });
});
