import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { setAppSession } from '../lib/session';
import { currentLocation, renderApp } from '../test/utils';
import { MOCK_GATEWAY } from './mock';

const SLOW = { timeout: 4000 };

const USERS = {
  'FU-01': { role: 'finance', name: 'Nadeesha Fernando', partner: 'Bank of Ceylon', branch: 'Colombo 02', epfNo: 'BOC-10482', access: 'Branch' },
  'FU-03': { role: 'finance', name: 'Chaminda Rathnayake', partner: 'Bank of Ceylon', branch: 'Head office', epfNo: 'BOC-04415', access: 'All branches' },
  'IU-01': { role: 'insurer', name: 'Dilani Wickramasinghe', insurer: 'Fairfirst Insurance' },
  'IU-02': { role: 'insurer', name: 'Dilan Jayasuriya', insurer: 'Orient Insurance' },
  'AU-01': { role: 'asib', name: 'Shehani Wickramasinghe', team: 'Motor desk' },
  'AU-02': { role: 'asib', name: 'Ravindu Kumarasinghe', team: 'Desk' },
} as const;

/** Seeded request numbers (mock.ts seed order). */
const year = new Date().getFullYear();
const NO = { awaitingPolicy: '01483', docsPending: '01484', binding: '01486', referred: '01487' };

/** A signed-in session as /login would leave it (mock tokens carry the user code). */
function signInAs(code: keyof typeof USERS) {
  const u = USERS[code];
  setAppSession({ token: `mock-login-${u.role}-${code}-1`, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(), user: { ...u, email: '', userCode: code } });
}

type User = ReturnType<typeof renderApp>['user'];

async function type(user: User, label: RegExp, value: string) {
  const el = screen.getByLabelText(label);
  await user.clear(el);
  await user.type(el, value);
}

async function enterCode(user: User, code: string) {
  await user.click(screen.getByLabelText('Digit 1'));
  await user.paste(code);
}

async function fillHolder(user: User, who: { name: string; nic: string; mobile: string; address: string; chassis: string; engine: string }) {
  await type(user, /full name/i, who.name);
  await type(user, /^nic$/i, who.nic);
  await type(user, /^mobile$/i, who.mobile);
  await type(user, /^address$/i, who.address);
  await type(user, /chassis no/i, who.chassis);
  await type(user, /engine no/i, who.engine);
}

describe('Quick quote wizard (Partner)', () => {
  it('runs the 9 steps in order: policyholder toggle, Yes defaults, add-ons on Details, plan tiles, preview edit, consent, submitted', async () => {
    signInAs('FU-01');
    const { user } = renderApp('/quote', { seed: false });
    await screen.findByRole('heading', { name: 'Choose a product' });
    const steps = within(screen.getByRole('navigation', { name: 'Quote steps' })).getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(steps).toEqual(['Step 1: Product', 'Step 2: Policyholder', 'Step 3: Pre-qualification', 'Step 4: Details', 'Step 5: Plans', 'Step 6: Preview', 'Step 7: Agreement', 'Step 8: Consent', 'Step 9: Submitted']);
    expect(screen.getByRole('radio', { name: /motor/i })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('button', { name: /^continue/i }));

    // Policyholder: the Individual / Corporate toggle at the top switches NIC and Business reg No.
    await screen.findByRole('heading', { name: 'Policyholder details' });
    const holderType = screen.getByRole('group', { name: 'Policyholder type' });
    expect(within(holderType).getByRole('button', { name: 'Individual' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(holderType).getByRole('button', { name: 'Corporate' }));
    expect(screen.getByLabelText('Business registration No')).toBeInTheDocument();
    await user.click(within(holderType).getByRole('button', { name: 'Individual' }));
    expect(screen.getByLabelText(/^nic$/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^continue/i }));
    expect(screen.getByText('Enter the full name.')).toBeInTheDocument();
    await fillHolder(user, { name: 'Kasun Perera', nic: '199012345678', mobile: '077 456 7123', address: '42/1 Peradeniya Road, Kandy', chassis: 'NHP10-6789012', engine: '1NZ-X123456' });
    await user.click(screen.getByRole('button', { name: /^continue/i }));

    // Pre-qualification: every answer starts at Yes; No to Q1 stops the quote.
    await screen.findByRole('heading', { name: 'Pre-qualification' });
    const groups = screen.getAllByRole('group').filter((g) => within(g).queryByRole('button', { name: 'Yes' }));
    expect(groups).toHaveLength(5);
    for (const g of groups) expect(within(g).getByRole('button', { name: 'Yes' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^continue/i })).toBeEnabled();
    const q1 = screen.getByRole('group', { name: 'The driver holds a valid driving licence' });
    await user.click(within(q1).getByRole('button', { name: 'No' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Quote stopped');
    expect(screen.getByRole('button', { name: /quote stopped/i })).toBeDisabled();
    await user.click(within(q1).getByRole('button', { name: 'Yes' }));
    await user.click(screen.getByRole('button', { name: /^continue/i }));

    // Details: usage Private / Hiring / Rent, and the add-on covers column (no Windscreen).
    await screen.findByRole('heading', { name: 'Pre-quote details' });
    expect(within(screen.getByRole('group', { name: 'Usage' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['Private', 'Hiring', 'Rent']);
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes.map((b) => b.closest('label')!.querySelector('b')!.textContent)).toEqual(['Riot / SRCC', 'Terrorism', 'Flood', 'Personal Accident', 'Towing charges']);
    expect(boxes.every((b) => !(b as HTMLInputElement).checked)).toBe(true);
    expect(screen.queryByText(/windscreen/i)).not.toBeInTheDocument();
    await type(user, /^make$/i, 'Toyota');
    await type(user, /^model$/i, 'Aqua');
    await type(user, /year of manufacture/i, '2019');
    await type(user, /vehicle value/i, '8000000');
    expect(screen.getByLabelText(/vehicle value/i)).toHaveValue('8,000,000');
    await type(user, /main driver age/i, '34');
    await user.click(screen.getByRole('checkbox', { name: /^Riot \/ SRCC/ }));
    await user.click(screen.getByRole('checkbox', { name: /^Terrorism/ }));
    await user.click(screen.getByRole('checkbox', { name: /^Personal Accident/ }));
    expect(screen.getByRole('checkbox', { name: /^Riot \/ SRCC/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: /get quotes/i }));

    // Plans: Comprehensive premiums already include the add-ons (240,565 = SRCC + Terrorism + PA).
    await screen.findByRole('heading', { name: 'Plans and premium' }, SLOW);
    expect(screen.getAllByRole('button', { name: /select this plan|selected/i })).toHaveLength(3);
    const fairfirst = screen.getByTestId('tile-INS-A-COMP');
    expect(within(fairfirst).getByText('Fairfirst Insurance')).toBeInTheDocument();
    expect(within(fairfirst).getByText('LKR 240,565.00')).toBeInTheDocument();
    expect(within(fairfirst).getByText('Includes Riot / SRCC, Terrorism, Personal Accident')).toBeInTheDocument();
    expect(within(fairfirst).getByText("What's covered")).toBeInTheDocument();
    expect(within(fairfirst).getByText('Accidental damage to your vehicle')).toBeInTheDocument();
    expect(within(fairfirst).queryByText(/excess/i)).not.toBeInTheDocument();
    // Key exclusions: a collapsed dropdown that expands the tile in place, from the keyboard too.
    const toggle = within(fairfirst).getByRole('button', { name: 'Key exclusions' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(fairfirst).queryByText('· Racing, rallies and speed tests')).not.toBeInTheDocument();
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(fairfirst).getByText('· Racing, rallies and speed tests')).toBeInTheDocument();
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)).not.toBeNull();

    // Third Party: add-ons do not apply; HNB General has no TP exclusions, so no dropdown.
    await user.click(within(screen.getByRole('group', { name: 'Plan' })).getByRole('button', { name: 'Third Party' }));
    const hnbTp = screen.getByTestId('tile-INS-C-TP');
    expect(within(hnbTp).getByText('Add-on covers apply to Comprehensive only')).toBeInTheDocument();
    expect(within(hnbTp).queryByRole('button', { name: 'Key exclusions' })).not.toBeInTheDocument();
    expect(within(screen.getByTestId('tile-INS-A-TP')).getByRole('button', { name: 'Key exclusions' })).toBeInTheDocument();
    await user.click(within(screen.getByRole('group', { name: 'Plan' })).getByRole('button', { name: 'Comprehensive' }));
    await user.click(within(screen.getByTestId('tile-INS-A-COMP')).getByRole('button', { name: /select this plan|selected/i }));
    const summary = screen.getByRole('complementary', { name: 'Premium summary' });
    expect(within(summary).getByText('LKR 240,565.00')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /continue with fairfirst insurance/i }));

    // Preview: sections in the new order, each with an Edit jump link.
    await screen.findByRole('heading', { name: 'Preview' });
    expect(screen.getAllByRole('button', { name: /^edit /i }).map((b) => b.getAttribute('aria-label'))).toEqual(['Edit Product', 'Edit Policyholder', 'Edit Pre-qualification', 'Edit Vehicle and add-ons', 'Edit Plan']);
    expect(screen.getAllByText('Fairfirst Insurance · Comprehensive').length).toBeGreaterThan(0);
    expect(screen.getByText('Riot / SRCC, Terrorism, Personal Accident')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit Policyholder' }));
    await screen.findByRole('heading', { name: 'Policyholder details' });
    expect(screen.getByLabelText(/full name/i)).toHaveValue('Kasun Perera');
    await user.click(screen.getByRole('button', { name: 'Step 6: Preview' }));
    await screen.findByRole('heading', { name: 'Preview' });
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
    expect(screen.getByText(/Fairfirst Insurance approves binding and the gateway issues a cover note/)).toBeInTheDocument();
  }, 40_000);

  it('customer says No: the request goes to the underwriter without consent', async () => {
    signInAs('FU-01');
    const { user, ibg } = renderApp('/quote', { seed: false });
    await screen.findByRole('heading', { name: 'Choose a product' });
    await user.click(screen.getByRole('button', { name: /^continue/i }));
    await screen.findByRole('heading', { name: 'Policyholder details' });
    await fillHolder(user, { name: 'Tharindu Silva', nic: '921543876V', mobile: '0761182209', address: '15 Station Road, Dehiwala', chassis: 'RU3-1204417', engine: 'LEB-7781203' });
    await user.click(screen.getByRole('button', { name: /^continue/i }));
    await screen.findByRole('heading', { name: 'Pre-qualification' });
    await user.click(screen.getByRole('button', { name: /^continue/i }));
    await screen.findByRole('heading', { name: 'Pre-quote details' });
    await type(user, /^make$/i, 'Honda');
    await type(user, /^model$/i, 'Vezel');
    await type(user, /year of manufacture/i, '2021');
    await type(user, /vehicle value/i, '11500000');
    await type(user, /main driver age/i, '40');
    await user.click(within(screen.getByRole('group', { name: 'Usage' })).getByRole('button', { name: 'Hiring' }));
    await user.click(screen.getByRole('button', { name: /get quotes/i }));
    await user.click(await screen.findByRole('button', { name: /continue with hnb general insurance/i }, SLOW));
    await screen.findByRole('heading', { name: 'Preview' });
    await user.click(screen.getByRole('button', { name: /^continue/i }));
    await user.click(await screen.findByRole('button', { name: 'No' }));
    expect(screen.getByText("This goes to HNB General Insurance's underwriter")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /send to underwriter/i }));
    expect(screen.getByText('Say what the customer disagrees with.')).toBeInTheDocument();
    await type(user, /what does the customer disagree with/i, 'Wants a lower excess');
    await user.click(screen.getByRole('button', { name: /send to underwriter/i }));
    await screen.findByRole('heading', { name: 'Request submitted' }, SLOW);
    expect(screen.getByText('Referred')).toBeInTheDocument();
    const [r] = await ibg.listRequests('mock-login-finance-FU-01-1');
    expect(r).toMatchObject({ status: 'Referred', agreement: 'No', vehicle: { usage: 'Hiring' }, createdBy: { epfNo: 'BOC-10482' }, referral: { source: 'customer', disagreement: 'Wants a lower excess' } });
  }, 30_000);

  it('rules referral (WF-01 order): Referred at submit, the underwriter decides, then consent goes to binding', async () => {
    const { ibg } = renderApp('/', { seed: false });
    const partner = 'mock-login-finance-FU-01-1';
    const insurer = 'mock-login-insurer-IU-01-1';
    const res = await ibg.submit(partner, {
      quote: { policyType: 'Individual', category: 'Motor car', make: 'Toyota', model: 'Corolla', year: 2007, value: 2_500_000, driverAge: 40, usage: 'Private', claimsLast3Years: 0, addOns: [], prequal: [true, true, true, true, true] },
      choice: { insurerCode: 'INS-A', plan: 'COMP' },
      customer: { name: 'Old Car Owner', nic: '198012345678', mobile: '0771234567', address: 'Colombo', email: '' },
      vehicle: { registrationNo: 'CAA-1234', chassisNo: 'NZE121-1234567', engineNo: '1ZZ-1234567' },
      finance: { reference: 'LF/TEST/1' },
      agreement: 'Yes',
    });
    expect(res.status).toBe('Referred');
    await expect(ibg.sendConsent(partner, res.requestNo)).rejects.toThrow(/not waiting for customer consent/);
    expect((await ibg.insurerQueue(insurer, 'referrals')).map((r) => r.requestNo)).toContain(res.requestNo);
    expect((await ibg.referralDecision(insurer, res.requestNo, { decision: 'Approved', reason: 'Valuation seen' })).status).toBe('Awaiting consent');
    await ibg.sendConsent(partner, res.requestNo);
    expect(await ibg.verifyConsent(partner, res.requestNo, MOCK_GATEWAY.consentCode)).toMatchObject({ result: 'verified', status: 'Binding' });
  });
});

describe('Partner workspace', () => {
  it("lists only this branch's requests and opens the request detail", async () => {
    signInAs('FU-01');
    const { user } = renderApp('/p/requests');
    await screen.findByRole('heading', { name: 'My requests' });
    const table = await screen.findByRole('table', {}, SLOW);
    expect(within(table).getByText('Kasun Perera')).toBeInTheDocument();
    // Sanduni Peiris belongs to the Kandy City branch.
    expect(within(table).queryByText('Sanduni Peiris')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Referred' }));
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    await user.click(within(table).getByRole('link', { name: new RegExp(NO.referred) }));
    await screen.findByRole('heading', { name: new RegExp(`^request IBG-\\d{4}-${NO.referred}$`, 'i') }, SLOW);
    const quote = screen.getByRole('region', { name: 'Chosen quote' });
    expect(quote).toHaveTextContent('Fairfirst Insurance');
    expect(quote).toHaveTextContent('Nadeesha Fernando · EPF BOC-10482');
    // EPF under the name in the header.
    expect(screen.getByText('EPF BOC-10482')).toBeInTheDocument();
  });

  it('shows the cover note link and the read-only document checklist', async () => {
    signInAs('FU-01');
    renderApp(`/p/requests/IBG-${year}-${NO.docsPending}`);
    expect(await screen.findByRole('link', { name: `Download cover note CN-IBG-${year}-${NO.docsPending}` }, SLOW)).toBeInTheDocument();
    const checklist = screen.getByRole('region', { name: 'Documents for the cover note' });
    expect(within(checklist).getByText('Vehicle photos')).toBeInTheDocument();
    expect(within(checklist).getAllByText('Pending')).toHaveLength(2);
    expect(within(checklist).getAllByText('Received')).toHaveLength(1);
    expect(within(checklist).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Status' })).toHaveTextContent('Cover note issued');
    expect(screen.getByRole('region', { name: 'Status' })).toHaveTextContent('Vehicle photos received');
  });

  it('sends a workspace without the right role to /login with next', async () => {
    signInAs('FU-01');
    renderApp('/i/home');
    await screen.findByRole('heading', { name: /^sign in$/i });
    expect(currentLocation()).toBe(`/login?next=${encodeURIComponent('/i/home')}`);
  });
});

describe('Partner management (All branches)', () => {
  it('lands on the dashboard, sees Dashboard and Policies only, and is sent back from quoting screens', async () => {
    signInAs('FU-03');
    renderApp('/quote');
    await screen.findByRole('heading', { name: 'Dashboard' }, SLOW);
    expect(currentLocation()).toBe('/p/dashboard');
    const menu = screen.getByRole('navigation', { name: 'Main menu' });
    expect(within(menu).getAllByRole('link').map((a) => a.textContent).filter((t) => t !== 'Settings' && t !== 'Support')).toEqual(['Dashboard', 'Policies']);
    expect(screen.getByText('EPF BOC-04415')).toBeInTheDocument();
    for (const label of ['Policies completed', 'Policies pending', 'Commission earned', 'Premium earned', 'Average turnaround']) {
      expect(await screen.findByRole('region', { name: label }, SLOW)).toBeInTheDocument();
    }
    const branches = screen.getByRole('region', { name: 'Branches' });
    expect(within(branches).getByText('Colombo 02')).toBeInTheDocument();
    expect(within(branches).getByText('Kandy City')).toBeInTheDocument();
  });

  it('is redirected from My requests and Home too, and cannot price through the API', async () => {
    signInAs('FU-03');
    const { ibg } = renderApp('/p/requests');
    await screen.findByRole('heading', { name: 'Dashboard' }, SLOW);
    expect(currentLocation()).toBe('/p/dashboard');
    await expect(ibg.price('mock-login-finance-FU-03-1', { policyType: 'Individual', category: 'Motor car', make: 'Toyota', model: 'Aqua', year: 2019, value: 8_000_000, driverAge: 34, usage: 'Private', claimsLast3Years: 0, addOns: [], prequal: [true, true, true, true, true] })).rejects.toThrow(/Management users cannot create quotes/);
  });
});

describe('Insurer workspace', () => {
  it('approves binding: a cover note is issued and the request waits for documents', async () => {
    signInAs('IU-01');
    const { user, ibg } = renderApp('/i/bindings');
    await screen.findByRole('heading', { name: 'Binding queue' });
    const table = await screen.findByRole('table', {}, SLOW);
    await user.click(within(table).getByRole('link', { name: new RegExp(NO.binding) }));
    await screen.findByRole('heading', { name: new RegExp(`approve binding · IBG-\\d{4}-${NO.binding}`, 'i') }, SLOW);
    expect(screen.getByRole('region', { name: 'Binding checks' })).toHaveTextContent('Customer consent verified by OTP');
    await user.click(screen.getByRole('button', { name: 'Approve binding' }));
    await screen.findByText('Cover bound', {}, SLOW);
    expect(screen.getByText(new RegExp(`Cover note CN-IBG-\\d{4}-${NO.binding} issued`))).toBeInTheDocument();
    const r = await ibg.getRequest('mock-login-insurer-IU-01-1', `IBG-${year}-${NO.binding}`);
    expect(r).toMatchObject({ status: 'Documents pending', documentsStatus: { photos: 'Pending', valuation: 'Pending', proposal: 'Pending' } });
    // Not uploadable until ASIB has all three documents.
    await expect(ibg.uploadPolicy('mock-login-insurer-IU-01-1', r.requestNo, { policyNo: 'X', startDate: '2026-12-10', endDate: '2027-12-09', policyPdf: new File(['%PDF'], 'p.pdf') })).rejects.toThrow(/still collecting/);
  }, 20_000);

  it('a Documents pending request shows the checklist read-only on the upload screen', async () => {
    signInAs('IU-01');
    renderApp(`/i/uploads/IBG-${year}-${NO.docsPending}`);
    expect(await screen.findByText('Waiting for documents', {}, SLOW)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Documents for the cover note' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit policy' })).not.toBeInTheDocument();
  });

  it('uploads the policy for an Awaiting policy request: status Policy issued', async () => {
    signInAs('IU-01');
    const { user } = renderApp('/i/uploads');
    const table = await screen.findByRole('table', {}, SLOW);
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    await user.click(within(table).getByRole('link', { name: new RegExp(NO.awaitingPolicy) }));
    await screen.findByRole('heading', { name: new RegExp(`upload policy · IBG-\\d{4}-${NO.awaitingPolicy}`, 'i') }, SLOW);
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
    expect(all.every((r) => r.quote.insurerCode === 'INS-B')).toBe(true);
    await expect(ibg.getRequest('mock-login-insurer-IU-02-1', `IBG-${year}-${NO.binding}`)).rejects.toThrow('Request not found.');
  });

  it('decides a referral with a loading', async () => {
    signInAs('IU-01');
    const { user } = renderApp('/i/referrals');
    const table = await screen.findByRole('table', {}, SLOW);
    await user.click(within(table).getByRole('link', { name: new RegExp(NO.referred) }));
    await screen.findByRole('heading', { name: new RegExp(`referral IBG-\\d{4}-${NO.referred}`, 'i') }, SLOW);
    expect(screen.getByText('Why this was referred')).toBeInTheDocument();
    await type(user, /^reason$/i, 'Young driver. Approved with 15% loading.');
    await user.click(screen.getByRole('button', { name: 'Submit decision' }));
    expect(await screen.findByText('Decision sent', {}, SLOW)).toBeInTheDocument();
  });
});

describe('Policy updates (insurer portal)', () => {
  const ACTIVE = 'A/MV/26/004498';
  const ENDORSED = 'B/MTR/26/002210';

  it('the insurer endorses a policy: change type, premium, note and PDF; the detail shows the status and the change', async () => {
    signInAs('IU-01');
    const { user } = renderApp(`/i/policies/${encodeURIComponent(ACTIVE)}`);
    await screen.findByRole('heading', { name: `Policy ${ACTIVE}` }, SLOW);
    const policy = screen.getByRole('region', { name: 'Policy' });
    expect(within(policy).getByText('Active')).toBeInTheDocument();
    expect(policy).toHaveTextContent('Policy issued');
    expect(screen.getByRole('region', { name: 'Changes' })).toHaveTextContent('No changes since the policy was issued.');

    await user.click(screen.getByRole('button', { name: 'Update policy' }));
    const form = screen.getByRole('region', { name: 'Update policy' });
    const change = within(form).getByRole('group', { name: 'Change' });
    expect(within(change).getAllByRole('button').map((b) => b.textContent)).toEqual(['Renewal', 'Endorsement', 'Cancellation']);
    await user.click(within(change).getByRole('button', { name: 'Endorsement' }));
    await user.click(within(form).getByRole('button', { name: 'Save endorsement' }));
    expect(within(form).getByText('Describe the change.')).toBeInTheDocument();
    await type(user, /annual premium \(if it changes\)/i, '260000');
    await type(user, /^note$/i, 'Second named driver added');
    await user.upload(within(form).getByLabelText('Document (optional)'), new File(['%PDF'], 'endorsement.pdf', { type: 'application/pdf' }));
    await user.click(within(form).getByRole('button', { name: 'Save endorsement' }));
    expect(await screen.findByText('Policy endorsed', {}, SLOW)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Done' }));

    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Policy' })).getByText('Endorsed')).toBeInTheDocument(), SLOW);
    expect(screen.getByRole('region', { name: 'Policy' })).toHaveTextContent('Dilani Wickramasinghe · Insurer portal');
    const changes = screen.getByRole('list', { name: 'Policy changes' });
    expect(changes).toHaveTextContent('Endorsement · Active to Endorsed');
    expect(changes).toHaveTextContent('Second named driver added');
    expect(within(changes).getByRole('link', { name: 'Document' })).toBeInTheDocument();
  }, 20_000);

  it('a renewal suggests the next year; the partner sees the change but has no Update policy button', async () => {
    signInAs('IU-01');
    const { user, ibg } = renderApp(`/i/policies/${encodeURIComponent(ACTIVE)}`);
    await screen.findByRole('heading', { name: `Policy ${ACTIVE}` }, SLOW);
    await user.click(screen.getByRole('button', { name: 'Update policy' }));
    const form = screen.getByRole('region', { name: 'Update policy' });
    await user.click(within(form).getByRole('button', { name: 'Renewal' }));
    expect((screen.getByLabelText('New start date') as HTMLInputElement).value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await type(user, /^note$/i, 'Renewed for another year');
    await user.click(within(form).getByRole('button', { name: 'Save renewal' }));
    expect(await screen.findByText('Policy renewed', {}, SLOW)).toBeInTheDocument();
    // The partner's view of the same policy.
    const seen = await ibg.getPolicy('mock-login-finance-FU-01-1', ACTIVE);
    expect(seen).toMatchObject({ policyStatus: 'Renewed', updateSource: 'Portal', history: [expect.objectContaining({ change: 'Renewal', note: 'Renewed for another year' })] });
  }, 20_000);

  it('partner policy detail: status and last update, no Update policy button', async () => {
    signInAs('FU-01');
    renderApp(`/p/policies/${encodeURIComponent(ACTIVE)}`);
    await screen.findByRole('heading', { name: `Policy ${ACTIVE}` }, SLOW);
    expect(screen.getByRole('region', { name: 'Policy' })).toHaveTextContent('Policy statusActive');
    expect(screen.getByRole('region', { name: 'Changes' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update policy' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download policy PDF' })).toBeInTheDocument();
  }, 20_000);

  it('policy lists show the policy status and filter by it', async () => {
    signInAs('IU-02');
    const { user } = renderApp('/i/policies');
    const table = await screen.findByRole('table', {}, SLOW);
    expect(within(table).getByRole('columnheader', { name: 'Policy status' })).toBeInTheDocument();
    expect(within(table).getByText('Endorsed')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Policy status'), 'Active');
    expect(within(table).queryByText(ENDORSED)).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Policy status'), 'Endorsed');
    expect(within(table).getByText(ENDORSED)).toBeInTheDocument();
  });

  it("only the policy's insurer can update it (mock API)", async () => {
    const { ibg } = renderApp('/login');
    const input = { change: 'Endorsement' as const, note: 'x' };
    await expect(ibg.updatePolicy('mock-login-finance-FU-01-1', ACTIVE, input)).rejects.toThrow('Only the insurer can update its policies.');
    await expect(ibg.updatePolicy('mock-login-insurer-IU-02-1', ACTIVE, input)).rejects.toThrow('Policy not found.');
    await expect(ibg.updatePolicy('mock-login-insurer-IU-01-1', ACTIVE, { change: 'Renewal', note: 'x' })).rejects.toThrow('Check the highlighted fields.');
  });
});

describe('ASIB workspace', () => {
  it('marks documents received and undoes one; the third moves the request to Awaiting policy', async () => {
    signInAs('AU-01');
    const { user, ibg } = renderApp(`/a/requests/IBG-${year}-${NO.docsPending}`);
    const card = await screen.findByRole('region', { name: 'Documents' }, SLOW);
    expect(within(card).getByText('Collected from the customer by WhatsApp or email.')).toBeInTheDocument();
    expect(within(card).getByText(/Last updated by Shehani Wickramasinghe/)).toBeInTheDocument();
    // Vehicle photos are already received: Undo puts them back to Pending.
    await user.click(within(card).getByRole('button', { name: 'Undo: Vehicle photos' }));
    await waitFor(() => expect(within(card).getAllByText('Pending')).toHaveLength(3), SLOW);
    for (const label of ['Vehicle photos', 'Valuation report']) {
      await user.click(within(card).getByRole('button', { name: `Mark received: ${label}` }));
      await within(card).findByRole('button', { name: `Undo: ${label}` }, SLOW);
    }
    let r = await ibg.getRequest('mock-login-asib-AU-01-1', `IBG-${year}-${NO.docsPending}`);
    expect(r.status).toBe('Documents pending');
    await user.click(within(card).getByRole('button', { name: 'Mark received: Signed proposal' }));
    expect(await screen.findByText('All documents received', {}, SLOW)).toBeInTheDocument();
    r = await ibg.getRequest('mock-login-asib-AU-01-1', `IBG-${year}-${NO.docsPending}`);
    expect(r).toMatchObject({ status: 'Awaiting policy', documentsStatus: { photos: 'Received', valuation: 'Received', proposal: 'Received', updatedBy: 'Shehani Wickramasinghe' } });
    expect(r.timeline.map((e) => e.label)).toEqual(expect.arrayContaining(['Cover note issued', 'Signed proposal received', 'Documents complete']));
  }, 20_000);

  it('filters the work queue to Documents pending; the overview shows branches and turnaround', async () => {
    signInAs('AU-01');
    const { user } = renderApp('/a/queue');
    const table = await screen.findByRole('table', {}, SLOW);
    await user.click(screen.getByRole('button', { name: 'Documents pending' }));
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(within(row).getByText('Documents pending')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Overview' }));
    expect(await screen.findByRole('region', { name: 'Branches' }, SLOW)).toHaveTextContent('3');
    expect(screen.getByRole('region', { name: 'Branches' })).toHaveTextContent('Across 1 partner');
    expect(screen.getByRole('region', { name: 'Average turnaround' })).toHaveTextContent(/\d+ min/);
  });

  it('pricing versions: the uploader cannot approve; a second person can', async () => {
    signInAs('AU-01');
    const first = renderApp('/a/pricing', { seed: false });
    await first.user.click(await screen.findByRole('button', { name: /upload workbook/i }, SLOW));
    await type(first.user, /^version$/i, 'INS-A-v2');
    await first.user.upload(screen.getByLabelText('Rating workbook'), new File(['x'], 'Insurer_A_v2.xlsx'));
    await first.user.click(screen.getByRole('button', { name: /upload and test/i }));
    expect(await screen.findByText(/12 of 12 test cases passed/, {}, SLOW)).toBeInTheDocument();
    expect(screen.getByText('No · you uploaded it')).toBeInTheDocument();
    // The approver sees 12 of 12, the largest change and current / new / change per case.
    expect(screen.getByRole('region', { name: /test run/ })).toHaveTextContent('12 of 12 passed');
    expect(screen.getByText(/^\+\d+\.\d% on /)).toBeInTheDocument();
    const cases = screen.getByRole('table', { name: 'Test cases' });
    const standard = within(cases).getByText('Private Car COMP 2019, LKR 8.0M').closest('tr')!;
    expect(standard).toHaveTextContent('240,565');
    expect(standard).toHaveTextContent('263,771');
    expect(standard).toHaveTextContent('+9.6%');
    first.unmount();

    signInAs('AU-02');
    const { user } = renderApp('/a/pricing', { ibg: first.ibg });
    await user.click(await screen.findByRole('button', { name: 'Approve version' }, SLOW));
    expect(await screen.findByText('Fairfirst Insurance INS-A-v2 is live.', {}, SLOW)).toBeInTheDocument();
    // Live now: the standard Fairfirst comprehensive quote uses the new rates.
    const priced = await first.ibg.price('mock-login-finance-FU-01-1', { policyType: 'Individual', category: 'Motor car', make: 'Toyota', model: 'Aqua', year: 2019, value: 8_000_000, driverAge: 34, usage: 'Private', claimsLast3Years: 0, addOns: ['SRCC', 'TERR', 'PA'], prequal: [true, true, true, true, true] });
    expect(priced.quotes.find((q) => q.insurerCode === 'INS-A' && q.plan === 'COMP')!.final).toBe(263_771);
  });

  it('renders a designed static screen (claims)', async () => {
    signInAs('AU-01');
    renderApp('/a/claims');
    expect(await screen.findByRole('heading', { name: 'Claims' })).toBeInTheDocument();
    expect(screen.getByText('CLM-2026-0312')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Claims' })).toHaveAttribute('aria-current', 'page');
  });
});
