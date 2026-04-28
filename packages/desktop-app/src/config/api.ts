import { REMOTE_ACCESS_PREFIXES } from '@aglit-ai/types';

import {
  getPublicRuntimeApiKey,
  getStoredRemoteWorkspaceDeviceId,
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
    const trimmed = normalizeLegacyWorkspaceApiPath(injected.trim());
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
          const normalizedPath = normalizeLegacyWorkspaceApiPath(url.pathname).replace(/\/+$/, '');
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

// @ts-ignore -- Vite injects import.meta.env; ts-jest compiles to CJS in tests.
const fallbackBaseUrl = import.meta.env.VITE_API_BASE_URL ?? resolveDefaultBaseUrl();

type RemoteRuntimeApiBase = {
  absolute: boolean;
  origin?: string;
  prefixPath: string;
};

export type RemoteAccessScope = 'public' | 'workspace' | 'user' | null;

export const REMOTE_WORKSPACES_PATH_PREFIX = '/workspaces';
export const REMOTE_WORKSPACE_DEVICES_PATH_PREFIX = '/devices';
export const REMOTE_PUBLIC_CHATS_PATH_PREFIX = '/chats';
export const REMOTE_DESKTOP_PATH_PREFIX = '/remote-access/user/desktop';

export const normalizeLegacyWorkspaceApiPath = (value: string): string =>
  value.replace(/\/remote-access\/workspace(?=\/|$)/g, '/remote-access/workspaces');

const sanitizePathPrefix = (value: string): string => {
  const trimmed = normalizeLegacyWorkspaceApiPath(value.trim()).replace(/\/+$/, '');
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
  pathname === '/remote-access/workspaces' ||
  pathname.startsWith('/remote-access/workspaces/') ||
  pathname === REMOTE_WORKSPACES_PATH_PREFIX ||
  pathname.startsWith(`${REMOTE_WORKSPACES_PATH_PREFIX}/`) ||
  Boolean(extractRemoteWorkspaceRouteParams(pathname)) ||
  (() => {
    if (typeof window === 'undefined') {
      return false;
    }
    const normalizedPath =
      typeof pathname === 'string' ? pathname : window.location?.pathname || '';
    if (normalizedPath !== '/' && normalizedPath !== '') {
      return false;
    }
    const scope = (window as any).__REMOTE_CHAT_SCOPE__;
    const mode = (window as any).__CHAT_MODE__;
    if (scope !== 'workspace' && mode !== 'workspace') {
      return false;
    }
    const injectedBase =
      (window as any).__REMOTE_RUNTIME_API_BASE_PATH__ ||
      (window as any).__REMOTE_CHAT_API_BASE_PATH__ ||
      (window as any).__API_BASE_URL__;
    return typeof injectedBase === 'string' && injectedBase.includes('/remote-access/workspaces');
  })();

export const isRemotePublicChatPagePath = (pathname: string): boolean =>
  pathname === REMOTE_PUBLIC_CHATS_PATH_PREFIX ||
  pathname.startsWith(`${REMOTE_PUBLIC_CHATS_PATH_PREFIX}/`);

export const isRemoteDesktopPagePath = (pathname: string): boolean =>
  pathname === REMOTE_DESKTOP_PATH_PREFIX || pathname.startsWith(`${REMOTE_DESKTOP_PATH_PREFIX}/`);

const isRemoteRuntimeSurfacePath = (pathname: string): boolean =>
  isRemoteWorkspacePagePath(pathname) ||
  isRemotePublicChatPagePath(pathname) ||
  isRemoteDesktopPagePath(pathname) ||
  pathname.startsWith('/host-remote-desktop') ||
  pathname.startsWith('/remote-access/') ||
  pathname.startsWith('/public-') ||
  /^\/agents\/[^/]+\/chats/.test(pathname);

const extractRemoteWorkspaceIdFromPathname = (pathname: string): string | null => {
  const scopedRoute = extractRemoteWorkspaceRouteParams(pathname);
  if (scopedRoute?.workspaceId) {
    return scopedRoute.workspaceId;
  }
  if (
    pathname !== REMOTE_WORKSPACES_PATH_PREFIX &&
    !pathname.startsWith(`${REMOTE_WORKSPACES_PATH_PREFIX}/`)
  ) {
    return null;
  }
  const suffix = pathname.slice(REMOTE_WORKSPACES_PATH_PREFIX.length).replace(/^\/+/, '');
  if (!suffix) {
    return null;
  }
  const workspaceId = suffix.split('/')[0]?.trim() || '';
  return workspaceId.length > 0 ? decodeURIComponent(workspaceId) : null;
};

const extractRemoteWorkspaceRouteParams = (
  pathname: string
): {
  deviceId: string | null;
  workspaceId: string | null;
} | null => {
  if (
    pathname !== REMOTE_WORKSPACE_DEVICES_PATH_PREFIX &&
    !pathname.startsWith(`${REMOTE_WORKSPACE_DEVICES_PATH_PREFIX}/`)
  ) {
    return null;
  }

  const match = pathname.match(/^\/devices\/([^/]+)\/workspaces\/([^/]+)(?:\/.*)?$/);
  if (!match) {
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
    deviceId: decodeSegment(match[1]),
    workspaceId: decodeSegment(match[2]),
  };
};

export const getRemoteWorkspaceIdFromLocation = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  try {
    const fromQuery = normalizeAgentId(
      new URLSearchParams(window.location.search).get('workspaceId')
    );
    if (fromQuery && isRemoteRuntimeSurfacePath(pathname)) {
      return fromQuery;
    }
  } catch {
    // Ignore malformed query strings.
  }

  return extractRemoteWorkspaceIdFromPathname(pathname) || getInjectedRemoteWorkspaceId();
};

export const getResolvedRemoteAccessScope = (): RemoteAccessScope => {
  if (typeof window === 'undefined') {
    return null;
  }

  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  if (!isRemoteRuntimeSurfacePath(pathname)) {
    return null;
  }

  const remoteScope = (window as any).__REMOTE_CHAT_SCOPE__;
  if (remoteScope === 'workspace' || remoteScope === 'public' || remoteScope === 'user') {
    return remoteScope;
  }

  const workspaceId = getRemoteWorkspaceIdFromLocation();
  const hasWorkspaceId = Boolean(workspaceId);

  const chatMode = (window as any).__CHAT_MODE__;
  if (chatMode === 'workspace') {
    return hasWorkspaceId ? 'workspace' : 'public';
  }
  if (chatMode === 'user' || chatMode === 'two-factor') {
    return 'user';
  }
  if (chatMode === 'public') {
    return hasWorkspaceId ? 'workspace' : 'public';
  }

  if (isRemoteWorkspacePagePath(pathname)) {
    return hasWorkspaceId ? 'workspace' : 'public';
  }
  if (pathname === '/remote-access/user' || pathname.startsWith('/remote-access/user/')) {
    return 'user';
  }
  if (isRemotePublicChatPagePath(pathname)) {
    return hasWorkspaceId ? 'workspace' : 'public';
  }

  return null;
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
      return normalizeLegacyWorkspaceApiPath(explicit.trim());
    }
    const basePath = (window as any).__REMOTE_CHAT_BASE_PATH__;
    if (typeof basePath === 'string' && basePath.trim().length > 0) {
      return `${normalizeLegacyWorkspaceApiPath(basePath.trim()).replace(/\/+$/, '')}/api`;
    }
    const scope = getResolvedRemoteAccessScope();
    if (scope) {
      return REMOTE_ACCESS_PREFIXES[scope];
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

const stripRemoteApiPrefixForLocalDesktop = (path: string): string => {
  const normalized = normalizeRelativePath(normalizeLegacyWorkspaceApiPath(path));
  return normalized.replace(/^\/remote-access\/(?:public|workspaces?|user)\/api(?=\/|$)/, '');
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
  try {
    const params = new URLSearchParams(window.location.search);
    const queryDeviceId = normalizeDeviceId(params.get('deviceId'));
    if (queryDeviceId) {
      setStoredRemoteWorkspaceDeviceId(queryDeviceId);
      return queryDeviceId;
    }
  } catch {
    /* ignore */
  }
  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  const pathDeviceId = extractRemoteWorkspaceRouteParams(pathname)?.deviceId;
  if (pathDeviceId) {
    setStoredRemoteWorkspaceDeviceId(pathDeviceId);
    return pathDeviceId;
  }
  const injectedDeviceId =
    normalizeDeviceId((window as any).__AGLIT_REMOTE_DEVICE_ID__) ||
    normalizeDeviceId(readMetaContent('aglit-remote-device-id'));
  if (injectedDeviceId) {
    setStoredRemoteWorkspaceDeviceId(injectedDeviceId);
    return injectedDeviceId;
  }
  return getStoredRemoteWorkspaceDeviceId();
};

const getRemoteWorkspaceReferenceId = (): string | null => {
  return getRemoteWorkspaceIdFromLocation();
};

const getPublicChatSessionIdFromLocation = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const value = params.get('publicChatSessionId') ?? params.get('public_chat_session_id');
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
};

const getAuditTokenFromLocation = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const value = params.get('auditToken');
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
};

const getSessionOwnerTokenFromLocation = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const value = params.get('sessionOwnerToken');
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
};

const isRemoteApiPath = (pathname: string): boolean =>
  pathname.startsWith(REMOTE_ACCESS_PREFIXES.user) ||
  pathname.startsWith(REMOTE_ACCESS_PREFIXES.public) ||
  pathname.startsWith(REMOTE_ACCESS_PREFIXES.workspace);

const isPublicRemoteApiPath = (pathname: string): boolean =>
  pathname.startsWith(REMOTE_ACCESS_PREFIXES.public) ||
  pathname.startsWith(REMOTE_ACCESS_PREFIXES.workspace);

const ensureRemoteAgentQuery = (value: string): string => {
  if (typeof window === 'undefined') {
    return value;
  }
  const agentId = getRemoteAgentId();
  const deviceId = getRemoteDeviceId();
  const workspaceId = getRemoteWorkspaceReferenceId();
  const publicChatSessionId = getPublicChatSessionIdFromLocation();
  const sessionOwnerToken = getSessionOwnerTokenFromLocation();
  const auditToken = getAuditTokenFromLocation();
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
  if (typeof window !== 'undefined' && !window.location.origin.startsWith('file://')) {
    const rendererHost = window.location.hostname?.trim() || '127.0.0.1';
    const apiPort = import.meta.env.VITE_API_PORT || '49117';
    return `http://${rendererHost}:${apiPort}`;
  }
  return getApiBaseUrlInternal();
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
    return ensureRemoteAgentQuery(normalizeLegacyWorkspaceApiPath(path));
  }

  const normalizedPath = normalizeRelativePath(normalizeLegacyWorkspaceApiPath(path));

  if (typeof window !== 'undefined') {
    const remoteBase = getRemoteRuntimeApiBase();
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
  }

  return ensureRemoteAgentQuery(joinBaseWithPath(getApiBaseUrlInternal(), normalizedPath));
};

export const getScopedPackageResourceUrl = (path: string, workspaceId?: string | null): string => {
  const baseUrl = getApiUrl(path);
  const normalizedDebugPath = normalizeRelativePath(normalizeLegacyWorkspaceApiPath(path));
  const normalizedReferenceId =
    typeof workspaceId === 'string' && workspaceId.trim().length > 0 ? workspaceId.trim() : null;
  if (!normalizedReferenceId || typeof window === 'undefined') {
    return baseUrl;
  }

  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  const isRemoteScopedSurface = isRemoteRuntimeSurfacePath(pathname);
  if (
    typeof console !== 'undefined' &&
    normalizedDebugPath.includes('/system/package-resources/references/') &&
    normalizedDebugPath.endsWith('/icon')
  ) {
    console.info('[WorkspaceIconDebug]', {
      pathname,
      chatMode: (window as any).__CHAT_MODE__ ?? null,
      remoteScope: (window as any).__REMOTE_CHAT_SCOPE__ ?? null,
      injectedApiBaseUrl: (window as any).__API_BASE_URL__ ?? null,
      remoteRuntimeApiBasePath: (window as any).__REMOTE_RUNTIME_API_BASE_PATH__ ?? null,
      remoteChatBasePath: (window as any).__REMOTE_CHAT_BASE_PATH__ ?? null,
      baseUrl,
      isRemoteScopedSurface,
    });
  }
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

export const getDesktopLocalPackageResourceUrl = (path: string): string => {
  const normalizedPath = stripRemoteApiPrefixForLocalDesktop(path);
  if (typeof window !== 'undefined') {
    const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
    if (isRemoteRuntimeSurfacePath(pathname)) {
      return getApiUrl(normalizedPath);
    }
  }
  return joinBaseWithPath(getDesktopLocalApiBaseUrlInternal(), normalizedPath);
};
