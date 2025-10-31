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

const fallbackBaseUrl =
  import.meta.env.VITE_API_BASE_URL ?? resolveDefaultBaseUrl();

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
