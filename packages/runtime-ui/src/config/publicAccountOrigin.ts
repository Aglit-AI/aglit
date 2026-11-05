import { isBrowserHostedAppHostname } from '@aglit-ai/types';

/** The native account's API can differ from the document serving its renderer. */
export function resolvePublicAccountOrigin(fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const native = window as Window & {
    __AGLIT_BROWSER_NATIVE_SCOPE__?: unknown;
    __AGLIT_MOBILE_CLIENT__?: boolean;
    __AGLIT_MOBILE_CRYPTO_REQUEST__?: unknown;
    __AGLIT_NATIVE_API_BASE_URL__?: string;
    __API_BASE_URL__?: string;
  };
  if (!(native.__AGLIT_MOBILE_CLIENT__ === true || native.__AGLIT_BROWSER_NATIVE_SCOPE__) ||
      typeof native.__AGLIT_MOBILE_CRYPTO_REQUEST__ !== 'function') return fallback;
  try {
    const url = new URL(native.__AGLIT_NATIVE_API_BASE_URL__ || native.__API_BASE_URL__ || '');
    return url.protocol === 'https:' && isBrowserHostedAppHostname(url.hostname) ? url.origin : fallback;
  } catch { return fallback; }
}
