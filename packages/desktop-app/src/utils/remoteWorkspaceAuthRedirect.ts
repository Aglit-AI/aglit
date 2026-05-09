const LOCAL_DEV_HOSTNAMES = new Set(['localhost', '127.0.0.1', '0.0.0.0']);

const isLocalDevHostname = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return LOCAL_DEV_HOSTNAMES.has(normalized) || normalized.endsWith('.localhost');
};

const isVanityWorkspaceHostname = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return normalized.endsWith('.aglit.ai') && normalized !== 'app.aglit.ai';
};

export const buildRemoteWorkspaceLoginUrl = (
  currentUrl: string,
  options?: {
    localAppOrigin?: string;
    productionAppOrigin?: string;
  }
): string => {
  const workspaceUrl = new URL(currentUrl);
  const loginOrigin = isLocalDevHostname(workspaceUrl.hostname)
    ? (options?.localAppOrigin ?? 'http://app.localhost:6173')
    : (options?.productionAppOrigin ?? 'https://app.aglit.ai');
  const loginUrl = new URL('/', loginOrigin);
  loginUrl.searchParams.set('redirectTo', workspaceUrl.toString());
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
