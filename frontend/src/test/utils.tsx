import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { App } from '../App';
import { ApiProvider } from '../api/client';
import { MOCK, MockApi } from '../api/mockApi';
import { IbgApiProvider } from '../gateway/api';
import { MockIbgApi } from '../gateway/mock';
import { screen } from '@testing-library/react';

/** Render a page at a route with an instant mock API. */
export function renderAt(path: string, routePath: string, page: ReactElement) {
  const api = new MockApi(0);
  const user = userEvent.setup();
  const utils = render(
    <ApiProvider api={api}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={routePath} element={page} />
        </Routes>
      </MemoryRouter>
    </ApiProvider>,
  );
  return { api, user, ...utils };
}

/** Go through the email + OTP gate. */
export async function signIn(user: ReturnType<typeof userEvent.setup>, email: string, code = MOCK.signInCode) {
  await user.type(screen.getByLabelText(/registered email/i), email);
  await user.click(screen.getByRole('button', { name: /send code/i }));
  await screen.findByRole('heading', { name: /enter your code/i });
  await enterCode(user, code);
  await user.click(screen.getByRole('button', { name: /^verify/i }));
}

export async function enterCode(user: ReturnType<typeof userEvent.setup>, code: string) {
  const first = screen.getByLabelText('Digit 1');
  await user.click(first);
  await user.paste(code);
}

/** Render the whole app (all routes) at a path, with instant mock APIs (seeded gateway data unless seed is false). */
export function renderApp(path: string, opts: { seed?: boolean; ibg?: MockIbgApi } = {}) {
  const api = new MockApi(0);
  const ibg = opts.ibg ?? new MockIbgApi(0, opts.seed ?? true);
  const user = userEvent.setup();
  const utils = render(
    <ApiProvider api={api}>
      <IbgApiProvider api={ibg}>
        <MemoryRouter initialEntries={[path]}>
          <App />
          <LocationProbe />
        </MemoryRouter>
      </IbgApiProvider>
    </ApiProvider>,
  );
  return { api, ibg, user, ...utils };
}

/** Exposes the current route (path + query) for assertions. */
function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location" hidden>{`${location.pathname}${location.search}`}</output>;
}

export const currentLocation = () => screen.getByTestId('location').textContent ?? '';

/** Go through the /login page: User ID (or mobile) -> code -> verify. */
export async function signInViaLogin(
  user: ReturnType<typeof userEvent.setup>,
  value: string,
  opts: { mode?: 'emp' | 'phone'; code?: string } = {},
) {
  await screen.findByRole('heading', { name: /^sign in$/i });
  if (opts.mode === 'phone') {
    await user.click(screen.getByRole('tab', { name: /phone number/i }));
    await user.type(screen.getByLabelText(/mobile number/i), value);
  } else {
    await user.type(screen.getByLabelText(/^user id$/i), value);
  }
  await user.click(screen.getByRole('button', { name: /send code/i }));
  await screen.findByRole('heading', { name: /enter your code/i });
  await user.click(screen.getByLabelText('Digit 1'));
  await user.paste(opts.code ?? MOCK.signInCode);
  await user.click(screen.getByRole('button', { name: /verify and sign in/i }));
}
