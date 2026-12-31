/** The trust anchor comes from native configuration, never a navigation or message. */
export function resolveTrustedMobileWebOrigin(
  configuredUrl: string,
  allowDevelopmentHttp = false
): string {
  const url = new URL(configuredUrl);
  if (
    url.username ||
    url.password ||
    (url.protocol !== 'https:' && !(allowDevelopmentHttp && url.protocol === 'http:'))
  ) {
    throw new Error('The mobile web origin must use HTTPS');
  }
  return url.origin;
}

export function isTrustedMobileWebUrl(value: unknown, trustedOrigin: string): boolean {
  if (typeof value !== 'string' || !trustedOrigin) return false;
  try {
    const url = new URL(value);
    return (
      !url.username &&
      !url.password &&
      url.origin === trustedOrigin &&
      (url.protocol === 'https:' || url.protocol === 'http:')
    );
  } catch {
    return false;
  }
}

export function externalMobileWebUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return !url.username && !url.password && ['https:', 'http:'].includes(url.protocol)
      ? url.href
      : null;
  } catch {
    return null;
  }
}

type MobileNavigationRequest = {
  url?: unknown;
  navigationType?: string;
  isTopFrame?: boolean;
  mainDocumentURL?: string;
};

// Preview origins may render in a child frame only. Never use this list for
// bridge messages, bootstrap injection, or top-level navigation.
const projectPreviewOrigins = new Map([
  ['https://console.aglit.ai', 'https://world.aglit.ai'],
  ['https://console.staging.aglit.ai', 'https://world.dev.aglit.ai'],
  ['https://staging.aglit.ai', 'https://world.dev.aglit.ai'],
  ['https://console.dev.aglit.ai', 'https://world.dev.aglit.ai'],
  ['https://dev.aglit.ai', 'https://world.dev.aglit.ai'],
]);

export function mobileWebNavigationDecision(
  request: MobileNavigationRequest,
  trustedOrigin: string
): 'allow' | 'external' | 'block' {
  if (isTrustedMobileWebUrl(request.url, trustedOrigin)) return 'allow';
  if (request.isTopFrame === false && isTrustedMobileWebUrl(request.mainDocumentURL, trustedOrigin)) {
    const page = externalMobileWebUrl(request.url);
    if (page && projectPreviewOrigins.get(trustedOrigin) === new URL(page).origin) return 'allow';
  }
  return request.isTopFrame !== false &&
    request.navigationType === 'click' &&
    externalMobileWebUrl(request.url)
    ? 'external'
    : 'block';
}

/**
 * Once admitted, the shell owns one document for its lifetime. Even an accidental
 * location.assign/reload or unhandled anchor must not replace that document.
 * Child frames retain their existing origin policy.
 */
export function retainedMobileWebNavigationDecision(
  request: MobileNavigationRequest,
  trustedOrigin: string,
  documentReady: boolean
): 'allow' | 'route' | 'external' | 'block' {
  const decision = mobileWebNavigationDecision(request, trustedOrigin);
  return documentReady && request.isTopFrame !== false && decision === 'allow'
    ? 'route' : decision;
}

export function buildRetainedMobileRouteScript(url: string): string {
  return `window.dispatchEvent(new CustomEvent('aglit:navigate-within-app',{detail:${JSON.stringify(url)}}));true;`;
}

/** Check again in the destination document: native navigation callbacks can race redirects. */
export function guardMobileWebViewScript(script: string, trustedOrigin: string): string {
  return `(function(){ try { var u = new URL(window.location.href); if (u.origin !== ${JSON.stringify(trustedOrigin)} || u.username || u.password || window.top !== window.self) return true; } catch (_) { return true; }\n${script}\n})(); true;`;
}

export function publicMobileSigningMaterial(
  keys: any
): { publicKeyBase64: string; algorithm?: string } | null {
  return typeof keys?.publicKeyBase64 === 'string'
    ? { publicKeyBase64: keys.publicKeyBase64, algorithm: keys.algorithm }
    : null;
}

export function publicMobileEncryptionMaterial(keys: any): {
  nativeBridge: true;
  publicKeyBase64?: string;
  serverPublicKeyBase64?: string;
} | null {
  return keys
    ? {
        nativeBridge: true,
        publicKeyBase64:
          typeof keys.publicKeyBase64 === 'string' ? keys.publicKeyBase64 : undefined,
        serverPublicKeyBase64:
          typeof keys.serverPublicKeyBase64 === 'string' ? keys.serverPublicKeyBase64 : undefined,
      }
    : null;
}
