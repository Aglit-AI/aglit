import {
  REMOTE_ROUTE_PATTERNS as GENERATED_REMOTE_ROUTE_PATTERNS,
  isHostedEnvironmentAppHostname,
  isLocalDevHostname,
  matchRemoteBrowserRoute as matchGeneratedBrowserRoute,
  parseChatRoute,
  type RemoteBrowserRouteId,
  type RemoteBrowserRoutePage,
} from '@aglit-ai/types';
import { isStandaloneServer } from './standaloneServer';
import { isElectronDesktopContext } from './electron-desktop-context';

declare const __AGLIT_SUBDOMAIN_PROXY_PORT__: string | undefined;

export const REMOTE_DEVICE_PATH_PREFIX = GENERATED_REMOTE_ROUTE_PATTERNS.deviceHome;

const matchRemoteBrowserRoute = (pathname: string, search?: string) =>
  /^\/(projects|code)\/*$/.test(pathname)
    ? matchGeneratedBrowserRoute(pathname) ?? matchGeneratedBrowserRoute('/code')
    : matchGeneratedBrowserRoute(pathname, search);

const currentSearchForPath = (pathname: string): string =>
  typeof window !== 'undefined' && pathname === window.location.pathname ? window.location.search : '';

const DEFAULT_REMOTE_DEV_PORT = '8788';

const readConfiguredRemoteDevPort = (): string => {
  const configuredPort =
    typeof __AGLIT_SUBDOMAIN_PROXY_PORT__ === 'string' ? __AGLIT_SUBDOMAIN_PROXY_PORT__.trim() : '';
  return configuredPort || DEFAULT_REMOTE_DEV_PORT;
};

const isHostedLocalDevPort = (port: string): boolean =>
  port === '' || port === '80' || port === '443' || port === readConfiguredRemoteDevPort();

const isLoopbackLikeHostname = (hostname: string): boolean => isLocalDevHostname(hostname);

export type RemoteRoutePage = RemoteBrowserRoutePage | 'chat';
export type RemoteRouteMatch = {
  matched: boolean;
  routeId: RemoteBrowserRouteId | null;
  page: RemoteRoutePage;
  sessionId: string | null;
  deviceId: string | null;
  employeeId: string | null;
};

const decodeRouteParam = (value: string | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const REMOTE_ROUTE_PATTERNS = GENERATED_REMOTE_ROUTE_PATTERNS;

const remoteSurfacePrefixes = [
  REMOTE_ROUTE_PATTERNS.deviceHome,
  REMOTE_ROUTE_PATTERNS.deviceFileEditor,
  REMOTE_ROUTE_PATTERNS.employeeChat,
  '/remote-access',
];

export const extractRemoteDeviceRouteParams = (
  pathname: string,
  search = currentSearchForPath(pathname)
): {
  deviceId: string | null;
} | null => {
  const route = matchRemoteBrowserRoute(pathname, search);
  const params = route && route.routeId !== 'employeeChat' ? (route.params as Record<string, string | undefined>) : null;
  const deviceId = decodeRouteParam(params?.deviceId);
  if (!deviceId) {
    return null;
  }

  return {
    deviceId,
  };
};

// The source Electron renderer can share Vite's remote asset base. Only its
// exact development entry is local; employee and nested remote routes stay remote.
export const isLocalDesktopRoute = (pathname: string): boolean =>
  typeof window !== 'undefined' && typeof window.electronAPI?.invoke === 'function' &&
  ((!remoteSurfacePrefixes.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`)) &&
      !(pathname.replace(/\/+$/, '') === REMOTE_ROUTE_PATTERNS.tasks && extractRemoteDeviceRouteParams(pathname))) ||
    (import.meta.env.DEV && isElectronDesktopContext() &&
      pathname === '/remote-access/' && pathname === import.meta.env.BASE_URL));

export const isRemoteBrowserRoutePath = (pathname: string): boolean =>
  !isLocalDesktopRoute(pathname) && Boolean(matchRemoteBrowserRoute(pathname));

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
  // A standalone deployment is never the desktop development bridge.
  if (isStandaloneServer()) return false;
  const hostname = typeof locationLike.hostname === 'string' ? locationLike.hostname : '';
  const port = typeof locationLike.port === 'string' ? locationLike.port : '';
  // Hosted consoles discover the account's devices through the public API.
  if (isHostedEnvironmentAppHostname(hostname)) {
    return false;
  }
  // Local forwarding uses the default browser port or the configured proxy port.
  return isLoopbackLikeHostname(hostname) && isHostedLocalDevPort(port);
};

export const isRemoteDeviceRoutePath = (pathname: string): boolean => {
  return Boolean(extractRemoteDeviceRouteParams(pathname));
};

export const isRemoteDeviceOnlySurfaceRoutePath = (pathname: string): boolean => {
  const route = matchRemoteBrowserRoute(pathname);
  return Boolean(route && route.page !== 'new-chat');
};

export const isRemoteChatRoutePath = (pathname: string): boolean => {
  const route = matchRemoteBrowserRoute(pathname);
  return route?.page === 'new-chat';
};

export const matchRemoteRoute = (
  pathname: string,
  search = currentSearchForPath(pathname)
): RemoteRouteMatch => {
  const route = isLocalDesktopRoute(pathname) ? null : matchRemoteBrowserRoute(pathname, search);
  if (!route) {
    return {
      matched: false,
      routeId: null,
      page: 'new-chat',
      sessionId: null,
      deviceId: null,
      employeeId: null,
    };
  }

  const params = route.params as Record<string, string | undefined>;
  const deviceId = route.routeId === 'employeeChat' ? null : decodeRouteParam(params.deviceId);
  const chat = parseChatRoute(pathname, new URLSearchParams(search));
  return {
    matched: true,
    routeId: route.routeId,
    page: chat?.sessionId ? 'chat' : route.page,
    sessionId: chat?.sessionId ?? null,
    deviceId,
    employeeId: chat?.employeeId ?? null,
  };
};
