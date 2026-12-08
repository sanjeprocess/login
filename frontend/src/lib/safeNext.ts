/**
 * The ?next= target after sign-in: only a relative path starting with "/" (never "//", "/\" or a
 * full URL). Anything else is ignored, so a link can never send the user to another site.
 */
export function safeNext(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return undefined;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return undefined;
  return value;
}

/** Where a signed-in user goes when there is no next: their workspace home. */
export function defaultLanding(role: 'finance' | 'insurer' | 'asib', access?: 'Branch' | 'All branches'): string {
  if (role === 'insurer') return '/i/home';
  if (role === 'asib') return '/a/overview';
  // Partner management ("All branches") has no quoting screens: the dashboard is home.
  return access === 'All branches' ? '/p/dashboard' : '/p/home';
}
