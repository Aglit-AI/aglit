import {resolvePublicAccountOrigin} from './publicAccountOrigin';
import {browserAccountServerOrigin} from './browserAccountServer';
import {
  getDesktopDirectUrl,
  getResolvedPublicAuthContext,
  readMetaContent,
} from './api-auth-storage';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import {
  REMOTE_DEVICE_PATH_PREFIX,
  isLocalDesktopRoute,
  isRemoteChatRoutePath,
  isRemoteDevHostLocation,
  isRemoteDeviceRoutePath,
  isRemoteBrowserRoutePath,
  matchRemoteRoute,
  type RemoteRoutePage,
} from './remote-route-paths';
import {
  buildRemoteBrowserRoutePath,
  buildEmployeeChatPath,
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
  if (isLocalDesktopRoute(pathname)) return false;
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

  if (hasInjectedRemoteRuntimeSurface()) {
    return true;
  }

  if (!isRemoteRuntimeSurfaceRoute()) {
    return false;
  }

  const remoteScope = useRemoteScopeStore.getState();
  return remoteScope.enabled && Boolean(remoteScope.apiBasePath);
};

const hasInjectedRemoteRuntimeSurface = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const runtime = (window as any).__REMOTE_RUNTIME__;
  if (runtime && typeof runtime === 'object') {
    const apiBasePath = typeof runtime.apiBasePath === 'string' ? runtime.apiBasePath.trim() : '';
    if (runtime.enabled === true || apiBasePath.length > 0) {
      return true;
    }
  }
  const injectedApiBasePath =
    typeof (window as any).__REMOTE_CHAT_API_BASE_PATH__ === 'string'
      ? (window as any).__REMOTE_CHAT_API_BASE_PATH__.trim()
      : '';
  if (injectedApiBasePath.length > 0) {
    return true;
  }
  return readMetaContent('aglit-app-surface') === 'remote';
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
      return trimmed;
    }
  }
  const nativeBase = (window as any).electronAPI?.runtimeApiBaseUrl;
  if (!hasRemoteRuntimeContext() && typeof nativeBase === 'string') {
    try {
      const url = new URL(nativeBase);
      if (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname) &&
          url.port && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash)
        return url.origin;
    } catch { /* Retain the existing browser-origin fallback. */ }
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

const getCurrentLoopbackPublicApiOrigin = (): string => {
  if (typeof window !== 'undefined') {
    const hostname = window.location?.hostname?.trim() || '';
    if (hostname === 'localhost' || hostname === '127.0.0.1') {
      return getLocalPublicApiOrigin(hostname);
    }
  }
  return getLocalPublicApiOrigin('localhost');
};

// Native owns the account API independently of the renderer's origin. Capture
// legacy injection before route bootstrap updates the general runtime global.
const legacyNativeApiBaseUrl = typeof window !== 'undefined' ? (window as any).__API_BASE_URL__ : null;
const configuredNativeApiOrigin = (): string | null => {
  if (typeof window === 'undefined') return null;
  const native = window as Window & { __AGLIT_MOBILE_CLIENT__?: boolean; __AGLIT_BROWSER_NATIVE_SCOPE__?: unknown; __AGLIT_MOBILE_CRYPTO_REQUEST__?: unknown; __AGLIT_NATIVE_API_BASE_URL__?: string; __API_BASE_URL__?: string };
  if (!(native.__AGLIT_MOBILE_CLIENT__ === true || native.__AGLIT_BROWSER_NATIVE_SCOPE__) ||
      typeof native.__AGLIT_MOBILE_CRYPTO_REQUEST__ !== 'function') return null;
  try {
    const selectedOrigin = resolvePublicAccountOrigin('');
    if (selectedOrigin) return selectedOrigin;
    const url = new URL(native.__AGLIT_NATIVE_API_BASE_URL__ || legacyNativeApiBaseUrl || '');
    return url.protocol === 'https:' && isBrowserHostedAppHostname(url.hostname) ? url.origin : null;
  } catch { return null; }
};

export const resolveRemoteRuntimeApiBaseUrl = (remoteRuntimeApiBasePath: string): string => {
  if (typeof window === 'undefined') {
    return remoteRuntimeApiBasePath;
  }

  const companyOrigin = browserAccountServerOrigin();
  if (companyOrigin) return companyOrigin + REMOTE_API_PREFIX;

  if (/^https?:\/\//i.test(remoteRuntimeApiBasePath)) {
    return normalizeLoopbackBaseUrl(remoteRuntimeApiBasePath);
  }

  const normalizedPath = remoteRuntimeApiBasePath.trim().replace(/\/$/, '');
  const nativeOrigin = configuredNativeApiOrigin();
  if (nativeOrigin) return nativeOrigin + normalizedPath;
  // console.aglit.app is the canonical local public-app origin. Keep scoped API requests on that
  // origin so its auth cookies and the Public API host proxy remain in the request path. Vanity
  // local development hosts still use the direct loopback Public API origin.
  if (
    isRemoteDevHostLocation(window.location) &&
    !isBrowserHostedAppHostname(window.location.hostname)
  ) {
    return `${getCurrentLoopbackPublicApiOrigin()}${normalizedPath}`;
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
  return buildRemoteBrowserRoutePath('deviceHome', {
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
  page?: 'computer' | 'terminal' | 'tasks'
): string => {
  const normalizedDeviceId = getPublicRemoteDeviceId(deviceId);
  if (!normalizedDeviceId) {
    return REMOTE_DEVICE_PATH_PREFIX;
  }
  if (page === 'computer') {
    return buildRemoteBrowserRoutePath('deviceHome', {
      deviceId: normalizedDeviceId,
    });
  }
  if (page === 'terminal') {
    return buildRemoteBrowserRoutePath('deviceHome', {
      deviceId: normalizedDeviceId,
    });
  }
  if (page === 'tasks') {
    return buildRemoteBrowserRoutePath('deviceTasks', {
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
  if (isLocalDesktopRoute(pathname)) return false;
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
  const hasRemoteAccessContext = hasInjectedRemoteRuntimeSurface();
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
  const normalizedDeviceId = normalizeDeviceId(options?.deviceId) || null;

  if (normalizedDeviceId) {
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
  options?: {
    page?: RemoteRoutePage | 'home' | 'container' | 'computer' | 'terminal' | 'chat';
    sessionId?: string | null;
    employeeId?: string | null;
  }
): string => {
  const normalizedDeviceId = getPublicRemoteDeviceId(deviceId);
  if (!normalizedDeviceId) {
    return buildRemoteChatPath(normalizedDeviceId);
  }
  if (options?.page === 'tasks') {
    return buildRemoteBrowserRoutePath('deviceTasks', {
      deviceId: normalizedDeviceId,
    });
  }
  const employeeId = options?.employeeId?.trim() ||
    (typeof window !== 'undefined' && getRemoteDeviceId() === normalizedDeviceId
      ? matchRemoteRoute(window.location.pathname).employeeId : null);
  if (employeeId) {
    return buildEmployeeChatPath(employeeId, {
      sessionId: options?.page === 'chat' ? options.sessionId : null,
      deviceId: options?.page === 'chat' ? normalizedDeviceId : null,
    });
  }
  return buildRemoteBrowserRoutePath('deviceHome', {
    deviceId: normalizedDeviceId,
  });
};

const getRemoteRuntimeApiBase = (): RemoteRuntimeApiBase | null => {
  const companyOrigin = browserAccountServerOrigin();
  if (companyOrigin && hasRemoteRuntimeContext()) return { absolute: true, origin: companyOrigin, prefixPath: REMOTE_API_PREFIX };
  if (typeof window === 'undefined') {
    return null;
  }

  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  if (
    !matchRemoteRoute(pathname).matched &&
    !isRemoteRuntimeSurfaceRoute() &&
    !hasInjectedRemoteRuntimeSurface()
  ) {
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
      (isBrowserHostedAppHostname(currentHostname) ||
        currentHostname.endsWith('.localhost') ||
        currentHostname.endsWith('.aglit.test') ||
        currentHostname.endsWith('.aglit.app'))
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

const normalizeRelativePath = (path: string): string => {
  if (!path) {
    return '';
  }
  return path.startsWith('/') ? path : `/${path}`;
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

export const getRemoteDeviceId = (): string | null => {
  if (typeof window !== 'undefined') {
    if (matchRemoteRoute(window.location.pathname).employeeId) {
      return getPublicRemoteDeviceId(useRemoteScopeStore.getState().deviceId);
    }
    const headerDeviceId = normalizeDeviceId(
      useRemoteBootstrapStore.getState().remoteHeaderSelectedDeviceId
    );
    if (headerDeviceId) {
      return getPublicRemoteDeviceId(headerDeviceId);
    }
    const routeDeviceId = normalizeDeviceId(
      matchRemoteRoute(window.location?.pathname || '').deviceId
    );
    if (routeDeviceId) {
      return getPublicRemoteDeviceId(routeDeviceId);
    }
    const injectedDeviceId = normalizeDeviceId((window as any).__AGLIT_REMOTE_DEVICE_ID__);
    if (injectedDeviceId) {
      return getPublicRemoteDeviceId(injectedDeviceId);
    }
  }
  const deviceId = normalizeDeviceId(useRemoteScopeStore.getState().deviceId);
  if (deviceId) {
    return getPublicRemoteDeviceId(deviceId);
  }
  return null;
};

const isRemoteApiPath = (pathname: string): boolean => pathname.startsWith(REMOTE_API_PREFIX);

const isRemoteChatsCollectionPath = (pathname: string): boolean =>
  pathname === `${REMOTE_API_PREFIX}/chats`;

const isScopedRemoteApiRequest = (pathname: string, _search: string): boolean => {
  if (!isRemoteApiPath(pathname)) {
    return false;
  }
  if (isRemoteChatsCollectionPath(pathname)) {
    return false;
  }
  return true;
};

const ensureRemoteAgentQuery = (value: string): string => {
  if (typeof window === 'undefined') {
    return value;
  }
  const deviceId = getRemoteDeviceId();
  const { sessionId, sessionOwnerToken, auditToken } = getResolvedPublicAuthContext();
  if (!deviceId && !sessionId && !sessionOwnerToken && !auditToken) {
    return value;
  }

  const appendParam = (pathname: string, search: string, hash: string): string => {
    if (!isRemoteApiPath(pathname)) {
      return `${pathname}${search}${hash}`;
    }
    const isScopedRemoteRequest = isScopedRemoteApiRequest(pathname, search);
    const params = new URLSearchParams(search ? search.replace(/^\?/, '') : '');
    const hasDeviceParam = Array.from(params.keys()).some(key => key.toLowerCase() === 'deviceid');
    const hasSessionIdParam = Array.from(params.keys()).some(
      key => key.toLowerCase() === 'sessionid'
    );
    const hasSessionOwnerTokenParam = Array.from(params.keys()).some(
      key => key.toLowerCase() === 'sessionownertoken'
    );
    const hasAuditTokenParam = Array.from(params.keys()).some(
      key => key.toLowerCase() === 'audittoken'
    );
    if (deviceId && !hasDeviceParam) {
      params.append('deviceId', deviceId);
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
      const isScopedRemoteRequest = isScopedRemoteApiRequest(url.pathname, url.search);
      const params = url.searchParams;
      const hasDeviceParam = Array.from(params.keys()).some(
        key => key.toLowerCase() === 'deviceid'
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
      if (deviceId && !hasDeviceParam) {
        params.append('deviceId', deviceId);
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
  const companyOrigin = browserAccountServerOrigin();
  if (companyOrigin && hasRemoteRuntimeContext()) return companyOrigin;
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
    rawRendererHost === 'localhost' ||
    rawRendererHost.endsWith('.localhost') ||
    rawRendererHost === 'aglit.test' ||
    rawRendererHost.endsWith('.aglit.test') ||
    rawRendererHost === 'aglit.app' ||
    rawRendererHost.endsWith('.aglit.app')
      ? '127.0.0.1'
      : rawRendererHost;
  const protocol = window.location.protocol === 'https:' ? 'https:' : 'http:';

  if (isRemoteDevHostLocation(window.location)) {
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
    const runtimePort = (() => {
      try {
        return new URL(getLocalDesktopRuntimeOrigin(rendererHost)).port || '49217';
      } catch {
        return '49217';
      }
    })();
    const isRendererOrigin = candidate.origin === window.location.origin;
    const port = candidate.port && !isRendererOrigin ? candidate.port : runtimePort;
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

export const getScopedPackageResourceUrl = (path: string): string => {
  const baseUrl = getApiUrl(path);
  if (typeof window === 'undefined') {
    return baseUrl;
  }

  const isRemoteScopedSurface = hasRemoteRuntimeContext();
  if (!isRemoteScopedSurface) {
    return baseUrl;
  }

  try {
    const url = new URL(baseUrl, window.location.origin);
    const deviceId = getRemoteDeviceId();
    if (deviceId && !url.searchParams.has('deviceId')) {
      url.searchParams.set('deviceId', deviceId);
    }
    return url.toString();
  } catch {
    return baseUrl;
  }
};

export const resolveWorkspaceBrandingUrl = (rawUrl: string): string => {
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
      if (
        currentHostname.endsWith('.localhost') ||
        currentHostname.endsWith('.aglit.test') ||
        currentHostname.endsWith('.aglit.app')
      ) {
        return `${window.location.origin}${normalizedPath}`;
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
  if (typeof window === 'undefined') {
    return resolved;
  }

  try {
    const url = new URL(resolved, window.location.origin);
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
  _workspaceId?: string | null,
  companyLogoUrl?: string | null
): string | null => {
  const rawLogo = typeof companyLogoUrl === 'string' ? companyLogoUrl.trim() : '';

  if (/^https?:\/\//i.test(rawLogo)) {
    return rawLogo;
  }

  if (rawLogo.startsWith('/')) {
    return resolveWorkspaceBrandingUrl(rawLogo);
  }

  return null;
};

export const getDesktopLocalPackageResourceUrl = (path: string): string => {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return joinBaseWithPath(getDesktopLocalApiBaseUrlInternal(), normalizedPath);
};
