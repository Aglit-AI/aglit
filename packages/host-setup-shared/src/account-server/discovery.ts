import {createPublicApiClient, type PublicApiRoutes} from '@aglit-ai/public-api-client';

export type AccountLoginDiscovery = PublicApiRoutes['/auth/providers']['output'];
export type AccountLoginProvider = AccountLoginDiscovery['providers'][number];

/** Public bootstrap only: never send a prior account's credentials to discovery. */
export async function discoverAccountLoginProviders(origin: string, signal?: AbortSignal): Promise<AccountLoginDiscovery> {
  const url = new URL(origin);
  if (url.origin !== origin || url.username || url.password ||
      url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw Error('An HTTPS account server origin is required.');
  }
  const client = createPublicApiClient({baseUrl: origin, credentials: 'omit',
    fetch: (input, init) => fetch(input, {...init, credentials: 'omit', redirect: 'error'})});
  const response = await client.request('/auth/providers', {}, {signal: signal ?? AbortSignal.timeout(10000)});
  if (!response.ok) throw Error('Sign-in options could not be loaded. Try again.');
  const text = await response.text();
  if (text.length > 65536) throw Error('Server discovery was too large.');
  const data = JSON.parse(text) as AccountLoginDiscovery;
  if (data.version !== 1 || !['hosted', 'self-hosted'].includes(data.deploymentMode) ||
      !Array.isArray(data.providers) || data.providers.length > 16) throw Error('Invalid sign-in options.');
  const ids = new Set<string>();
  for (const provider of data.providers) {
    if (!provider || typeof provider.id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(provider.id) || ids.has(provider.id) ||
        !['native', 'oidc'].includes(provider.protocol) || typeof provider.displayName !== 'string' ||
        !provider.displayName.trim() || provider.displayName.length > 80) throw Error('Invalid sign-in provider metadata.');
    ids.add(provider.id);
    if (provider.iconUrl !== undefined) {
      const icon = new URL(provider.iconUrl);
      if (icon.protocol !== 'https:' || icon.username || icon.password || icon.search || icon.hash) throw Error('Invalid provider icon.');
    }
  }
  return data;
}
