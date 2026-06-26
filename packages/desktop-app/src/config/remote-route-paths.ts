import {
  REMOTE_ROUTE_PATTERNS as GENERATED_REMOTE_ROUTE_PATTERNS,
  buildRemoteBrowserRoutePath,
  matchRemoteBrowserRoute,
  type RemoteBrowserRouteId,
  type RemoteBrowserRoutePage,
} from '@aglit-ai/types';

export const REMOTE_DEVICE_PATH_PREFIX = '/devices';

const DEFAULT_REMOTE_DEV_PORT = '8788';

const readConfiguredRemoteDevPort = (): string => {
  const configuredPort =
    typeof import.meta !== 'undefined' &&
    typeof import.meta.env?.VITE_SUBDOMAIN_PROXY_PORT === 'string'
      ? import.meta.env.VITE_SUBDOMAIN_PROXY_PORT.trim()
      : '';
  return configuredPort || DEFAULT_REMOTE_DEV_PORT;
};

const isLoopbackLikeHostname = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized.endsWith('.localhost')
  );
};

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

const normalizeWorkspaceRouteParam = (value: string | undefined): string | null => {
  const trimmed = decodeRouteParam(value);
  if (!trimmed) {
    return null;
  }
  const localReferenceMatch = /^aglref_(.+)$/i.exec(trimmed);
  return localReferenceMatch?.[1]?.trim() || trimmed;
};

export const REMOTE_ROUTE_PATTERNS = GENERATED_REMOTE_ROUTE_PATTERNS;

export const getLegacyRemoteSurfaceRedirectPath = (pathname: string): string | null => {
  const match = /^\/devices\/([^/]+)(?:\/workspaces\/([^/]+))?\/(?:desktop|terminal)\/?$/i.exec(
    pathname
  );
  if (!match) {
    return null;
  }
  const deviceId = decodeRouteParam(match[1]);
  if (!deviceId) {
    return null;
  }
  const workspaceId = normalizeWorkspaceRouteParam(match[2]);
  if (workspaceId) {
    return buildRemoteBrowserRoutePath('deviceWorkspaceChat', { deviceId, workspaceId });
  }
  return buildRemoteBrowserRoutePath('deviceChat', { deviceId });
};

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
    workspaceId: normalizeWorkspaceRouteParam(params?.workspaceId),
  };
};

export const isRemoteBrowserRoutePath = (pathname: string): boolean =>
  Boolean(extractRemoteDeviceRouteParams(pathname));

export const isRemoteDevHostLocation = (
  locationLike:
    | Pick<Location, 'hostname' | 'port'>
    | {
        hostname?: string | null;
        port?: string | null;
      }
    | null
    | undefined
): boolean => {
  if (!locationLike) {
    return false;
  }
  const hostname = typeof locationLike.hostname === 'string' ? locationLike.hostname : '';
  const port = typeof locationLike.port === 'string' ? locationLike.port : '';
  return isLoopbackLikeHostname(hostname) && port === readConfiguredRemoteDevPort();
};

export const isRemoteDeviceRoutePath = (pathname: string): boolean => {
  const route = matchRemoteBrowserRoute(pathname);
  return Boolean(route?.params?.deviceId);
};

export const isRemoteDeviceOnlySurfaceRoutePath = (pathname: string): boolean => {
  const route = matchRemoteBrowserRoute(pathname);
  if (!route || route.page === 'chat' || route.page === 'new-chat') {
    return false;
  }
  const params = route.params as Record<string, string | undefined>;
  return !normalizeWorkspaceRouteParam(params.workspaceId);
};

export const isRemoteChatRoutePath = (pathname: string): boolean => {
  const route = matchRemoteBrowserRoute(pathname);
  return route?.page === 'new-chat' || route?.page === 'chat';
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
    workspaceId: normalizeWorkspaceRouteParam(params.workspaceId),
  };
};
