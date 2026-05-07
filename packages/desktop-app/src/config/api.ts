import {
  getDesktopDirectUrl,
  getPublicRuntimeApiKey,
  getStoredRemoteWorkspaceDeviceId,
  getResolvedPublicAuthContext,
  readMetaContent,
  setStoredRemoteWorkspaceDeviceId,
} from './api-auth-storage';
import {
  REMOTE_WORKSPACE_DEVICES_PATH_PREFIX,
  extractRemoteWorkspaceRouteParams,
  isRemoteChatRoutePath,
  isRemoteDeviceRoutePath,
  isRemoteWorkspaceEntryPath,
  isRemoteWorkspaceRoutePath,
  matchRemoteRoute,
  type RemoteRoutePage,
} from './remote-route-paths';
import { buildRemoteBrowserRoutePath } from '@aglit-ai/types';

export * from './api-auth-storage';

// API Configuration
const resolveDefaultBaseUrl = (): string => {
  if (typeof window !== 'undefined') {
    const origin = window.location.origin;
    if (origin && !origin.startsWith('file://')) {
      return origin;
    }
  }
  return 'http://localhost:49117';
};

const getInjectedBaseUrl = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const injected = (window as any).__API_BASE_URL__;
  if (typeof injected === 'string') {
    const trimmed = injected.trim();
    if (trimmed.length > 0) {
      const pathname =
        typeof window.location?.pathname === 'string' ? window.location.pathname : '';
      const isRemoteRuntimeSurface = matchRemoteRoute(pathname).matched;
      const currentOrigin = window.location?.origin?.trim() || '';
      if (!matchRemoteRoute(pathname).matched && /^https?:\/\//i.test(trimmed)) {
        try {
          const url = new URL(trimmed);
          if (url.pathname.startsWith('/remote-access/')) {
            return url.origin;
          }
        } catch {
          // Preserve the original injected base if URL parsing fails.
        }
      }
      if (isRemoteRuntimeSurface && /^https?:\/\//i.test(trimmed) && currentOrigin) {
        try {
          const url = new URL(trimmed);
          const normalizedPath = url.pathname.replace(/\/+$/, '');
          if (normalizedPath.startsWith('/remote-access/')) {
            return currentOrigin;
          }
        } catch {
          // Preserve the original injected base if URL parsing fails.
        }
      }
      return trimmed;
    }
  }
  return null;
};

const normalizeLoopbackBaseUrl = (value: string): string => {
  if (typeof window === 'undefined' || !/^https?:\/\//i.test(value)) {
    return value;
  }

  try {
    const normalized = new URL(value);
    const rendererHost = window.location?.hostname?.trim() || '';
    const loopbackHosts = new Set(['localhost', '127.0.0.1']);
    if (
      loopbackHosts.has(normalized.hostname) &&
      loopbackHosts.has(rendererHost) &&
      normalized.hostname !== rendererHost
    ) {
      normalized.hostname = rendererHost;
      return normalized.toString();
    }
  } catch {
    // Ignore malformed absolute URLs and preserve the original input.
  }

  return value;
};

export const resolveRemoteRuntimeApiBaseUrl = (remoteRuntimeApiBasePath: string): string => {
  if (typeof window === 'undefined') {
    return remoteRuntimeApiBasePath;
  }

  if (/^https?:\/\//i.test(remoteRuntimeApiBasePath)) {
    return normalizeLoopbackBaseUrl(remoteRuntimeApiBasePath);
  }

  const normalizedPath = remoteRuntimeApiBasePath.trim().replace(/\/$/, '');
  return `${window.location.origin}${normalizedPath}`;
};

// @ts-ignore -- Vite injects import.meta.env; ts-jest compiles to CJS in tests.
const fallbackBaseUrl = import.meta.env.VITE_API_BASE_URL ?? resolveDefaultBaseUrl();

type RemoteRuntimeApiBase = {
  absolute: boolean;
  origin?: string;
  prefixPath: string;
};

export const REMOTE_WORKSPACE_RUNTIME_API_PREFIX = '/remote-access/api';

const encodeRemotePathSegment = (value: string): string => encodeURIComponent(value);

export const buildCanonicalRemoteWorkspacePath = (
  deviceId: string,
  workspaceId: string
): string => {
  const normalizedDeviceId = getPublicRemoteDeviceId(deviceId);
  const normalizedWorkspaceId = normalizeAgentId(workspaceId);
  if (!normalizedDeviceId || !normalizedWorkspaceId) {
    return REMOTE_WORKSPACE_DEVICES_PATH_PREFIX;
  }
  return `${REMOTE_WORKSPACE_DEVICES_PATH_PREFIX}/${encodeRemotePathSegment(
    normalizedDeviceId
  )}/workspaces/${encodeRemotePathSegment(normalizedWorkspaceId)}`;
};

export const buildCanonicalRemoteDevicePath = (deviceId: string): string => {
  const normalizedDeviceId = getPublicRemoteDeviceId(deviceId);
  if (!normalizedDeviceId) {
    return REMOTE_WORKSPACE_DEVICES_PATH_PREFIX;
  }
  return buildRemoteBrowserRoutePath('deviceHome', {
    deviceId: normalizedDeviceId,
  });
};

export const buildCanonicalRemoteDeviceViewPath = (
  deviceId: string,
  page?: 'computer' | 'terminal'
): string => {
  const normalizedDeviceId = getPublicRemoteDeviceId(deviceId);
  if (!normalizedDeviceId) {
    return REMOTE_WORKSPACE_DEVICES_PATH_PREFIX;
  }
  if (page === 'computer') {
    return buildRemoteBrowserRoutePath('deviceComputer', {
      deviceId: normalizedDeviceId,
    });
  }
  if (page === 'terminal') {
    return buildRemoteBrowserRoutePath('deviceTerminal', {
      deviceId: normalizedDeviceId,
    });
  }
  return buildRemoteBrowserRoutePath('deviceHome', {
    deviceId: normalizedDeviceId,
  });
};

const sanitizePathPrefix = (value: string): string => {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return '';
  }
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
};

const getInjectedRemoteWorkspaceId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const injected = (window as any).__AGLIT_ACCESS__;
  if (injected && typeof injected === 'object') {
    return normalizeAgentId((injected as { workspaceId?: unknown }).workspaceId);
  }
  return null;
};

export const isRemoteWorkspacePagePath = (pathname: string): boolean =>
  isRemoteWorkspaceRoutePath(pathname) || isRemoteWorkspaceEntryPath(pathname);

export const isRemoteDevicePagePath = (pathname: string): boolean =>
  isRemoteDeviceRoutePath(pathname);

export const isRemoteWorkspaceAuthReady = (): boolean => {
  if (typeof window === 'undefined') {
    return true;
  }

  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  const hasWorkspaceContext = Boolean(getRemoteWorkspaceIdFromLocation());
  if (!hasWorkspaceContext && pathname.startsWith('/devices/')) {
    return false;
  }
  if (!hasWorkspaceContext && !isRemoteWorkspacePagePath(pathname)) {
    return true;
  }

  const injectedRuntime = (window as any).__REMOTE_RUNTIME__;
  if (injectedRuntime && typeof injectedRuntime === 'object' && 'authReady' in injectedRuntime) {
    return injectedRuntime.authReady === true;
  }

  return true;
};

export const isRemoteChatPagePath = (pathname: string): boolean => isRemoteChatRoutePath(pathname);

const extractRemoteWorkspaceIdFromPathname = (pathname: string): string | null => {
  const scopedRoute = extractRemoteWorkspaceRouteParams(pathname);
  return scopedRoute?.workspaceId ?? null;
};

const extractRemoteDeviceIdFromPathname = (pathname: string): string | null => {
  return matchRemoteRoute(pathname).deviceId;
};

export const getCanonicalRemoteWorkspacePathname = (
  pathname: string,
  options?: {
    workspaceId?: string | null;
    deviceId?: string | null;
  }
): string => {
  const normalizedPath = pathname || '';
  const routeParams = extractRemoteWorkspaceRouteParams(normalizedPath);
  const normalizedWorkspaceId =
    normalizeAgentId(options?.workspaceId) ||
    routeParams?.workspaceId ||
    extractRemoteWorkspaceIdFromPathname(normalizedPath);
  const normalizedDeviceId = normalizeDeviceId(options?.deviceId) || routeParams?.deviceId || null;

  if (normalizedWorkspaceId && normalizedDeviceId) {
    return buildCanonicalRemoteWorkspacePath(normalizedDeviceId, normalizedWorkspaceId);
  }

  return normalizedPath;
};

export const getRemoteWorkspaceRouteState = (
  pathname: string
): {
  page: RemoteRoutePage;
  sessionId: string | null;
} => {
  const route = matchRemoteRoute(pathname);
  return { page: route.page, sessionId: route.sessionId };
};

export const buildCanonicalRemoteWorkspaceViewPath = (
  deviceId: string,
  workspaceId: string,
  options?: {
    page?: RemoteRoutePage | 'container';
    sessionId?: string | null;
  }
): string => {
  const normalizedDeviceId = getPublicRemoteDeviceId(deviceId);
  const normalizedWorkspaceId = normalizeAgentId(workspaceId);
  if (!normalizedDeviceId || !normalizedWorkspaceId) {
    return buildCanonicalRemoteWorkspacePath(deviceId, workspaceId);
  }
  if (options?.page === 'home') {
    return buildRemoteBrowserRoutePath('workspaceDashboard', {
      deviceId: normalizedDeviceId,
      workspaceId: normalizedWorkspaceId,
    });
  }
  if (options?.page === 'container') {
    return buildRemoteBrowserRoutePath('deviceTerminal', {
      deviceId: normalizedDeviceId,
    });
  }
  if (options?.page === 'computer') {
    if (normalizedWorkspaceId) {
      return buildRemoteBrowserRoutePath('workspaceComputer', {
        deviceId: normalizedDeviceId,
        workspaceId: normalizedWorkspaceId,
      });
    }
    return buildRemoteBrowserRoutePath('deviceComputer', {
      deviceId: normalizedDeviceId,
    });
  }
  if (options?.page === 'terminal') {
    if (normalizedWorkspaceId) {
      return buildRemoteBrowserRoutePath('workspaceTerminal', {
        deviceId: normalizedDeviceId,
        workspaceId: normalizedWorkspaceId,
      });
    }
    return buildRemoteBrowserRoutePath('deviceTerminal', {
      deviceId: normalizedDeviceId,
    });
  }
  if (options?.page === 'chat' && normalizeAgentId(options?.sessionId)) {
    return buildRemoteBrowserRoutePath('workspaceChatSession', {
      deviceId: normalizedDeviceId,
      workspaceId: normalizedWorkspaceId,
      sessionId: normalizeAgentId(options?.sessionId)!,
    });
  }
  return buildRemoteBrowserRoutePath('workspaceNewChat', {
    deviceId: normalizedDeviceId,
    workspaceId: normalizedWorkspaceId,
  });
};

export const getRemoteWorkspaceIdFromLocation = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  const routeWorkspaceId = extractRemoteWorkspaceIdFromPathname(pathname);
  if (routeWorkspaceId) {
    return routeWorkspaceId;
  }
  if (pathname.startsWith('/devices/')) {
    return null;
  }
  try {
    const queryWorkspaceId = normalizeAgentId(
      new URLSearchParams(window.location.search).get('workspaceId')
    );
    if (queryWorkspaceId) {
      return queryWorkspaceId;
    }
  } catch {
    // Ignore malformed query parameters and continue through fallback resolution.
  }
  return getInjectedRemoteWorkspaceId();
};

const getRemoteRuntimeApiBase = (): RemoteRuntimeApiBase | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  if (!matchRemoteRoute(pathname).matched) {
    return null;
  }

  const resolveBase = (): string | null => {
    const explicit = (window as any).__REMOTE_RUNTIME_API_BASE_PATH__;
    if (typeof explicit === 'string' && explicit.trim().length > 0) {
      return explicit.trim();
    }
    const basePath = (window as any).__REMOTE_CHAT_BASE_PATH__;
    if (typeof basePath === 'string' && basePath.trim().length > 0) {
      return `${basePath.trim().replace(/\/+$/, '')}/api`;
    }
    if (pathname.startsWith('/devices/')) {
      return REMOTE_WORKSPACE_RUNTIME_API_PREFIX;
    }
    return null;
  };

  const rawBase = resolveBase();
  if (!rawBase) {
    return null;
  }

  const trimmed = rawBase.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return null;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const prefixPath = url.pathname.replace(/\/+$/, '');
      return {
        absolute: true,
        origin: url.origin,
        prefixPath,
      };
    } catch {
      return null;
    }
  }

  return {
    absolute: false,
    prefixPath: sanitizePathPrefix(trimmed),
  };
};

const shouldUseLocalDesktopApiForRemoteRuntimeSurface = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  const hostname = (window.location.hostname || '').trim().toLowerCase();
  const isLocalVanityHost =
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.localhost');
  if (!isLocalVanityHost) {
    return false;
  }
  if (matchRemoteRoute(pathname).matched) {
    return true;
  }
  return Boolean(
    (window as any).__AGLIT_ACCESS__ ||
    (window as any).__REMOTE_RUNTIME_API_BASE_PATH__ ||
    (window as any).__REMOTE_CHAT_BASE_PATH__
  );
};

const normalizeRelativePath = (path: string): string => {
  if (!path) {
    return '';
  }
  return path.startsWith('/') ? path : `/${path}`;
};

export const stripRemoteApiPrefixForLocalDesktop = (path: string): string => {
  const normalized = normalizeRelativePath(path);
  if (normalized.startsWith(REMOTE_WORKSPACE_RUNTIME_API_PREFIX)) {
    return normalized.slice(REMOTE_WORKSPACE_RUNTIME_API_PREFIX.length) || '/';
  }
  return normalized;
};

const normalizeAgentId = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const normalizeDeviceId = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const getPublicRemoteDeviceId = (deviceId: string | null | undefined): string | null => {
  const normalizedDeviceId = normalizeDeviceId(deviceId);
  return normalizedDeviceId || null;
};

const getRemoteAgentId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  return (
    normalizeAgentId((window as any).__AGENT_ID__) ||
    normalizeAgentId(readMetaContent('aglit-remote-agent-id'))
  );
};

export const getRemoteDeviceId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  const pathDeviceId =
    extractRemoteWorkspaceRouteParams(pathname)?.deviceId ??
    extractRemoteDeviceIdFromPathname(pathname);
  if (pathDeviceId) {
    setStoredRemoteWorkspaceDeviceId(pathDeviceId);
    return getPublicRemoteDeviceId(pathDeviceId);
  }
  try {
    const queryDeviceId = normalizeDeviceId(
      new URLSearchParams(window.location.search).get('deviceId')
    );
    if (queryDeviceId) {
      setStoredRemoteWorkspaceDeviceId(queryDeviceId);
      return getPublicRemoteDeviceId(queryDeviceId);
    }
  } catch {
    // Ignore malformed query parameters and continue through fallback resolution.
  }
  const injectedDeviceId =
    normalizeDeviceId((window as any).__AGLIT_REMOTE_DEVICE_ID__) ||
    normalizeDeviceId(readMetaContent('aglit-remote-device-id'));
  if (injectedDeviceId) {
    setStoredRemoteWorkspaceDeviceId(injectedDeviceId);
    return getPublicRemoteDeviceId(injectedDeviceId);
  }
  return getPublicRemoteDeviceId(getStoredRemoteWorkspaceDeviceId());
};

const getRemoteWorkspaceReferenceId = (): string | null => {
  return getRemoteWorkspaceIdFromLocation();
};

const isRemoteApiPath = (pathname: string): boolean =>
  pathname.startsWith(REMOTE_WORKSPACE_RUNTIME_API_PREFIX);

const isWorkspaceScopedRemoteApiRequest = (
  pathname: string,
  search: string,
  fallbackWorkspaceId: string | null
): boolean => {
  if (!isRemoteApiPath(pathname)) {
    return false;
  }
  try {
    const params = new URLSearchParams(search ? search.replace(/^\?/, '') : '');
    const queryWorkspaceId = normalizeAgentId(params.get('workspaceId'));
    if (queryWorkspaceId) {
      return true;
    }
  } catch {
    // Ignore malformed search and fall through to location/runtime fallback.
  }
  return Boolean(fallbackWorkspaceId);
};

const ensureRemoteAgentQuery = (value: string): string => {
  if (typeof window === 'undefined') {
    return value;
  }
  const agentId = getRemoteAgentId();
  const deviceId = getRemoteDeviceId();
  const workspaceId = getRemoteWorkspaceReferenceId();
  const { sessionId, sessionOwnerToken, auditToken } = getResolvedPublicAuthContext();
  if (!agentId && !deviceId && !workspaceId && !sessionId && !sessionOwnerToken && !auditToken) {
    return value;
  }

  const appendParam = (pathname: string, search: string, hash: string): string => {
    if (!isRemoteApiPath(pathname)) {
      return `${pathname}${search}${hash}`;
    }
    const isWorkspaceScopedRequest = isWorkspaceScopedRemoteApiRequest(
      pathname,
      search,
      workspaceId
    );
    const shouldAppendAgentId = !isWorkspaceScopedRequest;
    const params = new URLSearchParams(search ? search.replace(/^\?/, '') : '');
    const hasAgentParam = Array.from(params.keys()).some(key => key.toLowerCase() === 'agentid');
    const hasDeviceParam = Array.from(params.keys()).some(key => key.toLowerCase() === 'deviceid');
    const hasReferenceParam = Array.from(params.keys()).some(
      key => key.toLowerCase() === 'workspaceid'
    );
    const hasSessionIdParam = Array.from(params.keys()).some(
      key => key.toLowerCase() === 'sessionid'
    );
    const hasSessionOwnerTokenParam = Array.from(params.keys()).some(
      key => key.toLowerCase() === 'sessionownertoken'
    );
    const hasAuditTokenParam = Array.from(params.keys()).some(
      key => key.toLowerCase() === 'audittoken'
    );
    if (shouldAppendAgentId && agentId && !hasAgentParam) {
      params.append('agentId', agentId);
    }
    if (deviceId && !hasDeviceParam) {
      params.append('deviceId', deviceId);
    }
    if (workspaceId && !hasReferenceParam) {
      params.append('workspaceId', workspaceId);
    }
    if (!isWorkspaceScopedRequest && sessionId && !hasSessionIdParam) {
      params.append('sessionId', sessionId);
    }
    if (!isWorkspaceScopedRequest && sessionOwnerToken && !hasSessionOwnerTokenParam) {
      params.append('sessionOwnerToken', sessionOwnerToken);
    }
    if (!isWorkspaceScopedRequest && auditToken && !hasAuditTokenParam) {
      params.append('auditToken', auditToken);
    }
    const query = params.toString();
    return `${pathname}${query ? `?${query}` : ''}${hash}`;
  };

  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (!isRemoteApiPath(url.pathname)) {
        return value;
      }
      const isWorkspaceScopedRequest = isWorkspaceScopedRemoteApiRequest(
        url.pathname,
        url.search,
        workspaceId
      );
      const shouldAppendAgentId = !isWorkspaceScopedRequest;
      const params = url.searchParams;
      const hasAgentParam = Array.from(params.keys()).some(key => key.toLowerCase() === 'agentid');
      const hasDeviceParam = Array.from(params.keys()).some(
        key => key.toLowerCase() === 'deviceid'
      );
      const hasReferenceParam = Array.from(params.keys()).some(
        key => key.toLowerCase() === 'workspaceid'
      );
      const hasSessionIdParam = Array.from(params.keys()).some(
        key => key.toLowerCase() === 'sessionid'
      );
      const hasSessionOwnerTokenParam = Array.from(params.keys()).some(
        key => key.toLowerCase() === 'sessionownertoken'
      );
      const hasAuditTokenParam = Array.from(params.keys()).some(
        key => key.toLowerCase() === 'audittoken'
      );
      if (shouldAppendAgentId && agentId && !hasAgentParam) {
        params.append('agentId', agentId);
      }
      if (deviceId && !hasDeviceParam) {
        params.append('deviceId', deviceId);
      }
      if (workspaceId && !hasReferenceParam) {
        params.append('workspaceId', workspaceId);
      }
      if (!isWorkspaceScopedRequest && sessionId && !hasSessionIdParam) {
        params.append('sessionId', sessionId);
      }
      if (!isWorkspaceScopedRequest && sessionOwnerToken && !hasSessionOwnerTokenParam) {
        params.append('sessionOwnerToken', sessionOwnerToken);
      }
      if (!isWorkspaceScopedRequest && auditToken && !hasAuditTokenParam) {
        params.append('auditToken', auditToken);
      }
      url.search = params.toString();
      return url.toString();
    } catch {
      return value;
    }
  }

  if (!isRemoteApiPath(value)) {
    return value;
  }

  const [pathPart, hashPart = ''] = value.split('#', 2);
  const [pathname, queryString = ''] = pathPart.split('?', 2);
  const updated = appendParam(
    pathname,
    queryString ? `?${queryString}` : '',
    hashPart ? `#${hashPart}` : ''
  );
  return hashPart ? `${updated}` : updated;
};

export const ensureRemoteAgentContext = (value: string): string => ensureRemoteAgentQuery(value);

const tryGetBaseOrigin = (baseUrl: string): string | null => {
  try {
    const parsed = new URL(baseUrl);
    return parsed.origin;
  } catch {
    /* ignore */
  }

  if (typeof window !== 'undefined' && typeof window.location?.origin === 'string') {
    try {
      const parsed = new URL(baseUrl, window.location.origin);
      return parsed.origin;
    } catch {
      /* ignore */
    }
  }

  return null;
};

const joinBaseWithPath = (baseUrl: string, path: string): string => {
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  if (!path || path === '/') {
    return normalizedBase || '/';
  }

  if (path.startsWith('/remote-access/')) {
    const origin = tryGetBaseOrigin(normalizedBase);
    if (origin) {
      return `${origin}${path}`;
    }
  }

  return `${normalizedBase}${path}`;
};

const getApiBaseUrlInternal = (): string => {
  const injected = getInjectedBaseUrl();
  if (injected) {
    return normalizeLoopbackBaseUrl(injected).replace(/\/$/, '');
  }
  return normalizeLoopbackBaseUrl(fallbackBaseUrl).replace(/\/$/, '');
};

const getDesktopLocalApiBaseUrlInternal = (): string => {
  const desktopDirectUrl = getDesktopDirectUrl();
  if (desktopDirectUrl) {
    try {
      return new URL(desktopDirectUrl).origin;
    } catch {
      // Ignore malformed direct URL and continue to computed fallbacks.
    }
  }

  const fallbackBaseUrl = getApiBaseUrlInternal();
  if (typeof window === 'undefined' || window.location.origin.startsWith('file://')) {
    return fallbackBaseUrl;
  }

  const rawRendererHost = window.location.hostname?.trim() || '127.0.0.1';
  const rendererHost = rawRendererHost.endsWith('.localhost') ? '127.0.0.1' : rawRendererHost;
  const apiPort = import.meta.env.VITE_API_PORT || '49117';

  if (shouldUseLocalDesktopApiForRemoteRuntimeSurface()) {
    const protocol = window.location.protocol === 'https:' ? 'https:' : 'http:';
    return `${protocol}//${rendererHost}:${apiPort}`;
  }

  try {
    const candidate = new URL(fallbackBaseUrl, window.location.origin);
    const protocol = candidate.protocol || 'http:';
    const port = candidate.port || apiPort;
    return `${protocol}//${rendererHost}:${port}`;
  } catch {
    return `http://${rendererHost}:${apiPort}`;
  }
};

const resolveDefaultPort = (): string => {
  if (typeof window !== 'undefined') {
    try {
      const candidate = getApiBaseUrlInternal();
      const url = new URL(candidate, window.location.origin);
      if (url.port) {
        return url.port;
      }
    } catch {
      /* ignore */
    }
  }
  return import.meta.env.VITE_API_PORT || '49117';
};

export const getApiBaseUrl = (): string => getApiBaseUrlInternal();

export const getDesktopLocalApiBaseUrl = (): string => getDesktopLocalApiBaseUrlInternal();

export const API_CONFIG = {
  get BASE_URL(): string {
    return getApiBaseUrlInternal();
  },
  HOST: import.meta.env.VITE_API_HOST || 'localhost',
  get PORT(): string {
    return resolveDefaultPort();
  },
} as const;

// Helper function to build API URLs
export const getApiUrl = (path: string = '') => {
  if (/^https?:\/\//i.test(path)) {
    return ensureRemoteAgentQuery(path);
  }

  const normalizedPath = normalizeRelativePath(path);
  const remoteBase = typeof window !== 'undefined' ? getRemoteRuntimeApiBase() : null;

  if (normalizedPath === '/api' || normalizedPath.startsWith('/api/')) {
    const origin =
      typeof window !== 'undefined' && typeof window.location?.origin === 'string'
        ? window.location.origin
        : getApiBaseUrlInternal();
    return ensureRemoteAgentQuery(joinBaseWithPath(origin, normalizedPath));
  }

  if (remoteBase) {
    if (remoteBase.absolute && remoteBase.origin) {
      const needsPrefix =
        remoteBase.prefixPath &&
        !normalizedPath.startsWith(remoteBase.prefixPath) &&
        !normalizedPath.startsWith('/remote-access/');
      const finalPath = ensureRemoteAgentQuery(
        needsPrefix ? `${remoteBase.prefixPath}${normalizedPath}` : normalizedPath
      );
      return `${remoteBase.origin}${finalPath}`;
    }

    if (
      remoteBase.prefixPath &&
      !normalizedPath.startsWith(remoteBase.prefixPath) &&
      !normalizedPath.startsWith('/remote-access/')
    ) {
      const prefixedPath = ensureRemoteAgentQuery(`${remoteBase.prefixPath}${normalizedPath}`);
      return joinBaseWithPath(getApiBaseUrlInternal(), prefixedPath);
    }
  }

  return ensureRemoteAgentQuery(joinBaseWithPath(getApiBaseUrlInternal(), normalizedPath));
};

export const getScopedPackageResourceUrl = (path: string, workspaceId?: string | null): string => {
  const baseUrl = getApiUrl(path);
  const normalizedReferenceId =
    typeof workspaceId === 'string' && workspaceId.trim().length > 0 ? workspaceId.trim() : null;
  if (!normalizedReferenceId || typeof window === 'undefined') {
    return baseUrl;
  }

  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  const isRemoteScopedSurface = matchRemoteRoute(pathname).matched;
  if (!isRemoteScopedSurface) {
    return baseUrl;
  }

  try {
    const url = new URL(baseUrl, window.location.origin);
    if (!url.searchParams.has('workspaceId')) {
      url.searchParams.set('workspaceId', normalizedReferenceId);
    }
    const deviceId = getRemoteDeviceId();
    if (deviceId && !url.searchParams.has('deviceId')) {
      url.searchParams.set('deviceId', deviceId);
    }
    const apiKey = getPublicRuntimeApiKey();
    if (apiKey && !url.searchParams.has('apiKey') && !url.searchParams.has('api_key')) {
      url.searchParams.set('apiKey', apiKey);
    }
    return url.toString();
  } catch {
    return baseUrl;
  }
};

export const resolveWorkspaceBrandingUrl = (
  rawUrl: string,
  workspaceId?: string | null
): string => {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return trimmed;
  }
  if (/^https?:\/\//i.test(trimmed) || !trimmed.startsWith('/')) {
    return trimmed;
  }

  const isWorkspaceBrandingPath =
    trimmed === '/api/workspace-branding' || trimmed.startsWith('/api/workspace-branding/');
  if (!isWorkspaceBrandingPath) {
    return trimmed;
  }

  const scopedPath =
    typeof window !== 'undefined' && matchRemoteRoute(window.location.pathname || '').matched
      ? `${getRemoteRuntimeApiBase()?.prefixPath ?? REMOTE_WORKSPACE_RUNTIME_API_PREFIX}${trimmed.slice('/api'.length)}`
      : trimmed;
  const resolved = getApiUrl(scopedPath);
  const normalizedWorkspaceId =
    typeof workspaceId === 'string' && workspaceId.trim().length > 0 ? workspaceId.trim() : null;

  if (!normalizedWorkspaceId || typeof window === 'undefined') {
    return resolved;
  }

  try {
    const url = new URL(resolved, window.location.origin);
    if (!url.searchParams.has('workspaceId')) {
      url.searchParams.set('workspaceId', normalizedWorkspaceId);
    }
    const deviceId = getRemoteDeviceId();
    if (deviceId && !url.searchParams.has('deviceId')) {
      url.searchParams.set('deviceId', deviceId);
    }
    return url.toString();
  } catch {
    return resolved;
  }
};

export const getDesktopLocalPackageResourceUrl = (path: string): string => {
  const normalizedPath = stripRemoteApiPrefixForLocalDesktop(path);
  if (typeof window !== 'undefined' && shouldUseLocalDesktopApiForRemoteRuntimeSurface()) {
    return joinBaseWithPath(getDesktopLocalApiBaseUrlInternal(), normalizedPath);
  }
  return joinBaseWithPath(getDesktopLocalApiBaseUrlInternal(), normalizedPath);
};
