import {
  buildEmployeeChatPath,
  buildRemoteBrowserRoutePath,
  getAppOrigin,
  getLocalAppPublicOrigin,
  isBrowserHostedAppHostname,
  isHostedEnvironmentAppHostname,
  isLocalAppHostname,
  isLocalDevHostname,
  isLoopbackHostname,
  isVanityWorkspaceHostname,
} from '@aglit-ai/types';

const readTrimmedSearchParam = (url: URL, key: string): string | null => {
  const value = url.searchParams.get(key);
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const isInternalRemoteAccessPath = (pathname: string): boolean => {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return normalized === '/remote-access' || normalized.startsWith('/remote-access/');
};

export const normalizeUserFacingRemoteRedirectTarget = (currentUrl: string): string => {
  const redirectUrl = new URL(currentUrl);
  if (!isInternalRemoteAccessPath(redirectUrl.pathname)) {
    return redirectUrl.toString();
  }

  const deviceId = readTrimmedSearchParam(redirectUrl, 'deviceId');
  const sessionId =
    readTrimmedSearchParam(redirectUrl, 'sessionId') ??
    readTrimmedSearchParam(redirectUrl, 'session');

  const employeeId = readTrimmedSearchParam(redirectUrl, 'employeeId');
  if (employeeId) {
    redirectUrl.pathname = buildEmployeeChatPath(employeeId, { sessionId });
    redirectUrl.searchParams.delete('employeeId');
  } else if (deviceId) {
    redirectUrl.pathname = buildRemoteBrowserRoutePath('deviceHome', { deviceId });
  } else {
    redirectUrl.pathname = '/';
  }

  redirectUrl.searchParams.delete('workspaceId');
  if (!employeeId) redirectUrl.searchParams.delete('deviceId');
  redirectUrl.searchParams.delete('surface');
  redirectUrl.searchParams.delete('page');
  redirectUrl.searchParams.delete('session');
  if (employeeId || !deviceId) redirectUrl.searchParams.delete('sessionId');
  else if (sessionId) redirectUrl.searchParams.set('sessionId', sessionId);

  const mode = readTrimmedSearchParam(redirectUrl, 'mode');
  if (mode !== 'voice') {
    redirectUrl.searchParams.delete('mode');
  }

  return redirectUrl.toString();
};

export const isRemoteWorkspaceLoginEntry = (currentUrl: string): boolean => {
  try {
    const url = new URL(currentUrl);
    return (
      url.pathname === '/' &&
      isBrowserHostedAppHostname(url.hostname) &&
      url.searchParams.get('login') === '1' &&
      readTrimmedSearchParam(url, 'redirectTo') !== null
    );
  } catch {
    return false;
  }
};

export const resolveRemoteWorkspaceLoginRedirect = (currentUrl: string): string | null => {
  if (!isRemoteWorkspaceLoginEntry(currentUrl)) {
    return null;
  }

  try {
    const loginUrl = new URL(currentUrl);
    const rawRedirect = readTrimmedSearchParam(loginUrl, 'redirectTo');
    if (!rawRedirect) {
      return null;
    }
    const redirectUrl = new URL(rawRedirect, loginUrl.origin);
    if (redirectUrl.protocol !== 'https:' && redirectUrl.protocol !== 'http:') {
      return null;
    }

    const loginHost = loginUrl.hostname.toLowerCase();
    const redirectHost = redirectUrl.hostname.toLowerCase();
    const isSameOrigin = redirectUrl.origin === loginUrl.origin;
    // These explicit installations have no shared production/vanity return scope.
    if (isHostedEnvironmentAppHostname(loginHost) && !isSameOrigin) return null;
    const redirectPath = redirectUrl.pathname.replace(/\/+$/, '') || '/';
    if (isSameOrigin && redirectPath === '/') {
      return null;
    }
    const environmentSuffix = loginHost.endsWith('.aglit.ai')
      ? '.aglit.ai'
      : loginHost.endsWith('.aglit.app')
        ? '.aglit.app'
        : loginHost.endsWith('.aglit.test')
          ? '.aglit.test'
          : loginHost.endsWith('.localhost')
            ? '.localhost'
            : null;
    const isMatchingEnvironmentHost = Boolean(
      environmentSuffix &&
      redirectHost.endsWith(environmentSuffix) &&
      (isLocalDevHostname(redirectHost) || isVanityWorkspaceHostname(redirectHost))
    );
    const hasSafeEnvironmentProtocol =
      !environmentSuffix || environmentSuffix === '.localhost' || redirectUrl.protocol === 'https:';

    return isSameOrigin || (isMatchingEnvironmentHost && hasSafeEnvironmentProtocol)
      ? redirectUrl.toString()
      : null;
  } catch {
    return null;
  }
};

/** The marketing homepage owns interactive login; console only preserves the return route. */
export const buildRemoteWorkspaceHomepageLoginUrl = (currentUrl: string): string => {
  const current = new URL(currentUrl);
  const consoleOrigin = new URL(
    isLoopbackHostname(current.hostname)
      ? getLocalAppPublicOrigin('localhost')
      : getAppOrigin(current.hostname)
  );
  if (isLocalAppHostname(current.hostname)) {
    consoleOrigin.host = current.host;
    consoleOrigin.protocol = current.protocol;
  }
  const homepage = new URL('/', consoleOrigin);
  homepage.hostname = homepage.hostname.replace(/^(console|app)\./, '');
  const isLoginEntry = current.pathname === '/' && current.searchParams.get('login') === '1';
  const destination = isLoginEntry
    ? (resolveRemoteWorkspaceLoginRedirect(currentUrl) ?? new URL('/', consoleOrigin).toString())
    : normalizeUserFacingRemoteRedirectTarget(currentUrl);
  homepage.searchParams.set('login', '1');
  homepage.searchParams.set('redirectTo', destination);
  // Explicit standalone-site links already selected an interactive provider.
  // Preserve that choice through the console shell's homepage handoff.
  const provider = current.searchParams.get('provider');
  if (isLoginEntry && provider && ['google', 'apple', 'facebook', 'x'].includes(provider)) {
    homepage.searchParams.set('provider', provider);
  }
  return homepage.toString();
};

/** Start a new login without returning to a failed or consumed OAuth callback. */
export const buildRemoteOAuthRecoveryLoginUrl = (currentUrl: string): string => {
  const destination = new URL(currentUrl);
  destination.pathname = '/';
  destination.search = '';
  destination.hash = '';
  return buildRemoteWorkspaceHomepageLoginUrl(destination.toString());
};

export const shouldRedirectRemoteWorkspaceAuthToApp = (options: {
  status: number;
  payload: unknown;
  isPublicChatMode: boolean;
  routeScope: 'public' | 'workspace';
  currentUrl?: string | null;
}): boolean => {
  if (options.routeScope !== 'workspace' || options.status !== 401) {
    return false;
  }

  if (typeof options.currentUrl === 'string' && options.currentUrl.trim().length > 0) {
    try {
      const currentHostname = new URL(options.currentUrl).hostname;
      if (isVanityWorkspaceHostname(currentHostname)) {
        return false;
      }
    } catch {
      // Ignore malformed URL values and fall through to payload checks.
    }
  }

  const payload =
    options.payload && typeof options.payload === 'object'
      ? (options.payload as {
          code?: unknown;
          requiresEmail?: unknown;
          requiresApiKey?: unknown;
          error?: unknown;
          message?: unknown;
        })
      : null;

  if (payload?.requiresEmail === true || payload?.requiresApiKey === true) {
    return false;
  }

  const message = typeof payload?.message === 'string' ? payload.message.toLowerCase() : '';
  return (
    (payload?.code === 'auth_required' && true) ||
    (payload?.error === 'Unauthorized' && message.includes('missing authentication')) ||
    (!payload && options.isPublicChatMode)
  );
};
