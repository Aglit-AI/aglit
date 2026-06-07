export const REMOTE_DEVICE_PATH_PREFIX = '/devices';

export type RemoteRoutePage = 'computer' | 'terminal' | 'new-chat' | 'chat';

export type RemoteRouteMatch = {
  matched: boolean;
  routeId: string | null;
  page: RemoteRoutePage;
  sessionId: string | null;
  deviceId: string | null;
  workspaceId: string | null;
};

const decode = (value: string | undefined): string | null =>
  value ? decodeURIComponent(value) : null;

export const REMOTE_ROUTE_PATTERNS = [];

export const matchRemoteRoute = (pathname: string): RemoteRouteMatch => {
  const match = pathname.match(
    /^\/devices\/([^/]+)(?:(?:\/workspaces\/([^/]+)(?:\/(computer|terminal|chats)(?:\/([^/?#]+))?)?)|(?:\/(computer|terminal)))\/?$/
  );
  if (!match) {
    return {
      matched: false,
      routeId: null,
      page: 'new-chat',
      sessionId: null,
      deviceId: null,
      workspaceId: null,
    };
  }

  const section = match[3] ?? match[5];
  const sessionId = section === 'chats' ? decode(match[4]) : null;
  const page: RemoteRoutePage =
    section === 'computer'
      ? 'computer'
      : section === 'terminal'
        ? 'terminal'
        : sessionId
          ? 'chat'
          : 'new-chat';

  return {
    matched: true,
    routeId: page,
    page,
    sessionId,
    deviceId: decode(match[1]),
    workspaceId: decode(match[2]),
  };
};

export const extractRemoteDeviceRouteParams = (
  pathname: string
): { deviceId: string | null; workspaceId: string | null } | null => {
  const route = matchRemoteRoute(pathname);
  return route.matched ? { deviceId: route.deviceId, workspaceId: route.workspaceId } : null;
};

export const isRemoteBrowserRoutePath = (pathname: string): boolean =>
  Boolean(extractRemoteDeviceRouteParams(pathname));

export const isRemoteDevHostLocation = (): boolean => false;

export const isRemoteDeviceRoutePath = (pathname: string): boolean => {
  const page = matchRemoteRoute(pathname).page;
  return page === 'computer' || page === 'terminal';
};

export const isRemoteDeviceOnlySurfaceRoutePath = (pathname: string): boolean => {
  const route = matchRemoteRoute(pathname);
  return (route.page === 'computer' || route.page === 'terminal') && !route.workspaceId;
};

export const isRemoteChatRoutePath = (pathname: string): boolean => {
  const page = matchRemoteRoute(pathname).page;
  return page === 'new-chat' || page === 'chat';
};
