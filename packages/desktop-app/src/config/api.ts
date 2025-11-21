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

const fallbackBaseUrl = import.meta.env.VITE_API_BASE_URL ?? resolveDefaultBaseUrl();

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
  return `${getApiBaseUrlInternal()}${path}`;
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
const REMOTE_SESSION_TOKEN_STORAGE_KEY = 'aglit.remoteSession.token';
const REMOTE_SESSION_CLIENT_ID_STORAGE_KEY = 'aglit.remoteSession.clientId';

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

export const getRemoteUserAuthHeaders = (): Record<string, string> => {
  if (typeof window === 'undefined') {
    return {};
  }

  const token = sanitizeToken(
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ ?? readMetaContent('aglit-remote-user-token')
  );
  if (!token) {
    return {};
  }

  const bearerToken = token.startsWith(BEARER_PREFIX) ? token : `${BEARER_PREFIX}${token}`;

  return {
    Authorization: bearerToken,
    'X-Aglit-Authorization': bearerToken,
  };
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
