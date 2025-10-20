import { useCallback, useEffect, useState } from 'react';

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
// Redirect URI for app.aglit.ai (port 6173 in dev)
const REDIRECT_URI = `${window.location.origin}/`;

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

/**
 * Hook for managing user authentication state in web-app
 * Uses the Cloudflare Worker public API for Google OAuth authentication
 */
export function useAuth(): UseAuthResult {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const checkAuth = useCallback(async () => {
    try {
      // Check if user is authenticated via Cloudflare Worker
      const token = readStoredAccessToken();
      if (!token) {
        setUser(null);
        setIsLoading(false);
        persistRefreshToken(null);
        persistUserEmail(null);
        return;
      }

      const response = await fetch('https://api.aglit.ai/users/me', {
        method: 'GET',
        credentials: 'include', // Include cookies
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (response.ok) {
        const data = await response.json();
        if (data.user) {
          setUser(data.user);
          persistAccessToken(token);
          persistUserEmail(data.user.email ?? null);
        } else {
          setUser(null);
          persistAccessToken(null);
          persistRefreshToken(null);
          persistUserEmail(null);
        }
      } else {
        setUser(null);
        persistAccessToken(null);
        persistRefreshToken(null);
        persistUserEmail(null);
      }
    } catch (error) {
      console.error('Auth check failed:', error);
      setUser(null);
      persistAccessToken(null);
      persistRefreshToken(null);
      persistUserEmail(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const signIn = useCallback(() => {
    // Generate Google OAuth URL
    const state = Math.random().toString(36).substring(7);
    localStorage.setItem('oauth_state', state);

    const params = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: 'openid email profile',
      state: state,
      access_type: 'offline',
      prompt: 'consent',
    });

    // Redirect to Google OAuth
    window.location.href = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }, []);

  const signOut = useCallback(async () => {
    try {
      // Clear local storage
      persistAccessToken(null);
      persistRefreshToken(null);
      persistUserEmail(null);
      localStorage.removeItem('oauth_state');
      setUser(null);
    } catch (error) {
      console.error('Sign out failed:', error);
      // Clear local state anyway
      setUser(null);
    }
  }, []);

  // Check authentication status on mount
  useEffect(() => {
    checkAuth();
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
