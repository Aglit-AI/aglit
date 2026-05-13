import {
  getDesktopDirectUrl,
  getResolvedPublicAuthContext,
  readMetaContent,
  setStoredRemoteWorkspaceDeviceId,
} from './api-auth-storage';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import {
  REMOTE_DEVICE_PATH_PREFIX,
  isRemoteChatRoutePath,
  isRemoteDevHostLocation,
  isRemoteDeviceRoutePath,
  isRemoteBrowserRoutePath,
  matchRemoteRoute,
  type RemoteRoutePage,
} from './remote-route-paths';
import {
  buildRemoteBrowserRoutePath,
  buildWorkspaceReferenceIconPath,
  getLocalDesktopRuntimeOrigin,
  getLocalPublicApiOrigin,
  isBrowserHostedAppHostname,
} from '@aglit-ai/types';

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

const isRemoteRuntimeSurfaceRoute = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  if (
    isRemoteDevHostLocation(window.location) ||
    matchRemoteRoute(pathname).matched ||
    isRemoteBrowserRoutePath(pathname) ||
    pathname === '/remote-access' ||
    pathname.startsWith('/remote-access/') ||
    pathname.startsWith('/devices/')
  ) {
    return true;
  }

  return false;
};

const hasRemoteRuntimeContext = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  if (!isRemoteRuntimeSurfaceRoute()) {
    return false;
  }

  const remoteScope = useRemoteScopeStore.getState();
  return remoteScope.enabled && Boolean(remoteScope.workspaceId || remoteScope.apiBasePath);
};

const getInjectedBaseUrl = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const injected = (window as any).__API_BASE_URL__;
  if (typeof injected === 'string') {
    const trimmed = injected.trim();
    if (trimmed.length > 0) {
      const isRemoteRuntimeSurface = hasRemoteRuntimeContext();
      const currentOrigin = window.location?.origin?.trim() || '';
      if (!isRemoteRuntimeSurface && /^https?:\/\//i.test(trimmed)) {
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
  if (isRemoteDevHostLocation(window.location)) {
    return `${getLocalPublicApiOrigin('localhost')}${normalizedPath}`;
  }
  return `${window.location.origin}${normalizedPath}`;
};

// @ts-ignore -- Vite injects import.meta.env; ts-jest compiles to CJS in tests.
const fallbackBaseUrl = import.meta.env.VITE_API_BASE_URL ?? resolveDefaultBaseUrl();

type RemoteRuntimeApiBase = {
  absolute: boolean;
  origin?: string;
  prefixPath: string;
};

export const REMOTE_API_PREFIX = '/remote-access/api';

export const buildRemoteChatPath = (deviceId?: string | null): string => {
  const normalizedDeviceId = getPublicRemoteDeviceId(deviceId ?? null);
  if (!normalizedDeviceId) {
    return REMOTE_DEVICE_PATH_PREFIX;
  }
  return buildRemoteBrowserRoutePath('deviceChat', {
    deviceId: normalizedDeviceId,
  });
};

export const buildCanonicalRemoteDevicePath = (deviceId: string): string => {
  const normalizedDeviceId = getPublicRemoteDeviceId(deviceId);
  if (!normalizedDeviceId) {
    return REMOTE_DEVICE_PATH_PREFIX;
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
    return REMOTE_DEVICE_PATH_PREFIX;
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

export const isRemoteAccessPagePath = (pathname: string): boolean => {
  if (typeof window !== 'undefined' && isRemoteDevHostLocation(window.location)) {
    return true;
  }
  return isRemoteBrowserRoutePath(pathname);
};

export const isRemoteDevicePagePath = (pathname: string): boolean =>
  isRemoteDeviceRoutePath(pathname);

export const isRemoteAccessAuthReady = (): boolean => {
  if (typeof window === 'undefined') {
    return true;
  }

  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  const hasRemoteAccessContext = Boolean(getRemoteWorkspaceIdFromLocation());
  if (!hasRemoteAccessContext && !isRemoteAccessPagePath(pathname)) {
    return true;
  }

  return useRemoteScopeStore.getState().authReady === true;
};

export const isRemoteChatPagePath = (pathname: string): boolean => isRemoteChatRoutePath(pathname);

export const getCanonicalRemoteAccessPathname = (
  pathname: string,
  options?: {
    workspaceId?: string | null;
    deviceId?: string | null;
  }
): string => {
  const normalizedPath = pathname || '';
  const normalizedWorkspaceId = normalizeAgentId(options?.workspaceId);
  const normalizedDeviceId = normalizeDeviceId(options?.deviceId) || null;

  if (normalizedWorkspaceId && normalizedDeviceId) {
    return buildRemoteChatPath(normalizedDeviceId);
  }

  return normalizedPath;
};

export const getRemoteRouteState = (
  pathname: string
): {
  page: RemoteRoutePage;
  sessionId: string | null;
} => {
  const route = matchRemoteRoute(pathname);
  return { page: route.page, sessionId: route.sessionId };
};

export const buildRemoteAccessViewPath = (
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
    return buildRemoteChatPath(normalizedDeviceId);
  }
  if (options?.page === 'home') {
    return buildRemoteBrowserRoutePath('deviceWorkspaceHome', {
      deviceId: normalizedDeviceId,
      workspaceId: normalizedWorkspaceId,
    });
  }
  if (options?.page === 'container') {
    return buildRemoteBrowserRoutePath('deviceWorkspaceTerminal', {
      deviceId: normalizedDeviceId,
      workspaceId: normalizedWorkspaceId,
    });
  }
  if (options?.page === 'computer') {
    return buildRemoteBrowserRoutePath('deviceWorkspaceComputer', {
      deviceId: normalizedDeviceId,
      workspaceId: normalizedWorkspaceId,
    });
  }
  if (options?.page === 'terminal') {
    return buildRemoteBrowserRoutePath('deviceWorkspaceTerminal', {
      deviceId: normalizedDeviceId,
      workspaceId: normalizedWorkspaceId,
    });
  }
  if (options?.page === 'chat' && normalizeAgentId(options?.sessionId)) {
    return buildRemoteBrowserRoutePath('deviceWorkspaceChatSession', {
      deviceId: normalizedDeviceId,
      workspaceId: normalizedWorkspaceId,
      sessionId: normalizeAgentId(options?.sessionId)!,
    });
  }
  return buildRemoteBrowserRoutePath('deviceWorkspaceChat', {
    deviceId: normalizedDeviceId,
    workspaceId: normalizedWorkspaceId,
  });
};

export const getRemoteWorkspaceIdFromLocation = (): string | null => {
  return normalizeAgentId(useRemoteScopeStore.getState().workspaceId);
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
    const remoteScope = useRemoteScopeStore.getState();
    if (typeof remoteScope.apiBasePath === 'string' && remoteScope.apiBasePath.trim().length > 0) {
      return remoteScope.apiBasePath.trim();
    }
    if (
      typeof remoteScope.pageBasePath === 'string' &&
      remoteScope.pageBasePath.trim().length > 0
    ) {
      return `${remoteScope.pageBasePath.trim().replace(/\/+$/, '')}/api`;
    }
    const currentHostname = (window.location?.hostname || '').trim().toLowerCase();
    if (
      matchRemoteRoute(pathname).matched &&
      (isBrowserHostedAppHostname(currentHostname) || currentHostname.endsWith('.localhost'))
    ) {
      return REMOTE_API_PREFIX;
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
  return (
    (window as Window & { __AGLIT_LOCAL_DESKTOP_DIRECT__?: boolean })
      .__AGLIT_LOCAL_DESKTOP_DIRECT__ === true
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
  for (const prefix of [REMOTE_API_PREFIX]) {
    if (normalized.startsWith(prefix)) {
      return normalized.slice(prefix.length) || '/';
    }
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
  try {
    const params = new URLSearchParams(window.location.search);
    const queryAgentId = normalizeAgentId(params.get('agentId') ?? params.get('agent'));
    if (queryAgentId) {
      return queryAgentId;
    }
  } catch {
    /* ignore */
  }
  return normalizeAgentId(readMetaContent('aglit-remote-agent-id'));
};

export const getRemoteDeviceId = (): string | null => {
  const deviceId = normalizeDeviceId(useRemoteScopeStore.getState().deviceId);
  if (deviceId) {
    setStoredRemoteWorkspaceDeviceId(deviceId);
    return getPublicRemoteDeviceId(deviceId);
  }
  return null;
};

const getRemoteWorkspaceReferenceId = (): string | null => {
  return getRemoteWorkspaceIdFromLocation();
};

const isRemoteApiPath = (pathname: string): boolean => pathname.startsWith(REMOTE_API_PREFIX);

const isRemoteChatsCollectionPath = (pathname: string): boolean =>
  pathname === `${REMOTE_API_PREFIX}/chats`;

const hasCanonicalAgentPathScope = (pathname: string): boolean =>
  pathname.startsWith(`${REMOTE_API_PREFIX}/session-assets/`);

const isScopedRemoteApiRequest = (
  pathname: string,
  search: string,
  fallbackWorkspaceId: string | null
): boolean => {
  if (!isRemoteApiPath(pathname)) {
    return false;
  }
  if (isRemoteChatsCollectionPath(pathname)) {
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
    const isScopedRemoteRequest = isScopedRemoteApiRequest(pathname, search, workspaceId);
    const shouldKeepRequestUserScoped = isRemoteChatsCollectionPath(pathname);
    const shouldAppendAgentId =
      !shouldKeepRequestUserScoped &&
      !isScopedRemoteRequest &&
      !hasCanonicalAgentPathScope(pathname);
    const shouldAppendWorkspaceId = !shouldKeepRequestUserScoped;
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
    if (shouldAppendWorkspaceId && workspaceId && !hasReferenceParam) {
      params.append('workspaceId', workspaceId);
    }
    if (!isScopedRemoteRequest && sessionId && !hasSessionIdParam) {
      params.append('sessionId', sessionId);
    }
    if (!isScopedRemoteRequest && sessionOwnerToken && !hasSessionOwnerTokenParam) {
      params.append('sessionOwnerToken', sessionOwnerToken);
    }
    if (!isScopedRemoteRequest && auditToken && !hasAuditTokenParam) {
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
      const isScopedRemoteRequest = isScopedRemoteApiRequest(url.pathname, url.search, workspaceId);
      const shouldKeepRequestUserScoped = isRemoteChatsCollectionPath(url.pathname);
      const shouldAppendAgentId =
        !shouldKeepRequestUserScoped &&
        !isScopedRemoteRequest &&
        !hasCanonicalAgentPathScope(url.pathname);
      const shouldAppendWorkspaceId = !shouldKeepRequestUserScoped;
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
      if (shouldAppendWorkspaceId && workspaceId && !hasReferenceParam) {
        params.append('workspaceId', workspaceId);
      }
      if (!isScopedRemoteRequest && sessionId && !hasSessionIdParam) {
        params.append('sessionId', sessionId);
      }
      if (!isScopedRemoteRequest && sessionOwnerToken && !hasSessionOwnerTokenParam) {
        params.append('sessionOwnerToken', sessionOwnerToken);
      }
      if (!isScopedRemoteRequest && auditToken && !hasAuditTokenParam) {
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
  if (
    typeof window !== 'undefined' &&
    typeof window.location?.origin === 'string' &&
    !window.location.origin.startsWith('file://')
  ) {
    return normalizeLoopbackBaseUrl(window.location.origin).replace(/\/$/, '');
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
  const rendererHost =
    rawRendererHost === 'localhost' || rawRendererHost.endsWith('.localhost')
      ? '127.0.0.1'
      : rawRendererHost;
  const protocol = window.location.protocol === 'https:' ? 'https:' : 'http:';

  if (
    shouldUseLocalDesktopApiForRemoteRuntimeSurface() ||
    isRemoteDevHostLocation(window.location)
  ) {
    const runtimeOrigin = getLocalDesktopRuntimeOrigin(rendererHost);
    try {
      const parsedRuntimeOrigin = new URL(runtimeOrigin);
      return `${protocol}//${parsedRuntimeOrigin.host}`;
    } catch {
      return runtimeOrigin;
    }
  }

  try {
    const candidate = new URL(fallbackBaseUrl, window.location.origin);
    const candidateProtocol = candidate.protocol || 'http:';
    const port =
      candidate.port ||
      (() => {
        try {
          return new URL(getLocalDesktopRuntimeOrigin(rendererHost)).port || '49217';
        } catch {
          return '49217';
        }
      })();
    return `${candidateProtocol}//${rendererHost}:${port}`;
  } catch {
    try {
      const parsedRuntimeOrigin = new URL(getLocalDesktopRuntimeOrigin(rendererHost));
      return `${protocol}//${parsedRuntimeOrigin.host}`;
    } catch {
      return `http://${rendererHost}:49217`;
    }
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
  if (
    shouldUseLocalDesktopApiForRemoteRuntimeSurface() &&
    normalizedPath !== '/api' &&
    !normalizedPath.startsWith('/api/')
  ) {
    const strippedPath = stripRemoteApiPrefixForLocalDesktop(normalizedPath);
    return ensureRemoteAgentQuery(
      joinBaseWithPath(getDesktopLocalApiBaseUrlInternal(), strippedPath)
    );
  }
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

  const isRemoteScopedSurface = hasRemoteRuntimeContext();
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
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  const normalizedPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;

  const isCompanyAssetPath = normalizedPath.startsWith('/remote-access/assets/company-assets/');
  if (isCompanyAssetPath) {
    if (typeof window !== 'undefined') {
      const currentHostname = window.location?.hostname?.trim().toLowerCase() || '';
      if (currentHostname.endsWith('.localhost')) {
        return `${getLocalPublicApiOrigin('localhost')}${normalizedPath}`;
      }
    }
    return normalizedPath;
  }

  const isWorkspaceBrandingPath =
    normalizedPath === '/api/workspace-branding' ||
    normalizedPath.startsWith('/api/workspace-branding/');
  if (!isWorkspaceBrandingPath) {
    return normalizedPath;
  }

  const scopedPath =
    typeof window !== 'undefined' && hasRemoteRuntimeContext()
      ? `${getRemoteRuntimeApiBase()?.prefixPath ?? REMOTE_API_PREFIX}${normalizedPath.slice('/api'.length)}`
      : normalizedPath;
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

export const resolveWorkspaceIconUrl = (
  workspaceId?: string | null,
  companyLogoUrl?: string | null
): string | null => {
  const normalizedWorkspaceId =
    typeof workspaceId === 'string' && workspaceId.trim().length > 0 ? workspaceId.trim() : null;
  const rawLogo = typeof companyLogoUrl === 'string' ? companyLogoUrl.trim() : '';

  if (/^https?:\/\//i.test(rawLogo)) {
    return rawLogo;
  }

  if (rawLogo.startsWith('/')) {
    return resolveWorkspaceBrandingUrl(rawLogo, normalizedWorkspaceId);
  }

  if (!normalizedWorkspaceId) {
    return null;
  }

  return resolveWorkspaceBrandingUrl(
    buildWorkspaceReferenceIconPath(normalizedWorkspaceId),
    normalizedWorkspaceId
  );
};

export const getDesktopLocalPackageResourceUrl = (path: string): string => {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (typeof window !== 'undefined' && shouldUseLocalDesktopApiForRemoteRuntimeSurface()) {
    const pathForLocalDesktop = stripRemoteApiPrefixForLocalDesktop(normalizedPath);
    return joinBaseWithPath(getDesktopLocalApiBaseUrlInternal(), pathForLocalDesktop);
  }
  return joinBaseWithPath(getDesktopLocalApiBaseUrlInternal(), normalizedPath);
};
