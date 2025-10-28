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
