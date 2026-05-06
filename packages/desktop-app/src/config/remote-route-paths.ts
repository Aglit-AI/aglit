import {
  REMOTE_ROUTE_PATTERNS as GENERATED_REMOTE_ROUTE_PATTERNS,
  matchRemoteBrowserRoute,
  type RemoteBrowserRoutePage,
} from '@aglit-ai/types';

export const REMOTE_WORKSPACE_DEVICES_PATH_PREFIX = '/devices';
export const REMOTE_CHAT_ROUTE_PATH_PREFIX = '/chats';
export const REMOTE_WORKSPACE_LEGACY_PATH_PREFIX = '/workspaces';
export const REMOTE_WORKSPACE_PUBLIC_PATH_PREFIX = '/remote-access/workspaces';

export type RemoteRoutePage = RemoteBrowserRoutePage;

const decodeRouteParam = (value: string | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const REMOTE_ROUTE_PATTERNS = GENERATED_REMOTE_ROUTE_PATTERNS;

export const extractRemoteWorkspaceRouteParams = (
  pathname: string
): {
  deviceId: string | null;
  workspaceId: string | null;
} | null => {
  const route = matchRemoteBrowserRoute(pathname);
  const deviceId = decodeRouteParam(route?.params.deviceId);
  if (!deviceId) {
    return null;
  }

  return {
    deviceId,
    workspaceId: decodeRouteParam(route?.params.workspaceId),
  };
};

export const isRemoteWorkspaceRoutePath = (pathname: string): boolean =>
  Boolean(extractRemoteWorkspaceRouteParams(pathname));

export const isRemoteDeviceRoutePath = (pathname: string): boolean => {
  const route = matchRemoteBrowserRoute(pathname);
  return route?.page === 'computer' || route?.page === 'terminal';
};

export const isRemoteChatRoutePath = (pathname: string): boolean => {
  const route = matchRemoteBrowserRoute(pathname);
  return route?.routeId === 'remoteChat' || route?.routeId === 'remoteChatSession';
};

export const isCanonicalRemoteRoutePath = (pathname: string): boolean =>
  matchRemoteBrowserRoute(pathname) !== null;

export const matchRemoteRoute = (
  pathname: string
): {
  page: RemoteRoutePage;
  sessionId: string | null;
  deviceId: string | null;
  workspaceId: string | null;
} => {
  const route = matchRemoteBrowserRoute(pathname);
  if (!route) {
    return {
      page: 'new-chat',
      sessionId: null,
      deviceId: null,
      workspaceId: null,
    };
  }

  return {
    page: route.page,
    sessionId: decodeRouteParam(route.params.sessionId),
    deviceId: decodeRouteParam(route.params.deviceId),
    workspaceId: decodeRouteParam(route.params.workspaceId),
  };
};
