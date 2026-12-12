import {browserAccountServerOrigin} from './browserAccountServer';
import { isBrowserHostedAppHostname } from '@aglit-ai/types';
export function isHostedConsoleAlias(siteOrigin: string, consoleOrigin: string): boolean {
  return (siteOrigin === 'https://dev.aglit.ai' && consoleOrigin === 'https://console.dev.aglit.ai') ||
    (siteOrigin === 'https://staging.aglit.ai' && consoleOrigin === 'https://console.staging.aglit.ai');
}

/** The native account's API can differ from the document serving its renderer. */
export function resolvePublicAccountOrigin(fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const browserNative=Boolean((window as any).electronAPI?.invoke||(window as any).__AGLIT_BROWSER_NATIVE_SCOPE__||(window as any).__AGLIT_MOBILE_CLIENT__);
  if (!browserNative) {
    const selected = browserAccountServerOrigin();
    if (selected) return selected;
    const page = window.location.origin;
    if (isHostedConsoleAlias(fallback, page)) return page;
  }
  const selectedNative=(window as any).__AGLIT_NATIVE_ACCOUNT_ORIGIN__;
  const hasNativeMobileBridge = (window as any).aglitNativeRuntime?.kind === 'mobile' ||
    ((window as any).__AGLIT_MOBILE_CLIENT__ === true &&
      typeof (window as any).__AGLIT_MOBILE_CRYPTO_REQUEST__ === 'function');
  if (hasNativeMobileBridge && typeof selectedNative === 'string') {
    try {
      const url = new URL(selectedNative);
      if (url.origin === selectedNative && (url.protocol === 'https:' ||
          import.meta.env.DEV && url.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return url.origin;
    } catch { /* Keep the configured fallback for malformed native metadata. */ }
  }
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
