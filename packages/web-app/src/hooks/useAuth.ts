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

// Google OAuth configuration
const GOOGLE_CLIENT_ID = '457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com';
// Redirect URI for app.aglit.ai (port 6173 in dev)
const REDIRECT_URI = `${window.location.origin}/`;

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
      const response = await fetch('https://api.aglit.ai/users/me', {
        method: 'GET',
        credentials: 'include', // Include cookies
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('google_access_token') || ''}`,
        },
      });

      if (response.ok) {
        const data = await response.json();
        if (data.user) {
          setUser(data.user);
        } else {
          setUser(null);
        }
      } else {
        setUser(null);
        localStorage.removeItem('google_access_token');
      }
    } catch (error) {
      console.error('Auth check failed:', error);
      setUser(null);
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
      localStorage.removeItem('google_access_token');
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
