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

const resolvedBaseUrl =
  (typeof window !== 'undefined' && (window as any).__API_BASE_URL__) ??
  import.meta.env.VITE_API_BASE_URL ??
  resolveDefaultBaseUrl();

const resolveDefaultPort = (): string => {
  if (typeof window !== 'undefined') {
    const url = new URL(resolvedBaseUrl, window.location.origin);
    if (url.port) {
      return url.port;
    }
  }
  return import.meta.env.VITE_API_PORT || '49117';
};

export const API_CONFIG = {
  BASE_URL: resolvedBaseUrl,
  HOST: import.meta.env.VITE_API_HOST || 'localhost',
  PORT: resolveDefaultPort(),
} as const;

// Helper function to build API URLs
export const getApiUrl = (path: string = '') => {
  return `${API_CONFIG.BASE_URL}${path}`;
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
