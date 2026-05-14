import { APP_DOMAIN } from '../config/mobileRuntimeConfig';

const WEB_BACK_HOSTS = (() => {
  const domain = APP_DOMAIN;
  if (domain.includes('localhost')) {
    return new Set([domain, 'localhost']);
  }
  return new Set([domain, `www.${domain}`, `app.${domain}`]);
})();

export function shouldInterceptWebBackNavigation(url: string): boolean {
  if (!url) {
    return false;
  }
  if (url === 'aglit-mobile://close-chat' || url.startsWith('aglit-mobile://close-chat?')) {
    return true;
  }
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname?.toLowerCase();
    const isKnownBackHost =
      Boolean(hostname && WEB_BACK_HOSTS.has(hostname)) ||
      (__DEV__ && Boolean(hostname?.endsWith('.localhost')));
    if (!isKnownBackHost) {
      return false;
    }
    const pathname = parsed.pathname || '/';
    return pathname === '/' || pathname === '';
  } catch (error) {
    console.warn('[chatWebView] Failed to parse navigation URL', error);
    return false;
  }
}

export function normalizeAgentIdForMatch(agentId?: string | null): string | null {
  if (typeof agentId !== 'string') {
    return null;
  }
  const trimmed = agentId.trim();
  if (!trimmed) {
    return null;
  }
  const atIndex = trimmed.indexOf('@');
  return atIndex >= 0 ? trimmed.slice(0, atIndex) : trimmed;
}
