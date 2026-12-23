import { APP_ORIGIN, DOMAIN_NAME } from '../config';

const LOCAL_DEV_HOSTNAMES = new Set(['localhost', '127.0.0.1', '0.0.0.0']);
// Match the closed page paths in public-api's canonicalPipelinePagePath.
// Return through the existing management session bridge, never an arbitrary path.
const PIPELINE_CLEAN_PAGE_PATHS = new Set([
  '/mobile-app', '/public-api', '/pipeline-app',
  '/web-app', '/desktop-app', '/host-app', '/model-proxy-service',
  '/mobile', '/web', '/desktop', '/model-proxy',
]);

const unwrapNestedLoginRedirect = (parsed: URL): URL | null => {
  let current = parsed;
  const visited = new Set<string>();

  for (let depth = 0; depth < 12; depth += 1) {
    const serialized = current.toString();
    if (visited.has(serialized)) {
      return null;
    }
    visited.add(serialized);

    // Validate the complete game query before following any nested redirect.
    if (current.pathname.startsWith('/auth/game/')) {
      return current.pathname === '/auth/game/resume' && isWorldLoginReturn(serialized)
        ? current : null;
    }
    const nestedRedirect = current.searchParams.get('redirectTo');
    const isLoginEntry = current.pathname === '/' && current.searchParams.get('login') === '1';
    if (isLoginEntry && !nestedRedirect) {
      return null;
    }
    if (!isLoginEntry && nestedRedirect === null) {
      return current;
    }

    if (!nestedRedirect) {
      return current;
    }

    try {
      current = new URL(nestedRedirect);
    } catch {
      return null;
    }
  }

  return null;
};

const normalizeHostname = (hostname: string): string =>
  hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');

// The login and resume endpoint must share the human session cookie.
export const isWorldLoginReturn = (value: string | null | undefined): value is string => {
  if (!value) return false;
  const dev = DOMAIN_NAME === 'dev.aglit.ai';
  if (!dev && DOMAIN_NAME !== 'aglit.ai') return false;
  const origin = dev ? 'https://dev.aglit.ai' : 'https://console.aglit.ai';
  if (!value.startsWith(origin + '/auth/game/resume?') || value.includes('#')) return false;
  const q = new URL(value).searchParams;
  const version = q.get('v');
  if (version !== '2' && !(dev && version === null)) return false;
  return Array.from(q).length === (version === null ? 3 : 4) &&
    q.get('target') === 'world' &&
    /^[A-Za-z0-9_-]{43}$/.test(q.get('state') || '') &&
    /^[a-f0-9]{64}$/.test(q.get('challenge') || '');
};

const normalizeRedirectUrl = (
  parsed: URL,
  allowedLocalDevHostnames: readonly string[]
): string | null => {
  const normalized = parsed.hostname.trim().toLowerCase();
  const normalizedAllowedLocalDevHostnames = new Set(
    allowedLocalDevHostnames.map(normalizeHostname).filter(Boolean)
  );
  // Management sites have their own sessions. Preserve only their closed page
  // routes rather than treating them as workspace vanity hostnames.
  if (normalized === `teams.${DOMAIN_NAME}`) {
    return parsed.protocol === 'https:' && parsed.port === '' &&
      ['/', '/team', '/access'].includes(parsed.pathname) && parsed.search === '' && parsed.hash === ''
      ? new URL(parsed.pathname === '/team' ? '/' : parsed.pathname, parsed.origin).href : null;
  }
  if (normalized === `pipelines.${DOMAIN_NAME}`) {
    return parsed.protocol === 'https:' && parsed.port === '' &&
      (parsed.pathname === '/' || parsed.pathname === '/pipeline' ||
        PIPELINE_CLEAN_PAGE_PATHS.has(parsed.pathname.replace(/\/$/, '')) ||
        /^\/p\/[A-Za-z0-9_-]{1,128}\/[A-Za-z0-9_-]{1,128}$/.test(parsed.pathname.replace(/\/$/, ''))) &&
      parsed.search === '' && parsed.hash === ''
      ? new URL(parsed.pathname === '/pipeline' ? '/' : parsed.pathname, parsed.origin).href
      : null;
  }
  if (parsed.pathname === '/auth/game/resume') {
    return isWorldLoginReturn(parsed.href) ? parsed.href : null;
  }
  // Sites authenticates with a separate host-only cookie and challenge flow.
  // Its gateway validates these inputs; never rewrite it to the console.
  if (normalized === `sites.${DOMAIN_NAME}`) {
    return parsed.protocol === 'https:' && parsed.port === '' &&
      ['/', '/login'].includes(parsed.pathname) && parsed.hash === '' && parsed.href.length <= 8192 &&
      [...parsed.searchParams.keys()].every(key =>
        parsed.pathname === '/login' && ['target', 'challenge', 'return_to'].includes(key) && parsed.searchParams.getAll(key).length === 1)
      ? parsed.href : null;
  }
  if (
    LOCAL_DEV_HOSTNAMES.has(normalized) ||
    normalized.endsWith('.localhost') ||
    normalized === 'aglit.test' ||
    normalized.endsWith('.aglit.test') ||
    normalized === 'aglit.app' ||
    normalized.endsWith('.aglit.app') ||
    normalizedAllowedLocalDevHostnames.has(normalizeHostname(normalized))
  ) {
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  }

  if ([`pipeline.${DOMAIN_NAME}`, `team.${DOMAIN_NAME}`].includes(normalized)) return null;

  if (
    normalized === DOMAIN_NAME ||
    normalized === `console.${DOMAIN_NAME}` ||
    normalized.endsWith(`.${DOMAIN_NAME}`)
  ) {
    const canonical = new URL(parsed.toString());
    canonical.protocol = 'https:';
    canonical.hostname = new URL(APP_ORIGIN).hostname;
    canonical.port = '';
    return canonical.toString();
  }

  return null;
};

export const normalizePostLoginRedirect = (
  value: string | null | undefined,
  allowedLocalDevHostnames: readonly string[] = []
): string | null => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }

  try {
    const trimmed = value.trim();
    // Scoped document redirects are origin-relative so reverse-proxy transport
    // addresses never become login destinations. Resolve only against this page.
    const isRelativePath = trimmed.startsWith('/') && !trimmed.startsWith('//');
    if (isRelativePath && (trimmed.includes('\\\\') || typeof window === 'undefined')) {
      return null;
    }
    const parsed = unwrapNestedLoginRedirect(
      isRelativePath ? new URL(trimmed, window.location.origin) : new URL(trimmed)
    );
    if (!parsed) {
      return null;
    }
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      parsed.username ||
      parsed.password
    ) {
      return null;
    }
    return normalizeRedirectUrl(parsed, allowedLocalDevHostnames);
  } catch {
    return null;
  }
};

export const extractPostLoginRedirectFromSearch = (
  search: string,
  allowedLocalDevHostnames: readonly string[] = []
): {
  redirectTo: string | null;
  nextSearch: string;
} => {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const redirectTo = normalizePostLoginRedirect(params.get('redirectTo'), allowedLocalDevHostnames);
  params.delete('redirectTo');
  const nextSearch = params.toString();
  return {
    redirectTo,
    nextSearch: nextSearch.length > 0 ? `?${nextSearch}` : '',
  };
};

export const hasOAuthCallbackParams = (search: string): boolean => {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  return (
    params.has('code') ||
    params.has('oauth_token') ||
    params.has('apple_id_token') ||
    params.has('error') ||
    params.has('apple_error')
  );
};
