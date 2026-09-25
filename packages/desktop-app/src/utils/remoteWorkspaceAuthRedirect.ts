import {
  buildRemoteBrowserRoutePath,
  getAppOrigin,
  getLocalAppPublicOrigin,
  isBrowserHostedAppHostname,
  isLocalAppHostname,
  isLocalDevHostname,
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

  if (deviceId && sessionId) {
    redirectUrl.pathname = buildRemoteBrowserRoutePath('deviceChatSession', {
      employeeId: deviceId,
      sessionId,
    });
  } else if (deviceId) {
    redirectUrl.pathname = buildRemoteBrowserRoutePath('deviceChat', {
      employeeId: deviceId,
    });
  } else {
    redirectUrl.pathname = '/';
  }

  redirectUrl.searchParams.delete('workspaceId');
  redirectUrl.searchParams.delete('deviceId');
  redirectUrl.searchParams.delete('surface');
  redirectUrl.searchParams.delete('page');
  redirectUrl.searchParams.delete('session');
  redirectUrl.searchParams.delete('sessionId');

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

export const buildRemoteWorkspaceLoginUrl = (
  currentUrl: string,
  options?: {
    localAppOrigin?: string;
    productionAppOrigin?: string;
  }
): string => {
  const workspaceUrl = new URL(currentUrl);
  const existingRedirect = readTrimmedSearchParam(workspaceUrl, 'redirectTo');
  if (workspaceUrl.pathname === '/' && workspaceUrl.searchParams.get('login') === '1') {
    if (!existingRedirect) {
      return workspaceUrl.toString();
    }
    try {
      const normalizedRedirect = normalizeUserFacingRemoteRedirectTarget(existingRedirect);
      const loginOrigin = isLocalDevHostname(workspaceUrl.hostname)
        ? (options?.localAppOrigin ??
          (isLocalAppHostname(workspaceUrl.hostname)
            ? workspaceUrl.origin
            : getAppOrigin(workspaceUrl.hostname)))
        : (options?.productionAppOrigin ?? getAppOrigin(workspaceUrl.hostname));
      const loginUrl = new URL('/', loginOrigin);
      loginUrl.searchParams.set('redirectTo', normalizedRedirect);
      loginUrl.searchParams.set('login', '1');
      return loginUrl.toString();
    } catch {
      return workspaceUrl.toString();
    }
  }
  const loginOrigin = isLocalDevHostname(workspaceUrl.hostname)
    ? (options?.localAppOrigin ??
      (isLocalAppHostname(workspaceUrl.hostname)
        ? workspaceUrl.origin
        : getAppOrigin(workspaceUrl.hostname)) ??
      getLocalAppPublicOrigin())
    : (options?.productionAppOrigin ?? getAppOrigin(workspaceUrl.hostname));
  const loginUrl = new URL('/', loginOrigin);
  loginUrl.searchParams.set('redirectTo', normalizeUserFacingRemoteRedirectTarget(currentUrl));
  loginUrl.searchParams.set('login', '1');
  return loginUrl.toString();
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
