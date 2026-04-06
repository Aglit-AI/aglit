const LOCAL_DEV_HOSTNAMES = new Set(['localhost', '127.0.0.1', '0.0.0.0']);

const isLocalDevHostname = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return LOCAL_DEV_HOSTNAMES.has(normalized) || normalized.endsWith('.localhost');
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
    ? (options?.localAppOrigin ?? 'http://localhost:6173')
    : (options?.productionAppOrigin ?? 'https://app.aglit.ai');
  const loginUrl = new URL('/', loginOrigin);
  loginUrl.searchParams.set('redirectTo', workspaceUrl.toString());
  return loginUrl.toString();
};

export const shouldRedirectRemoteWorkspaceAuthToApp = (options: {
  status: number;
  payload: unknown;
  isPublicChatMode: boolean;
  routeScope: 'public' | 'workspace';
}): boolean => {
  if (!options.isPublicChatMode || options.routeScope !== 'workspace' || options.status !== 401) {
    return false;
  }

  const payload =
    options.payload && typeof options.payload === 'object'
      ? (options.payload as {
          code?: unknown;
          requiresEmail?: unknown;
          requiresApiKey?: unknown;
        })
      : null;

  return (
    payload?.code === 'auth_required' &&
    payload?.requiresEmail !== true &&
    payload?.requiresApiKey !== true
  );
};
