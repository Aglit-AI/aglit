import {
  buildRemoteBrowserRoutePath,
  getAppOrigin,
  getLocalAppPublicOrigin,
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

const normalizeRemoteSurfaceName = (
  value: string | null
): 'home' | 'chat' | 'computer' | 'terminal' => {
  const normalized = value?.trim().toLowerCase() || '';
  if (normalized === 'home') {
    return 'home';
  }
  if (normalized === 'computer') {
    return 'computer';
  }
  if (normalized === 'terminal' || normalized === 'container') {
    return 'terminal';
  }
  return 'chat';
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

  const workspaceId = readTrimmedSearchParam(redirectUrl, 'workspaceId');
  const deviceId = readTrimmedSearchParam(redirectUrl, 'deviceId');
  const surface = normalizeRemoteSurfaceName(
    readTrimmedSearchParam(redirectUrl, 'surface') ?? readTrimmedSearchParam(redirectUrl, 'page')
  );
  const sessionId =
    readTrimmedSearchParam(redirectUrl, 'sessionId') ??
    readTrimmedSearchParam(redirectUrl, 'session');

  if (deviceId && workspaceId) {
    if (surface === 'home') {
      redirectUrl.pathname = buildRemoteBrowserRoutePath('deviceWorkspaceChat', {
        deviceId,
        workspaceId,
      });
    } else if (sessionId) {
      redirectUrl.pathname = buildRemoteBrowserRoutePath('deviceWorkspaceChatSession', {
        deviceId,
        workspaceId,
        sessionId,
      });
    } else {
      redirectUrl.pathname = buildRemoteBrowserRoutePath('deviceWorkspaceChat', {
        deviceId,
        workspaceId,
      });
    }
  } else if (deviceId) {
    redirectUrl.pathname = buildRemoteBrowserRoutePath('deviceChat', {
      deviceId,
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
