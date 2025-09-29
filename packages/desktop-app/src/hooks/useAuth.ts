import { useCallback, useEffect, useState } from 'react';
import { useSubscriptionClear } from './useUser';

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
  isSigningIn: boolean;
  isAuthenticated: boolean;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
  checkAuth: () => Promise<void>;
}

/**
 * Hook for managing user authentication state
 * Uses the OAuth endpoints for Google authentication
 */
export function useAuth(): UseAuthResult {
  const [user, setUser] = useState<User | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const clearSubscriptionData = useSubscriptionClear();

  const checkAuth = useCallback(async () => {
    try {
      const response = await window.electronAPI.invoke('api', {
        method: 'GET',
        path: '/oauth/user',
      });
      if (response.user) {
        setUser(response.user);
        console.log('✅ Found existing user session:', response.user.email);
      } else {
        setUser(null);
      }
    } catch (error) {
      // User not authenticated, stay as null
      setUser(null);
      console.log('🔐 No existing user session found');
    }
  }, []);

  const signIn = useCallback(async () => {
    try {
      setIsSigningIn(true);

      // Get OAuth URL
      const response = await window.electronAPI.invoke('api', {
        method: 'GET',
        path: '/oauth/google/auth-url',
      });

      if (!response.authUrl) {
        throw new Error('Failed to get authorization URL');
      }

      // Open OAuth flow in default browser
      await window.electronAPI.invoke('api', {
        method: 'POST',
        path: '/system/open-external',
        body: { url: response.authUrl }
      });

      // Poll for authentication completion
      const pollForAuthCompletion = () => {
        const checkForUser = async () => {
          try {
            const userResponse = await window.electronAPI.invoke('api', {
              method: 'GET',
              path: '/oauth/user',
            });
            if (userResponse.user) {
              const user = userResponse.user;
              console.log('✅ OAuth completed - authenticated user:', user.email);
              setUser(user);
              setIsSigningIn(false);
              return;
            }
          } catch (error) {
            console.log('🔐 No user cookie found yet, continuing to poll...');
          }

          // Continue polling every 2 seconds for up to 2 minutes
          setTimeout(checkForUser, 2000);
        };

        checkForUser();
      };

      pollForAuthCompletion();
    } catch (error) {
      console.error('Sign in failed:', error);
      setIsSigningIn(false);
      throw error;
    }
  }, []);

  const signOut = useCallback(async () => {
    try {
      // Clear authentication via backend
      await window.electronAPI.invoke('api', {
        method: 'POST',
        path: '/oauth/logout',
      });

      // Clear local state
      setUser(null);
      // Clear subscription data from localStorage
      clearSubscriptionData();
      console.log('✅ User signed out and subscription data cleared');
    } catch (error) {
      console.error('Sign out failed:', error);
      // Clear local state anyway
      setUser(null);
      // Clear subscription data even if backend call fails
      clearSubscriptionData();
    }
  }, [clearSubscriptionData]);

  // Check authentication status on mount
  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  return {
    user,
    isSigningIn,
    isAuthenticated: user !== null,
    signIn,
    signOut,
    checkAuth
  };
}