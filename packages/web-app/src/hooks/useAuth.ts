import { useCallback, useEffect, useState } from 'react';
import { API_BASE_URL } from '../config';
import { clearAglitCookies } from '../utils/fetchWithAuth';

export interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  profilePicture?: string;
  plan?: string;
}

export interface UseAuthResult {
  user: User | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  signIn: () => void;
  signOut: () => Promise<void>;
  checkAuth: () => Promise<void>;
}

export const ACCESS_TOKEN_STORAGE_KEY = 'google_access_token';
export const ACCESS_TOKEN_EXPIRY_KEY = 'google_access_token_expires_at';
export const REFRESH_TOKEN_STORAGE_KEY = 'aglit_refresh_token';
export const USER_EMAIL_STORAGE_KEY = 'aglit_user_email';
const ACCESS_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 1 day

// Google OAuth configuration
const GOOGLE_CLIENT_ID = '457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com';
const DEFAULT_REDIRECT_BASE = 'https://app.aglit.ai';
const OAUTH_CALLBACK_PATH = '/oauth/callback';
const HOST_COOKIE_DOMAIN = '.aglit.ai';

const resolveRedirectBase = (): string => {
  if (typeof window === 'undefined') {
    return DEFAULT_REDIRECT_BASE;
  }

  if (window.location.hostname === 'localhost') {
    return 'http://localhost:6173';
  }

  return DEFAULT_REDIRECT_BASE;
};

export const getOAuthRedirectUri = (): string => {
  const base = resolveRedirectBase();
  // Ensure we do not end up with duplicated slashes
  const normalizedBase = base.endsWith('/') ? base.slice(0, -1) : base;
  return `${normalizedBase}${OAUTH_CALLBACK_PATH}`;
};

type HostSessionPayload = {
  sessionId?: string | null;
  csrfToken?: string | null;
  accessToken?: string | null;
  refreshToken?: string | null;
  accessTokenExpiresAt?: string | null;
};

export const ensureHostSessionCookies = (payload: HostSessionPayload) => {
  if (typeof window === 'undefined') {
    return;
  }

  const { hostname } = window.location;
  if (!hostname.endsWith('aglit.ai')) {
    return;
  }

  const setCookie = (name: string, value: string) => {
    const secureAttributes = `path=/; secure; SameSite=Lax; Domain=${HOST_COOKIE_DOMAIN}`;
    document.cookie = `${name}=${encodeURIComponent(value)}; ${secureAttributes}`;
  };

  if (payload.sessionId) {
    setCookie('aglit_session_id', payload.sessionId);
  }
  if (payload.csrfToken) {
    setCookie('aglit_csrf_token', payload.csrfToken);
  }
  if (payload.accessToken) {
    setCookie('aglit_access_token', payload.accessToken);
  }
  if (payload.refreshToken) {
    setCookie('aglit_refresh_token', payload.refreshToken);
  }
  if (payload.accessTokenExpiresAt) {
    setCookie('aglit_access_token_expires_at', payload.accessTokenExpiresAt);
  }
};

export const readStoredAccessToken = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const token = localStorage.getItem(ACCESS_TOKEN_STORAGE_KEY);
  if (!token) {
    return null;
  }
  const rawExpiry = localStorage.getItem(ACCESS_TOKEN_EXPIRY_KEY);
  if (!rawExpiry) {
    return token;
  }
  const expiry = Number(rawExpiry);
  if (!Number.isFinite(expiry)) {
    return token;
  }
  if (Date.now() > expiry) {
    localStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
    localStorage.removeItem(ACCESS_TOKEN_EXPIRY_KEY);
    return null;
  }
  return token;
};

export const persistAccessToken = (token: string | null) => {
  if (typeof window === 'undefined') {
    return;
  }
  if (!token) {
    localStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
    localStorage.removeItem(ACCESS_TOKEN_EXPIRY_KEY);
    return;
  }
  localStorage.setItem(ACCESS_TOKEN_STORAGE_KEY, token);
  localStorage.setItem(ACCESS_TOKEN_EXPIRY_KEY, String(Date.now() + ACCESS_TOKEN_TTL_MS));
};

export const persistRefreshToken = (token: string | null) => {
  if (typeof window === 'undefined') {
    return;
  }
  if (!token) {
    localStorage.removeItem(REFRESH_TOKEN_STORAGE_KEY);
    return;
  }
  localStorage.setItem(REFRESH_TOKEN_STORAGE_KEY, token);
};

export const persistUserEmail = (email: string | null) => {
  if (typeof window === 'undefined') {
    return;
  }
  if (!email) {
    localStorage.removeItem(USER_EMAIL_STORAGE_KEY);
    return;
  }
  localStorage.setItem(USER_EMAIL_STORAGE_KEY, email);
};

export const redirectToLogin = () => {
  if (typeof window === 'undefined') {
    return;
  }

  // Only redirect if we're on app.aglit.ai
  const hostname = window.location.hostname;
  if (hostname === 'app.aglit.ai' || hostname === 'localhost') {
    const loginUrl = hostname === 'localhost'
      ? 'http://localhost:5173'
      : 'https://aglit.ai';
    window.location.href = loginUrl;
  }
};

export function useAuth(): UseAuthResult {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const clearAuth = useCallback(() => {
    setUser(null);
    persistAccessToken(null);
    persistRefreshToken(null);
    persistUserEmail(null);
  }, []);

  const checkAuth = useCallback(async () => {
    try {
      const token = readStoredAccessToken();

      const headers: Record<string, string> = {};
      if (token && token.length > 0) {
        headers.Authorization = `Bearer ${token}`;
      }

      const response = await fetch(`${API_BASE_URL}/users/me`, {
        method: 'GET',
        credentials: 'include',
        headers,
      });

      if (response.ok) {
        const data = await response.json();
        if (data.user) {
          setUser(data.user);
          persistUserEmail(data.user.email ?? null);
          if (!token && data.accessToken) {
            persistAccessToken(data.accessToken);
          }
          return;
        }
      }

      clearAuth();
    } catch (error) {
      console.error('Auth check failed:', error);
      clearAuth();
    } finally {
      setIsLoading(false);
    }
  }, [clearAuth]);

  const signIn = useCallback(() => {
    const state = Math.random().toString(36).substring(7);
    if (typeof window !== 'undefined') {
      localStorage.setItem('oauth_state', state);
    }

    const redirectUri = getOAuthRedirectUri();

    const params = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      access_type: 'offline',
      prompt: 'consent',
    });

    window.location.href = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }, []);

  const signOut = useCallback(async () => {
    console.log('[signOut] Starting logout process...');

    // Step 1: Call the logout endpoint and wait for it to complete
    // This is critical - the server clears httpOnly cookies that we can't clear from JS
    try {
      const token = readStoredAccessToken();

      // ALWAYS call the logout API, even without a token
      // The server can identify the user via session cookies
      console.log('[signOut] Calling logout API...');
      console.log('[signOut] Access token from localStorage:', token ? 'present' : 'not found');

      // Call logout endpoint - CSRF token is automatically injected by global fetch interceptor
      const response = await fetch(`${API_BASE_URL}/users/me/logout`, {
        method: 'POST',
        credentials: 'include',
        headers: token ? {
          Authorization: `Bearer ${token}`,
        } : {},
      });

      console.log('[signOut] Logout API response:', response.status, response.statusText);

      if (!response.ok) {
        console.warn('[signOut] Logout endpoint returned non-OK status:', response.status);
        // Continue with logout even if server fails
      } else {
        console.log('[signOut] Logout API succeeded - server cleared httpOnly cookies');
      }
    } catch (error) {
      console.error('[signOut] Logout API failed:', error);
      // Continue with logout even if API fails
    }

    // Step 2: Clear local state (localStorage)
    console.log('[signOut] Clearing localStorage...');
    if (typeof window !== 'undefined') {
      localStorage.removeItem('oauth_state');
    }
    clearAuth();

    // Step 3: Try to clear non-httpOnly cookies (CSRF token, etc.)
    // Note: Session cookies are httpOnly and can only be cleared by the server
    console.log('[signOut] Clearing client-accessible cookies...');
    clearAglitCookies();

    // Step 4: Small delay to ensure everything is cleared
    console.log('[signOut] Waiting for cleanup to complete...');
    await new Promise(resolve => setTimeout(resolve, 200));

    // Step 5: Redirect to aglit.ai after logout
    console.log('[signOut] Redirecting to login page...');
    redirectToLogin();
  }, [clearAuth]);

  useEffect(() => {
    // Skip auth check if we're in the middle of an OAuth callback
    // The callback handler will call checkAuth() after setting cookies
    const urlParams = new URLSearchParams(window.location.search);
    const isOAuthCallback = urlParams.has('code') && urlParams.has('state');

    if (!isOAuthCallback) {
      checkAuth();
    }
  }, [checkAuth]);

  return {
    user,
    isLoading,
    isAuthenticated: user !== null,
    signIn,
    signOut,
    checkAuth,
  };
}
