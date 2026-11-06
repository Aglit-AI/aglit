import { APP_DOMAIN, APP_HOST_URL } from '../config/mobileRuntimeConfig';

const WEB_BACK_HOSTS = (() => {
  const domain = APP_DOMAIN;
  const hosts = new Set([
    'aglit.ai',
    'www.aglit.ai',
    'console.aglit.ai',
    'localhost',
    'app.localhost',
    'aglit.test',
    'console.aglit.test',
    'aglit.app',
    'console.aglit.app',
    '127.0.0.1',
  ]);
  try {
    const appHost = new URL(APP_HOST_URL).hostname.toLowerCase();
    if (appHost) {
      hosts.add(appHost);
    }
  } catch {
    // Keep the static host set.
  }
  if (domain.includes('localhost')) {
    hosts.add(domain);
    return hosts;
  }
  hosts.add(domain);
  hosts.add(`www.${domain}`);
  return hosts;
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

export function normalizeEmployeeIdForMatch(employeeId?: string | null): string | null {
  if (typeof employeeId !== 'string') {
    return null;
  }
  const trimmed = employeeId.trim();
  if (!trimmed) {
    return null;
  }
  const atIndex = trimmed.indexOf('@');
  return atIndex >= 0 ? trimmed.slice(0, atIndex) : trimmed;
}
