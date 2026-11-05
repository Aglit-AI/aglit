import { completePasskeyLogin } from '@aglit-ai/public-api-client';
import * as Linking from 'expo-linking';
import { Platform } from 'react-native';

export type FetchRetryOptions = {
  attempts?: number;
  retryDelayMs?: number;
  retryOnStatuses?: number[];
  skipStatuses?: number[];
  onRetry?: (attempt: number, response?: Response | null, error?: unknown) => Promise<void> | void;
  onAccountDeleted?: () => Promise<void> | void;
};

export const DEFAULT_FETCH_RETRY_ATTEMPTS = 3;
export const DEFAULT_FETCH_RETRY_DELAY_MS = 600;
const DEFAULT_FETCH_RETRY_STATUSES = [401];

type FetchInit = Parameters<typeof fetch>[1];
type FetchInitFactory = (() => FetchInit) | FetchInit;

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export async function fetchWithRetry(
  input: Parameters<typeof fetch>[0],
  init?: FetchInitFactory,
  options: FetchRetryOptions = {}
): Promise<Response> {
  const attempts = Math.max(1, options.attempts ?? DEFAULT_FETCH_RETRY_ATTEMPTS);
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_FETCH_RETRY_DELAY_MS;
  const hasExplicitRetryStatuses =
    Array.isArray(options.retryOnStatuses) && options.retryOnStatuses.length > 0;
  const retryOnStatuses = new Set(
    hasExplicitRetryStatuses ? options.retryOnStatuses : DEFAULT_FETCH_RETRY_STATUSES
  );
  retryOnStatuses.add(401);
  const skipStatuses = new Set(options.skipStatuses ?? []);

  const initFactory: (() => FetchInit | undefined) | null =
    typeof init === 'function' ? (init as () => FetchInit | undefined) : init ? () => init : null;

  let lastError: unknown = null;
  let response: Response | null = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const rawInit = initFactory ? initFactory() : undefined;
      const rawHeaders = rawInit?.headers;
      const normalizedHeaders =
        rawHeaders && !(rawHeaders instanceof Headers) && !Array.isArray(rawHeaders)
          ? { ...(rawHeaders as Record<string, string>) }
          : rawHeaders;
      const requestInit = rawInit ? { ...rawInit, headers: normalizedHeaders } : undefined;
      const headerRecord =
        normalizedHeaders &&
        !(normalizedHeaders instanceof Headers) &&
        !Array.isArray(normalizedHeaders)
          ? (normalizedHeaders as Record<string, string>)
          : null;
      const hasExplicitAuthHeaders = Boolean(
        headerRecord?.Cookie ||
        headerRecord?.cookie ||
        headerRecord?.Authorization ||
        headerRecord?.authorization ||
        headerRecord?.['X-AGLIT-CSRF'] ||
        headerRecord?.['x-aglit-csrf']
      );
      if (requestInit && Platform.OS !== 'web' && hasExplicitAuthHeaders) {
        requestInit.credentials = 'omit';
      }

      response = await fetch(input, requestInit);
      // Native OAuth exchanges and email refresh use this shared transport.
      if (response.status === 428) response = await completePasskeyLogin(response,
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        async url => { await Linking.openURL(url); }, fetch, requestInit?.signal ?? undefined);

      if (response.status === 403 && typeof options.onAccountDeleted === 'function') {
        try {
          const cloned = response.clone();
          const body = await cloned.json().catch(() => null);
          if (body?.error === 'account_deleted' || body?.code === 'account_deleted') {
            console.warn('[fetchWithRetry] Account deleted, triggering logout...');
            await options.onAccountDeleted();
            return response;
          }
        } catch {
          // Not JSON or parse failure - not an account deletion
        }
      }

      const shouldRetryStatus =
        response.status >= 400 &&
        response.status <= 599 &&
        !skipStatuses.has(response.status) &&
        retryOnStatuses.has(response.status);

      if (!shouldRetryStatus || attempt === attempts - 1) {
        return response;
      }

      if (typeof options.onRetry === 'function') {
        await options.onRetry(attempt + 1, response, null);
      }

      console.warn(
        `[fetchWithRetry] Attempt ${attempt + 1} for ${typeof input === 'string' ? input : 'request'} failed with status ${response.status}, retrying...`
      );
    } catch (error) {
      // OAuth codes are single-use; never repeat the exchange after a passkey flow.
      if (response?.status === 428) throw error;
      lastError = error;
      const isLastAttempt = attempt === attempts - 1;
      if (isLastAttempt) {
        throw error;
      }
      if (typeof options.onRetry === 'function') {
        await options.onRetry(attempt + 1, response, error);
      }
      console.warn(
        `[fetchWithRetry] Attempt ${attempt + 1} for ${
          typeof input === 'string' ? input : 'request'
        } threw:`,
        error
      );
    }

    await delay(retryDelayMs);
  }

  if (response) {
    return response;
  }

  throw (lastError as Error) ?? new Error('fetchWithRetry failed without a response.');
}
