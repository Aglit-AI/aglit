const marker = '::desktop-oauth::';
const providers = new Set(['google', 'facebook']);
const portNumber = (value: unknown): value is string => typeof value === 'string' && /^[1-9][0-9]{3,4}$/.test(value) && Number(value) >= 1024 && Number(value) <= 65535;

export function createDesktopOAuthState(provider: 'google' | 'facebook', port: string, nonce: string) {
  if (!providers.has(provider) || !portNumber(port) || !/^[A-Za-z0-9_-]{43}$/.test(nonce)) {
    throw Error('Invalid desktop OAuth attempt');
  }
  return nonce + marker + provider + '::' + port;
}

/** Routing only: this never establishes a browser/native session. The native
 * callback must verify the original provider-bound, expiring random state. */
export function desktopOAuthCallbackTarget(href: string): string | null {
  const url = new URL(href);
  if (url.pathname !== '/oauth/callback') return null;
  const state = url.searchParams.get('state') || '';
  if (!state.includes(marker)) return null;
  const match = /^([A-Za-z0-9_-]{43})::desktop-oauth::(google|facebook)::([0-9]+)$/.exec(state);
  if (!match || !portNumber(match[3])) throw Error('Invalid desktop OAuth callback');
  if (url.searchParams.getAll('state').length !== 1 || url.searchParams.getAll('code').length > 1 || url.searchParams.getAll('error').length > 1) {
    throw Error('Invalid desktop OAuth callback');
  }
  const code = url.searchParams.get('code'), error = url.searchParams.get('error');
  if (Boolean(code) === Boolean(error)) throw Error('Invalid desktop OAuth callback');
  const target = new URL('http://localhost:' + match[3] + '/oauth/' + match[2] + '/callback');
  for (const name of ['state', 'code', 'error', 'error_description', 'iss']) {
    const value = url.searchParams.get(name);
    if (value) target.searchParams.set(name, value);
  }
  if (target.href.length > 16384) throw Error('Invalid desktop OAuth callback');
  return target.href;
}
