import {
  getDesktopDirectUrl,
  getPublicRuntimeApiKey,
  getStoredRemoteWorkspaceDeviceId,
  getResolvedPublicAuthContext,
  readMetaContent,
  setStoredRemoteWorkspaceDeviceId,
} from './api-auth-storage';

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
      const isRemoteRuntimeSurface = isRemoteRuntimeSurfacePath(pathname);
      const currentOrigin = window.location?.origin?.trim() || '';
      if (!isRemoteRuntimeSurfacePath(pathname) && /^https?:\/\//i.test(trimmed)) {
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
            return `${currentOrigin}${normalizedPath}`;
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

export type RemoteWorkspaceSurface =
  | 'new-chat'
  | 'home'
  | 'chat'
  | 'container'
  | 'computer'
  | 'terminal';

export const REMOTE_WORKSPACE_DEVICES_PATH_PREFIX = '/devices';
export const REMOTE_PUBLIC_CHATS_PATH_PREFIX = '/chats';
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
  return `${REMOTE_WORKSPACE_DEVICES_PATH_PREFIX}/${encodeRemotePathSegment(normalizedDeviceId)}`;
};

export const buildCanonicalRemoteDeviceViewPath = (
  deviceId: string,
  surface?: 'computer' | 'terminal'
): string => {
  const basePath = buildCanonicalRemoteDevicePath(deviceId);
  if (surface === 'computer') {
    return `${basePath}/computer`;
  }
  if (surface === 'terminal') {
    return `${basePath}/terminal`;
  }
  return basePath;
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
  Boolean(extractRemoteWorkspaceRouteParams(pathname));

export const isRemoteDevicePagePath = (pathname: string): boolean => {
  const segments = pathname.split('/').filter(Boolean);
  return (
    segments.length >= 3 &&
    segments[0] === 'devices' &&
    (segments[2] === 'computer' || segments[2] === 'terminal')
  );
};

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

  return (window as any).__AGLIT_WORKSPACE_AUTH_READY__ === true;
};

export const isRemotePublicChatPagePath = (pathname: string): boolean =>
  pathname === REMOTE_PUBLIC_CHATS_PATH_PREFIX ||
  pathname.startsWith(`${REMOTE_PUBLIC_CHATS_PATH_PREFIX}/`);

const isRemoteRuntimeSurfacePath = (pathname: string): boolean =>
  isRemoteWorkspacePagePath(pathname) ||
  isRemoteDevicePagePath(pathname) ||
  isRemotePublicChatPagePath(pathname);

const extractRemoteWorkspaceIdFromPathname = (pathname: string): string | null => {
  const scopedRoute = extractRemoteWorkspaceRouteParams(pathname);
  return scopedRoute?.workspaceId ?? null;
};

const extractRemoteWorkspaceRouteParams = (
  pathname: string
): {
  deviceId: string | null;
  workspaceId: string | null;
} | null => {
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length < 2 || segments[0] !== 'devices') {
    return null;
  }
  if (segments.length >= 3 && segments[2] !== 'workspaces') {
    return null;
  }

  const decodeSegment = (value: string | undefined): string | null => {
    if (!value) {
      return null;
    }
    try {
      const decoded = decodeURIComponent(value).trim();
      return decoded.length > 0 ? decoded : null;
    } catch {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
  };

  return {
    deviceId: decodeSegment(segments[1]),
    workspaceId: segments[2] === 'workspaces' ? decodeSegment(segments[3]) : null,
  };
};

const extractRemoteDeviceIdFromPathname = (pathname: string): string | null => {
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length < 2 || segments[0] !== 'devices') {
    return null;
  }

  const rawDeviceId = segments[1];
  if (!rawDeviceId) {
    return null;
  }

  try {
    const decoded = decodeURIComponent(rawDeviceId).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    const trimmed = rawDeviceId.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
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
  surface: RemoteWorkspaceSurface;
  sessionId: string | null;
} => {
  const normalizedPath = pathname || '';
  const deviceSegments = normalizedPath.split('/').filter(Boolean);
  if (deviceSegments.length >= 3 && deviceSegments[0] === 'devices') {
    if (deviceSegments[2] === 'computer') {
      return { surface: 'computer', sessionId: null };
    }
    if (deviceSegments[2] === 'terminal') {
      return { surface: 'terminal', sessionId: null };
    }
  }
  const routeParams = extractRemoteWorkspaceRouteParams(normalizedPath);
  if (routeParams) {
    const suffix = normalizedPath.split('/').filter(Boolean).slice(4).join('/');
    if (!suffix || suffix === 'chats') {
      return { surface: 'new-chat', sessionId: null };
    }
    if (suffix === 'dashboard') {
      return { surface: 'home', sessionId: null };
    }
    if (suffix === 'terminal') {
      return { surface: 'terminal', sessionId: null };
    }
    const segments = suffix.split('/').filter(Boolean);
    if (segments[0] === 'chats' && segments[1]) {
      try {
        const decoded = decodeURIComponent(segments[1]).trim();
        return {
          surface: 'chat',
          sessionId: decoded.length > 0 ? decoded : null,
        };
      } catch {
        const trimmed = segments[1].trim();
        return {
          surface: 'chat',
          sessionId: trimmed.length > 0 ? trimmed : null,
        };
      }
    }
  }

  return { surface: 'new-chat', sessionId: null };
};

export const buildCanonicalRemoteWorkspaceViewPath = (
  deviceId: string,
  workspaceId: string,
  options?: {
    surface?: RemoteWorkspaceSurface;
    sessionId?: string | null;
  }
): string => {
  const basePath = buildCanonicalRemoteWorkspacePath(deviceId, workspaceId);
  if (options?.surface === 'home') {
    return `${basePath}/dashboard`;
  }
  if (options?.surface === 'container') {
    return buildCanonicalRemoteDeviceViewPath(deviceId, 'terminal');
  }
  if (options?.surface === 'computer') {
    return buildCanonicalRemoteDeviceViewPath(deviceId, 'computer');
  }
  if (options?.surface === 'terminal') {
    return buildCanonicalRemoteDeviceViewPath(deviceId, 'terminal');
  }
  if (options?.surface === 'chat' && normalizeAgentId(options?.sessionId)) {
    return `${basePath}/chats/${encodeRemotePathSegment(normalizeAgentId(options?.sessionId)!)}`;
  }
  return `${basePath}/chats`;
};

export const getRemoteWorkspaceIdFromLocation = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  return extractRemoteWorkspaceIdFromPathname(pathname) || getInjectedRemoteWorkspaceId();
};

const getRemoteRuntimeApiBase = (): RemoteRuntimeApiBase | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  if (!isRemoteRuntimeSurfacePath(pathname)) {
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
  if (isRemoteRuntimeSurfacePath(pathname)) {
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

const stripRemoteApiPrefixForLocalDesktop = (path: string): string => {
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

const isPublicRemoteApiPath = (pathname: string): boolean => isRemoteApiPath(pathname);

const ensureRemoteAgentQuery = (value: string): string => {
  if (typeof window === 'undefined') {
    return value;
  }
  const agentId = getRemoteAgentId();
  const deviceId = getRemoteDeviceId();
  const workspaceId = getRemoteWorkspaceReferenceId();
  const { publicChatSessionId, sessionOwnerToken, auditToken } = getResolvedPublicAuthContext();
  if (
    !agentId &&
    !deviceId &&
    !workspaceId &&
    !publicChatSessionId &&
    !sessionOwnerToken &&
    !auditToken
  ) {
    return value;
  }

  const appendParam = (pathname: string, search: string, hash: string): string => {
    if (!isRemoteApiPath(pathname)) {
      return `${pathname}${search}${hash}`;
    }
    const shouldAppendAgentId = !isPublicRemoteApiPath(pathname);
    const params = new URLSearchParams(search ? search.replace(/^\?/, '') : '');
    const hasAgentParam = Array.from(params.keys()).some(key => key.toLowerCase() === 'agentid');
    const hasDeviceParam = Array.from(params.keys()).some(key => key.toLowerCase() === 'deviceid');
    const hasReferenceParam = Array.from(params.keys()).some(
      key => key.toLowerCase() === 'workspaceid'
    );
    const hasPublicChatSessionParam = Array.from(params.keys()).some(
      key =>
        key.toLowerCase() === 'publicchatsessionid' ||
        key.toLowerCase() === 'public_chat_session_id'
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
    if (isPublicRemoteApiPath(pathname) && publicChatSessionId && !hasPublicChatSessionParam) {
      params.append('publicChatSessionId', publicChatSessionId);
    }
    if (isPublicRemoteApiPath(pathname) && sessionOwnerToken && !hasSessionOwnerTokenParam) {
      params.append('sessionOwnerToken', sessionOwnerToken);
    }
    if (isPublicRemoteApiPath(pathname) && auditToken && !hasAuditTokenParam) {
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
      const shouldAppendAgentId = !isPublicRemoteApiPath(url.pathname);
      const params = url.searchParams;
      const hasAgentParam = Array.from(params.keys()).some(key => key.toLowerCase() === 'agentid');
      const hasDeviceParam = Array.from(params.keys()).some(
        key => key.toLowerCase() === 'deviceid'
      );
      const hasReferenceParam = Array.from(params.keys()).some(
        key => key.toLowerCase() === 'workspaceid'
      );
      const hasPublicChatSessionParam = Array.from(params.keys()).some(
        key =>
          key.toLowerCase() === 'publicchatsessionid' ||
          key.toLowerCase() === 'public_chat_session_id'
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
      if (
        isPublicRemoteApiPath(url.pathname) &&
        publicChatSessionId &&
        !hasPublicChatSessionParam
      ) {
        params.append('publicChatSessionId', publicChatSessionId);
      }
      if (isPublicRemoteApiPath(url.pathname) && sessionOwnerToken && !hasSessionOwnerTokenParam) {
        params.append('sessionOwnerToken', sessionOwnerToken);
      }
      if (isPublicRemoteApiPath(url.pathname) && auditToken && !hasAuditTokenParam) {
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

  try {
    const candidate = new URL(fallbackBaseUrl, window.location.origin);
    const protocol = candidate.protocol || 'http:';
    const port = candidate.port || import.meta.env.VITE_API_PORT || '49117';
    return `${protocol}//${rendererHost}:${port}`;
  } catch {
    const apiPort = import.meta.env.VITE_API_PORT || '49117';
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

  if (shouldUseLocalDesktopApiForRemoteRuntimeSurface()) {
    if (typeof window !== 'undefined' && !window.location.origin.startsWith('file://')) {
      const browserHostedPath =
        remoteBase?.prefixPath &&
        !normalizedPath.startsWith(remoteBase.prefixPath) &&
        !normalizedPath.startsWith('/remote-access/')
          ? `${remoteBase.prefixPath}${normalizedPath}`
          : normalizedPath;
      return ensureRemoteAgentQuery(joinBaseWithPath(window.location.origin, browserHostedPath));
    }
    return ensureRemoteAgentQuery(
      joinBaseWithPath(
        getDesktopLocalApiBaseUrlInternal(),
        stripRemoteApiPrefixForLocalDesktop(normalizedPath)
      )
    );
  }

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
  const isRemoteScopedSurface = isRemoteRuntimeSurfacePath(pathname);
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
    typeof window !== 'undefined' && isRemoteRuntimeSurfacePath(window.location.pathname || '')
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
    return getApiUrl(normalizedPath);
  }
  return joinBaseWithPath(getDesktopLocalApiBaseUrlInternal(), normalizedPath);
};
