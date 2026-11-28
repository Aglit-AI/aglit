import {createPublicApiClient, type PublicApiRoutes} from '@aglit-ai/public-api-client';

export type AccountLoginDiscovery = PublicApiRoutes['/auth/providers']['output'];
export type AccountLoginProvider = AccountLoginDiscovery['providers'][number];

export class TemporaryLoginDiscoveryError extends Error {}

function temporaryReadFailure(error: unknown) {
  const status = (error as {status?: number})?.status;
  return status === undefined || [408, 502, 503, 504].includes(status);
}

/** Public bootstrap only: never send a prior account's credentials to discovery. */
export async function discoverAccountLoginProviders(origin: string, signal?: AbortSignal): Promise<AccountLoginDiscovery> {
  const url = new URL(origin);
  if (url.origin !== origin || url.username || url.password ||
      url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw Error('An HTTPS account server origin is required.');
  }
  const client = createPublicApiClient({baseUrl: origin, credentials: 'omit',
    fetch: (input, init) => fetch(input, {...init, credentials: 'omit', redirect: 'error'})});
  async function readCatalog(timeoutMs: number): Promise<string> {
    const attempt = new AbortController();
    const abort = () => attempt.abort();
    if (signal?.aborted) abort();
    signal?.addEventListener('abort', abort, {once: true});
    const timer = setTimeout(abort, timeoutMs);
    try {
      const response = await client.request('/auth/providers', {}, {
        signal: attempt.signal, headers: {Accept: 'application/json'},
      });
      if (!response.ok) {
        throw Object.assign(Error('Sign-in options could not be loaded. Try again.'), {status: response.status});
      }
      return await response.text();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      abort();
    }
  }

  let text: string;
  try {
    text = await readCatalog(10000);
  } catch (error) {
    if (signal?.aborted || !temporaryReadFailure(error)) throw error;
    // Only public discovery is replayable. Keep cancellation tied to the
    // selected server and give a cold connection time to finish.
    await new Promise(resolve => setTimeout(resolve, 500));
    try {
      text = await readCatalog(20000);
    } catch (retryError) {
      if (signal?.aborted || !temporaryReadFailure(retryError)) throw retryError;
      throw new TemporaryLoginDiscoveryError('Account server temporarily unavailable.');
    }
  }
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
