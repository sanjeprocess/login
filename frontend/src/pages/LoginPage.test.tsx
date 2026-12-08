import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MOCK } from '../api/mockApi';
import { safeNext } from '../lib/safeNext';
import { SESSION_KEY } from '../lib/session';
import { currentLocation, renderApp, signIn, signInViaLogin } from '../test/utils';

const SLOW = { timeout: 3000 };
const stored = () => JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? 'null');

describe('/login (User ID or mobile)', () => {
  it('signs an insurer in by User ID with no next and opens the signed-in page', async () => {
    const { user } = renderApp('/login');
    await signInViaLogin(user, MOCK.insurerUserCode);
    expect(await screen.findByRole('heading', { name: /welcome, dilani wickramasinghe/i })).toBeInTheDocument();
    expect(await screen.findByText(/open the link in your email to respond to a request/i, {}, SLOW)).toBeInTheDocument();
    expect(currentLocation()).toBe('/signed-in');
    expect(screen.getByText(/signed in as/i)).toHaveTextContent('Signed in as Dilani Wickramasinghe · Sign out');
    expect(stored()).toMatchObject({ user: { role: 'insurer', userCode: 'IU-01', name: 'Dilani Wickramasinghe' } });
  });

  it('asks for the User ID when a mobile is in both the finance and insurer lists', async () => {
    const { user } = renderApp('/login');
    await screen.findByRole('heading', { name: /^sign in$/i });
    await user.click(screen.getByRole('tab', { name: /phone number/i }));
    await user.type(screen.getByLabelText(/mobile number/i), MOCK.sharedMobile);
    await user.click(screen.getByRole('button', { name: /send code/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This number is registered more than once. Sign in with your User ID instead.');
    expect(screen.queryByRole('heading', { name: /enter your code/i })).not.toBeInTheDocument();
  });

  it('lets a /login session skip OtpGate on a request it is linked to', async () => {
    const next = `/insurer/respond?req=${MOCK.requestNo}`;
    const { user } = renderApp(`/login?next=${encodeURIComponent(next)}`);
    await signInViaLogin(user, MOCK.insurerUserCode);
    expect(await screen.findByText(/recommended packages/i, {}, SLOW)).toBeInTheDocument();
    expect(currentLocation()).toBe(next);
    expect(screen.queryByLabelText(/registered email/i)).not.toBeInTheDocument();
  });

  it('refuses a /login session on a request it is not linked to (no OtpGate either)', async () => {
    const next = `/insurer/respond?req=${MOCK.notAuthorisedRequest}`;
    const { user } = renderApp(`/login?next=${encodeURIComponent(next)}`);
    await signInViaLogin(user, MOCK.insurerUserCode);
    expect(await screen.findByText(/this request is not assigned to you/i, {}, SLOW)).toBeInTheDocument();
    expect(screen.queryByLabelText(/registered email/i)).not.toBeInTheDocument();
  });

  it('ignores an unsafe next (//evil.com, https://...) and uses the default landing', async () => {
    expect(safeNext('//evil.com')).toBeUndefined();
    expect(safeNext('https://evil.com/start')).toBeUndefined();
    expect(safeNext('/\\evil.com')).toBeUndefined();
    expect(safeNext('/finance/compare?req=1')).toBe('/finance/compare?req=1');

    for (const bad of ['//evil.com', 'https://evil.com/start']) {
      const { user, unmount } = renderApp(`/login?next=${encodeURIComponent(bad)}`);
      await signInViaLogin(user, MOCK.financeUserCode);
      expect(await screen.findByRole('heading', { name: /start a cover request/i }, SLOW)).toBeInTheDocument();
      expect(currentLocation()).toBe('/start');
      unmount();
      sessionStorage.clear();
    }
  });

  it('sends a next to the backend only when it is safe', async () => {
    const { api, user } = renderApp(`/login?next=${encodeURIComponent('//evil.com/insurer')}`);
    const spy = vi.spyOn(api, 'loginRequestOtp');
    await signInViaLogin(user, MOCK.financeUserCode);
    expect(spy).toHaveBeenCalledWith({ mode: 'emp', value: MOCK.financeUserCode });
  });

  it('formats the mobile, allows 3 attempts, then "Change details" and resend', async () => {
    const { user } = renderApp('/login');
    await screen.findByRole('heading', { name: /^sign in$/i });
    await user.click(screen.getByRole('tab', { name: /phone number/i }));
    await user.type(screen.getByLabelText(/mobile number/i), `0${MOCK.financeMobile}`);
    expect(screen.getByLabelText(/mobile number/i)).toHaveValue('077 123 4567');
    await user.click(screen.getByRole('button', { name: /send code/i }));
    await screen.findByRole('heading', { name: /enter your code/i });
    expect(screen.getByText(/\+94 •• ••• 4567/)).toBeInTheDocument();

    for (const left of [2, 1]) {
      await user.click(screen.getByLabelText('Digit 1'));
      await user.paste('000000');
      await user.click(screen.getByRole('button', { name: /verify and sign in/i }));
      expect(await screen.findByRole('alert')).toHaveTextContent(`That code is not correct. ${left} attempt${left === 1 ? '' : 's'} left.`);
    }
    await user.click(screen.getByLabelText('Digit 1'));
    await user.paste('000000');
    await user.click(screen.getByRole('button', { name: /verify and sign in/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/too many incorrect attempts/i);
    expect(screen.getByLabelText('Digit 1')).toBeDisabled();

    await user.click(screen.getByRole('button', { name: /resend code/i }));
    expect(await screen.findByRole('button', { name: /code sent ✓/i })).toBeInTheDocument();
    expect(screen.getByLabelText('Digit 1')).toBeEnabled();

    await user.click(screen.getByRole('button', { name: /change details/i }));
    expect(screen.getByRole('heading', { name: /^sign in$/i })).toBeInTheDocument();
  });

  it('signs out on the backend and in the browser', async () => {
    const { api, user } = renderApp('/login');
    const logout = vi.spyOn(api, 'logout');
    await signInViaLogin(user, MOCK.financeUserCode);
    await screen.findByRole('heading', { name: /start a cover request/i }, SLOW);
    const token = stored().token;
    await user.click(screen.getByRole('button', { name: /sign out/i }));
    expect(logout).toHaveBeenCalledWith(token);
    // No finance session any more: Screen 1 sends the user back to /login.
    await screen.findByRole('heading', { name: /^sign in$/i });
    expect(currentLocation()).toBe(`/login?next=${encodeURIComponent('/start')}`);
    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
  });

  it('shares one session with the email sign-in (OtpGate) on an email-link screen', async () => {
    const { user } = renderApp(`/finance/compare?req=${MOCK.requestNo}`);
    await signIn(user, MOCK.financeEmail);
    await screen.findByRole('heading', { name: /compare packages/i });
    await waitFor(() => expect(stored()).toMatchObject({ user: { role: 'finance', userCode: MOCK.financeUserCode } }));
  });
});

describe('Front door redirects', () => {
  it('sends "/" to /login when there is no finance session', async () => {
    renderApp('/');
    await screen.findByRole('heading', { name: /^sign in$/i });
    expect(currentLocation()).toBe(`/login?next=${encodeURIComponent('/')}`);
  });

  it('keeps OtpGate on email-link screens when the session has the other role', async () => {
    const first = renderApp('/login');
    await signInViaLogin(first.user, MOCK.insurerUserCode);
    await screen.findByText(/open the link in your email/i, {}, SLOW);
    first.unmount();
    // The insurer session stays in sessionStorage but does not open the finance screen:
    // its email sign-in shows instead.
    renderApp(`/finance/compare?req=${MOCK.requestNo}`);
    expect(stored()).toMatchObject({ user: { role: 'insurer' } });
    expect(await screen.findByLabelText(/registered email/i)).toBeInTheDocument();
  });
});
