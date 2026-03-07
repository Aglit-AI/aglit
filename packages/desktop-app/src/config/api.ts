import { REMOTE_ACCESS_PREFIXES } from '@aglit-ai/types';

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

const REMOTE_USER_API_PREFIX = REMOTE_ACCESS_PREFIXES.user;

const getRemoteChatApiBase = (): RemoteChatApiBase | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const resolveBase = (): string | null => {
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
    if (chatMode === 'user') {
      return REMOTE_ACCESS_PREFIXES.user;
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

const ensureRemoteAgentQuery = (value: string): string => {
  if (typeof window === 'undefined') {
    return value;
  }
  const agentId = getRemoteAgentId();
  const deviceId = getRemoteDeviceId();
  if (!agentId && !deviceId) {
    return value;
  }

  const appendParam = (pathname: string, search: string, hash: string): string => {
    const params = new URLSearchParams(search ? search.replace(/^\?/, '') : '');
    const hasAgentParam = Array.from(params.keys()).some(key => key.toLowerCase() === 'agentid');
    const hasDeviceParam = Array.from(params.keys()).some(key => key.toLowerCase() === 'deviceid');
    if (agentId && !hasAgentParam) {
      params.append('agentId', agentId);
    }
    if (deviceId && !hasDeviceParam) {
      params.append('deviceId', deviceId);
    }
    const query = params.toString();
    return `${pathname}${query ? `?${query}` : ''}${hash}`;
  };

  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (!url.pathname.startsWith(REMOTE_USER_API_PREFIX)) {
        return value;
      }
      const params = url.searchParams;
      const hasAgentParam = Array.from(params.keys()).some(key => key.toLowerCase() === 'agentid');
      const hasDeviceParam = Array.from(params.keys()).some(
        key => key.toLowerCase() === 'deviceid'
      );
      if (agentId && !hasAgentParam) {
        params.append('agentId', agentId);
      }
      if (deviceId && !hasDeviceParam) {
        params.append('deviceId', deviceId);
      }
      url.search = params.toString();
      return url.toString();
    } catch {
      return value;
    }
  }

  if (!value.startsWith(REMOTE_USER_API_PREFIX)) {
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

export const getScopedPackageResourceUrl = (path: string, referenceId?: string | null): string => {
  const baseUrl = getApiUrl(path);
  const normalizedReferenceId =
    typeof referenceId === 'string' && referenceId.trim().length > 0 ? referenceId.trim() : null;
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
    if (!url.searchParams.has('aglitReferenceId')) {
      url.searchParams.set('aglitReferenceId', normalizedReferenceId);
    }
    return url.toString();
  } catch {
    return baseUrl;
  }
};

const BEARER_PREFIX = 'Bearer ';

const sanitizeToken = (token: unknown): string | null => {
  if (typeof token !== 'string') {
    return null;
  }
  const trimmed = token.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const readMetaContent = (name: string): string | null => {
  if (typeof document === 'undefined') {
    return null;
  }
  const element = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!element) {
    return null;
  }
  const content = element.getAttribute('content');
  if (!content) {
    return null;
  }
  const trimmed = content.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const PUBLIC_CHAT_STORAGE_KEY = 'aglit.publicChat.apiKey';
const PUBLIC_CHAT_OWNER_TOKEN_PREFIX = 'aglit.publicChat.ownerToken.';
const PUBLIC_CHAT_AUTH_SESSION_KEY = 'aglit.publicChat.authSessionId';
const REMOTE_SESSION_TOKEN_STORAGE_KEY = 'aglit.remoteSession.token';
const REMOTE_SESSION_ID_STORAGE_KEY = 'aglit.remoteSession.sessionId';
const REMOTE_SESSION_CLIENT_ID_STORAGE_KEY = 'aglit.remoteSession.clientId';
const REMOTE_USER_EMAIL_STORAGE_KEY = 'aglit.remoteUser.email';

export const setPublicChatApiKey = (apiKey: string | null | undefined): void => {
  if (typeof window === 'undefined') {
    return;
  }

  if (typeof apiKey === 'string' && apiKey.trim().length > 0) {
    const trimmed = apiKey.trim();
    (window as any).__PUBLIC_CHAT_API_KEY__ = trimmed;
    try {
      window.localStorage.setItem(PUBLIC_CHAT_STORAGE_KEY, trimmed);
    } catch (error) {
      console.warn('⚠️ Failed to persist public chat API key:', error);
    }
  } else {
    clearPublicChatApiKey();
  }
};

export const getPublicChatApiKey = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const fromWindow = sanitizeToken((window as any).__PUBLIC_CHAT_API_KEY__);
  if (fromWindow) {
    return fromWindow;
  }

  try {
    const stored = window.localStorage.getItem(PUBLIC_CHAT_STORAGE_KEY);
    if (stored && stored.trim()) {
      (window as any).__PUBLIC_CHAT_API_KEY__ = stored.trim();
      return stored.trim();
    }
  } catch (error) {
    console.warn('⚠️ Failed to read public chat API key from storage:', error);
  }

  return null;
};

export const clearPublicChatApiKey = (): void => {
  if (typeof window === 'undefined') {
    return;
  }

  delete (window as any).__PUBLIC_CHAT_API_KEY__;
  try {
    window.localStorage.removeItem(PUBLIC_CHAT_STORAGE_KEY);
  } catch (error) {
    console.warn('⚠️ Failed to clear public chat API key from storage:', error);
  }
};

export const setPublicChatAuthSessionId = (sessionId: string | null | undefined): void => {
  if (typeof window === 'undefined') {
    return;
  }

  if (typeof sessionId === 'string' && sessionId.trim().length > 0) {
    const trimmed = sessionId.trim();
    (window as any).__PUBLIC_CHAT_AUTH_SESSION_ID__ = trimmed;
    try {
      window.localStorage.setItem(PUBLIC_CHAT_AUTH_SESSION_KEY, trimmed);
    } catch (error) {
      console.warn('⚠️ Failed to persist public chat auth session ID:', error);
    }
    return;
  }

  clearPublicChatAuthSessionId();
};

export const getPublicChatAuthSessionId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const cached = sanitizeToken((window as any).__PUBLIC_CHAT_AUTH_SESSION_ID__);
  if (cached) {
    return cached;
  }

  try {
    const stored = window.localStorage.getItem(PUBLIC_CHAT_AUTH_SESSION_KEY);
    if (stored && stored.trim()) {
      (window as any).__PUBLIC_CHAT_AUTH_SESSION_ID__ = stored.trim();
      return stored.trim();
    }
  } catch (error) {
    console.warn('⚠️ Failed to read public chat auth session ID from storage:', error);
  }

  return null;
};

export const clearPublicChatAuthSessionId = (): void => {
  if (typeof window === 'undefined') {
    return;
  }

  delete (window as any).__PUBLIC_CHAT_AUTH_SESSION_ID__;
  try {
    window.localStorage.removeItem(PUBLIC_CHAT_AUTH_SESSION_KEY);
  } catch (error) {
    console.warn('⚠️ Failed to clear public chat auth session ID:', error);
  }
};

const getOwnerTokenMap = (): Record<string, string> => {
  const existing = (window as any).__PUBLIC_CHAT_OWNER_TOKENS__;
  if (existing && typeof existing === 'object') {
    return existing as Record<string, string>;
  }
  const map: Record<string, string> = {};
  (window as any).__PUBLIC_CHAT_OWNER_TOKENS__ = map;
  return map;
};

export const setPublicChatSessionOwnerToken = (
  sessionId: string,
  ownerToken: string | null | undefined
): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!trimmedSessionId) {
    return;
  }

  if (typeof ownerToken === 'string' && ownerToken.trim().length > 0) {
    const trimmedToken = ownerToken.trim();
    const map = getOwnerTokenMap();
    map[trimmedSessionId] = trimmedToken;
    try {
      window.localStorage.setItem(
        `${PUBLIC_CHAT_OWNER_TOKEN_PREFIX}${trimmedSessionId}`,
        trimmedToken
      );
    } catch (error) {
      console.warn('⚠️ Failed to persist public chat owner token:', error);
    }
    return;
  }

  clearPublicChatSessionOwnerToken(trimmedSessionId);
};

export const getPublicChatSessionOwnerToken = (sessionId: string): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!trimmedSessionId) {
    return null;
  }

  const map = getOwnerTokenMap();
  const cached = sanitizeToken(map[trimmedSessionId]);
  if (cached) {
    return cached;
  }

  try {
    const stored = window.localStorage.getItem(
      `${PUBLIC_CHAT_OWNER_TOKEN_PREFIX}${trimmedSessionId}`
    );
    if (stored && stored.trim()) {
      map[trimmedSessionId] = stored.trim();
      return stored.trim();
    }
  } catch (error) {
    console.warn('⚠️ Failed to read public chat owner token from storage:', error);
  }

  return null;
};

export const clearPublicChatSessionOwnerToken = (sessionId: string): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!trimmedSessionId) {
    return;
  }

  const map = getOwnerTokenMap();
  delete map[trimmedSessionId];
  try {
    window.localStorage.removeItem(`${PUBLIC_CHAT_OWNER_TOKEN_PREFIX}${trimmedSessionId}`);
  } catch (error) {
    console.warn('⚠️ Failed to clear public chat owner token:', error);
  }
};

/**
 * Get the OAuth access token for remote user authentication.
 * This is the same token used for Authorization headers, but returned as a raw string
 * for use cases like WebSocket query parameters where headers can't be set.
 */
export const getRemoteUserToken = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const token = sanitizeToken(
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ ?? readMetaContent('aglit-remote-user-token')
  );

  return token || null;
};

export const getRemoteUserAuthHeaders = (): Record<string, string> => {
  if (typeof window === 'undefined') {
    return {};
  }

  const token = sanitizeToken(
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ ?? readMetaContent('aglit-remote-user-token')
  );
  const hasToken = Boolean(token);

  const headers: Record<string, string> = {};

  if (token) {
    const bearerToken = token.startsWith(BEARER_PREFIX) ? token : `${BEARER_PREFIX}${token}`;
    headers.Authorization = bearerToken;
    headers['X-Aglit-Authorization'] = bearerToken;
  }

  const resolveRemoteUserEmail = (): string | null => {
    const explicit = sanitizeToken(
      (window as any).__AGLIT_REMOTE_USER_EMAIL__ ??
        readMetaContent('aglit-remote-user-email') ??
        (() => {
          try {
            return window.localStorage.getItem(REMOTE_USER_EMAIL_STORAGE_KEY);
          } catch {
            return null;
          }
        })()
    );

    if (explicit) {
      return explicit.toLowerCase();
    }

    try {
      const params = new URLSearchParams(window.location.search);
      const paramEmail =
        params.get('userEmail')?.trim() ||
        params.get('email')?.trim() ||
        params.get('remoteUserEmail')?.trim();
      if (paramEmail) {
        return paramEmail.toLowerCase();
      }
    } catch {
      // Ignore URL parsing errors
    }

    if (!hasToken) {
      const host = window.location.hostname;
      if (host === 'localhost' || host === '127.0.0.1') {
        return 'local-dev@aglit.ai';
      }
    }

    return null;
  };

  const email = resolveRemoteUserEmail();
  if (email) {
    headers['X-Aglit-User-Email'] = email;
  }

  return headers;
};

export const isRemoteUserChat = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const mode = (window as any).__CHAT_MODE__;
  return mode === 'user' || mode === 'two-factor';
};

const generateClientInstanceId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `remote-client-${Math.random().toString(36).slice(2, 12)}`;
};

export const setRemoteSessionToken = (token: string | null | undefined): void => {
  if (typeof window === 'undefined') {
    return;
  }

  if (typeof token === 'string' && token.trim().length > 0) {
    const trimmed = token.trim();
    (window as any).__AGLIT_REMOTE_SESSION_TOKEN__ = trimmed;
    try {
      window.localStorage.setItem(REMOTE_SESSION_TOKEN_STORAGE_KEY, trimmed);
    } catch (error) {
      console.warn('⚠️ Failed to persist remote session token:', error);
    }
    // Notify React Native WebView of the session token for native fetch calls
    try {
      const rn = (window as any).ReactNativeWebView;
      if (rn && typeof rn.postMessage === 'function') {
        rn.postMessage(JSON.stringify({ type: 'remoteSessionToken', token: trimmed }));
      }
    } catch {
      // Ignore - not in React Native WebView
    }
    return;
  }

  clearRemoteSessionToken();
};

export const getRemoteSessionToken = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const cached = sanitizeToken((window as any).__AGLIT_REMOTE_SESSION_TOKEN__);
  if (cached) {
    return cached;
  }

  try {
    const stored = window.localStorage.getItem(REMOTE_SESSION_TOKEN_STORAGE_KEY);
    if (stored && stored.trim()) {
      const trimmed = stored.trim();
      (window as any).__AGLIT_REMOTE_SESSION_TOKEN__ = trimmed;
      return trimmed;
    }
  } catch (error) {
    console.warn('⚠️ Failed to read remote session token from storage:', error);
  }

  // Fallback: check the aglit_remote_session cookie (set by server after 2FA)
  // This handles cases where localStorage wasn't populated but cookie exists
  if (typeof document !== 'undefined') {
    try {
      const cookies = document.cookie.split(';');
      for (const cookie of cookies) {
        const [name, ...valueParts] = cookie.trim().split('=');
        if (name === 'aglit_remote_session') {
          const value = decodeURIComponent(valueParts.join('='));
          if (value && value.trim()) {
            const trimmed = value.trim();
            // Cache it for future calls
            (window as any).__AGLIT_REMOTE_SESSION_TOKEN__ = trimmed;
            return trimmed;
          }
        }
      }
    } catch (error) {
      console.warn('⚠️ Failed to read remote session token from cookie:', error);
    }
  }

  return null;
};

/**
 * Get the OAuth access token from cookies (for WebSocket auth which can't send cookies).
 * Mobile injects this as 'aglit_access_token' cookie.
 */
export const getAccessTokenFromCookie = (): string | null => {
  if (typeof document === 'undefined') {
    return null;
  }

  try {
    const cookies = document.cookie.split(';');
    for (const cookie of cookies) {
      const [name, ...valueParts] = cookie.trim().split('=');
      if (name === 'aglit_access_token') {
        const value = valueParts.join('='); // Handle '=' in token value
        return decodeURIComponent(value) || null;
      }
    }
  } catch (error) {
    console.warn('⚠️ Failed to read access token from cookie:', error);
  }

  return null;
};

export const clearRemoteSessionToken = (): void => {
  if (typeof window === 'undefined') {
    return;
  }

  delete (window as any).__AGLIT_REMOTE_SESSION_TOKEN__;
  try {
    window.localStorage.removeItem(REMOTE_SESSION_TOKEN_STORAGE_KEY);
  } catch (error) {
    console.warn('⚠️ Failed to clear remote session token:', error);
  }
};

/**
 * Set the remote session ID (used for request signing key lookup).
 */
export const setRemoteSessionId = (sessionId: string | null | undefined): void => {
  if (typeof window === 'undefined') {
    return;
  }

  if (typeof sessionId === 'string' && sessionId.trim().length > 0) {
    const trimmed = sessionId.trim();
    (window as any).__AGLIT_REMOTE_SESSION_ID__ = trimmed;
    try {
      window.localStorage.setItem(REMOTE_SESSION_ID_STORAGE_KEY, trimmed);
    } catch (error) {
      console.warn('⚠️ Failed to persist remote session ID:', error);
    }
    return;
  }

  clearRemoteSessionId();
};

/**
 * Get the remote session ID (used for request signing key lookup).
 */
export const getRemoteSessionId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const cached = sanitizeToken((window as any).__AGLIT_REMOTE_SESSION_ID__);
  if (cached) {
    return cached;
  }

  try {
    const stored = window.localStorage.getItem(REMOTE_SESSION_ID_STORAGE_KEY);
    if (stored && stored.trim()) {
      const trimmed = stored.trim();
      (window as any).__AGLIT_REMOTE_SESSION_ID__ = trimmed;
      return trimmed;
    }
  } catch (error) {
    console.warn('⚠️ Failed to read remote session ID from storage:', error);
  }

  return null;
};

/**
 * Clear the remote session ID.
 */
export const clearRemoteSessionId = (): void => {
  if (typeof window === 'undefined') {
    return;
  }

  delete (window as any).__AGLIT_REMOTE_SESSION_ID__;
  try {
    window.localStorage.removeItem(REMOTE_SESSION_ID_STORAGE_KEY);
  } catch (error) {
    console.warn('⚠️ Failed to clear remote session ID:', error);
  }
};

export const getRemoteSessionClientId = (): string => {
  if (typeof window === 'undefined') {
    return generateClientInstanceId();
  }

  const cached = sanitizeToken((window as any).__AGLIT_REMOTE_CLIENT_ID__);
  if (cached) {
    return cached;
  }

  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(REMOTE_SESSION_CLIENT_ID_STORAGE_KEY);
  } catch (error) {
    console.warn('⚠️ Failed to read remote session client ID from storage:', error);
  }

  const normalized =
    typeof stored === 'string' && stored.trim().length > 0
      ? stored.trim()
      : generateClientInstanceId();

  (window as any).__AGLIT_REMOTE_CLIENT_ID__ = normalized;

  try {
    window.localStorage.setItem(REMOTE_SESSION_CLIENT_ID_STORAGE_KEY, normalized);
  } catch (error) {
    console.warn('⚠️ Failed to persist remote session client ID:', error);
  }

  return normalized;
};

/**
 * Store the desktop's direct URL (from x-aglit-proxied-origin header).
 * Used for WebSocket connections that can't go through the proxy worker.
 */
export const setDesktopDirectUrl = (url: string | null | undefined): void => {
  if (typeof window === 'undefined') {
    return;
  }

  if (typeof url === 'string' && url.trim().length > 0) {
    const trimmed = url.trim();
    (window as any).__AGLIT_DESKTOP_DIRECT_URL__ = trimmed;
    return;
  }

  delete (window as any).__AGLIT_DESKTOP_DIRECT_URL__;
};

/**
 * Get the desktop's direct URL for WebSocket connections.
 * This URL bypasses the Cloudflare worker proxy.
 */
export const getDesktopDirectUrl = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const cached = (window as any).__AGLIT_DESKTOP_DIRECT_URL__;
  if (typeof cached === 'string' && cached.trim().length > 0) {
    return cached.trim();
  }

  return null;
};
