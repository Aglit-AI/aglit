import { REMOTE_ACCESS_PREFIXES } from '@aglit-ai/types';

import { readMetaContent } from './api-auth-storage';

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
      return trimmed;
    }
  }
  return null;
};

// @ts-ignore -- Vite injects import.meta.env; ts-jest compiles to CJS in tests.
const fallbackBaseUrl = import.meta.env.VITE_API_BASE_URL ?? resolveDefaultBaseUrl();

type RemoteChatApiBase = {
  absolute: boolean;
  origin?: string;
  prefixPath: string;
};

const sanitizePathPrefix = (value: string): string => {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return '';
  }
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
};

const getRemoteChatApiBase = (): RemoteChatApiBase | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const resolveBase = (): string | null => {
    const remoteScope = (window as any).__REMOTE_CHAT_SCOPE__;
    if (remoteScope === 'workspace') {
      return REMOTE_ACCESS_PREFIXES.workspace;
    }
    const explicit = (window as any).__REMOTE_CHAT_API_BASE_PATH__;
    if (typeof explicit === 'string' && explicit.trim().length > 0) {
      return explicit.trim();
    }
    const basePath = (window as any).__REMOTE_CHAT_BASE_PATH__;
    if (typeof basePath === 'string' && basePath.trim().length > 0) {
      return `${basePath.trim().replace(/\/+$/, '')}/api`;
    }
    // Handle both public and user chat modes
    const chatMode = (window as any).__CHAT_MODE__;
    if (chatMode === 'public') {
      return REMOTE_ACCESS_PREFIXES.public;
    }
    if (chatMode === 'user' || chatMode === 'two-factor') {
      return REMOTE_ACCESS_PREFIXES.user;
    }

    const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
    if (pathname === '/remote-access/public' || pathname.startsWith('/remote-access/public/')) {
      return REMOTE_ACCESS_PREFIXES.public;
    }
    if (pathname === '/remote-access/user' || pathname.startsWith('/remote-access/user/')) {
      return REMOTE_ACCESS_PREFIXES.user;
    }
    if (
      pathname === '/remote-access/workspace' ||
      pathname.startsWith('/remote-access/workspace/')
    ) {
      return REMOTE_ACCESS_PREFIXES.workspace;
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

const getRemoteDeviceId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const queryDeviceId = normalizeDeviceId(params.get('deviceId'));
    if (queryDeviceId) {
      return queryDeviceId;
    }
  } catch {
    /* ignore */
  }
  return (
    normalizeDeviceId((window as any).__AGLIT_REMOTE_DEVICE_ID__) ||
    normalizeDeviceId(readMetaContent('aglit-remote-device-id'))
  );
};

const getRemoteWorkspaceReferenceId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const queryReferenceId = normalizeAgentId(params.get('workspaceId'));
    if (queryReferenceId) {
      return queryReferenceId;
    }
  } catch {
    /* ignore */
  }
  const injected = (window as any).__AGLIT_ACCESS__;
  if (injected && typeof injected === 'object') {
    return normalizeAgentId((injected as { workspaceId?: unknown }).workspaceId);
  }
  return null;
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
  if (!agentId && !deviceId && !workspaceId) {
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
      key => key.toLowerCase() === 'aglitreferenceid'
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
        key => key.toLowerCase() === 'aglitreferenceid'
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
    return injected.replace(/\/$/, '');
  }
  return fallbackBaseUrl.replace(/\/$/, '');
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

  if (typeof window !== 'undefined' && !(window as any).electronAPI) {
    const remoteBase = getRemoteChatApiBase();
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
  const normalizedReferenceId =
    typeof workspaceId === 'string' && workspaceId.trim().length > 0 ? workspaceId.trim() : null;
  if (!normalizedReferenceId || typeof window === 'undefined') {
    return baseUrl;
  }

  const chatMode = (window as any).__CHAT_MODE__;
  const isRemoteScopedSurface =
    chatMode === 'public' ||
    chatMode === 'user' ||
    window.location.pathname.includes('/remote-access/');
  if (!isRemoteScopedSurface) {
    return baseUrl;
  }

  try {
    const url = new URL(baseUrl, window.location.origin);
    if (!url.searchParams.has('workspaceId')) {
      url.searchParams.set('workspaceId', normalizedReferenceId);
    }
    return url.toString();
  } catch {
    return baseUrl;
  }
};
