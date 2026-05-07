import {
  REMOTE_ROUTE_PATTERNS as GENERATED_REMOTE_ROUTE_PATTERNS,
  matchRemoteBrowserRoute,
  type RemoteBrowserRouteId,
  type RemoteBrowserRoutePage,
} from '@aglit-ai/types';

export const REMOTE_DEVICE_PATH_PREFIX = '/devices';
export const REMOTE_CHAT_ROUTE_PATH_PREFIX = '/chats';
export const LEGACY_REMOTE_WORKSPACES_PATH_PREFIX = '/workspaces';
export const REMOTE_ACCESS_WORKSPACES_PATH_PREFIX = '/remote-access/workspaces';

export type RemoteRoutePage = RemoteBrowserRoutePage;
export type RemoteRouteMatch = {
  matched: boolean;
  routeId: RemoteBrowserRouteId | null;
  page: RemoteRoutePage;
  sessionId: string | null;
  deviceId: string | null;
  workspaceId: string | null;
};

const decodeRouteParam = (value: string | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const REMOTE_ROUTE_PATTERNS = GENERATED_REMOTE_ROUTE_PATTERNS;

export const isRemoteAccessShellPath = (pathname: string): boolean =>
  pathname === REMOTE_ACCESS_WORKSPACES_PATH_PREFIX ||
  pathname.startsWith(`${REMOTE_ACCESS_WORKSPACES_PATH_PREFIX}/`);

export const extractRemoteDeviceRouteParams = (
  pathname: string
): {
  deviceId: string | null;
  workspaceId: string | null;
} | null => {
  const route = matchRemoteBrowserRoute(pathname);
  const params = route ? (route.params as Record<string, string | undefined>) : null;
  const deviceId = decodeRouteParam(params?.deviceId);
  if (!deviceId) {
    return null;
  }

  return {
    deviceId,
    workspaceId: decodeRouteParam(params?.workspaceId),
  };
};

export const isRemoteBrowserRoutePath = (pathname: string): boolean =>
  Boolean(extractRemoteDeviceRouteParams(pathname));

export const isRemoteDeviceRoutePath = (pathname: string): boolean => {
  const route = matchRemoteBrowserRoute(pathname);
  return route?.page === 'computer' || route?.page === 'terminal';
};

export const isRemoteChatRoutePath = (pathname: string): boolean => {
  const route = matchRemoteBrowserRoute(pathname);
  return route?.routeId === 'remoteChat' || route?.routeId === 'remoteChatSession';
};

export const matchRemoteRoute = (pathname: string): RemoteRouteMatch => {
  const route = matchRemoteBrowserRoute(pathname);
  if (!route) {
    return {
      matched: false,
      routeId: null,
      page: 'new-chat',
      sessionId: null,
      deviceId: null,
      workspaceId: null,
    };
  }

  const params = route.params as Record<string, string | undefined>;
  return {
    matched: true,
    routeId: route.routeId,
    page: route.page,
    sessionId: decodeRouteParam(params.sessionId),
    deviceId: decodeRouteParam(params.deviceId),
    workspaceId: decodeRouteParam(params.workspaceId),
  };
};
