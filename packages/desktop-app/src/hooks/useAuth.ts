import { useCallback, useEffect, useState } from 'react';

import { useSubscriptionClear } from './useUser';

interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  profilePicture?: string;
  plan?: string;
}

interface UseAuthResult {
  user: User | null;
  isSigningIn: boolean;
  isAuthenticated: boolean;
  isAuthResolved: boolean;
  signIn: () => Promise<void>;
  signInWithApple: () => Promise<void>;
  signOut: () => Promise<void>;
  checkAuth: () => Promise<void>;
}

/**
 * Hook for managing user authentication state
 * Uses the OAuth endpoints for Google and Apple authentication
 */
export function useAuth(): UseAuthResult {
  const [user, setUser] = useState<User | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [isAuthResolved, setIsAuthResolved] = useState(false);
  const clearSubscriptionData = useSubscriptionClear();

  const resolveElectronInvoke = useCallback(() => {
    const electronAPI = window.electronAPI as
      | { invoke?: (channel: string, request: any) => Promise<any> }
      | undefined;
    if (!electronAPI?.invoke) {
      throw new Error('Electron IPC invoke not available in this environment');
    }
    return electronAPI.invoke;
  }, []);

  const checkAuth = useCallback(async () => {
    try {
      const invoke = resolveElectronInvoke();
      const response = await invoke('api', {
        method: 'GET',
        path: '/oauth/user',
      });
      if (response.user) {
        setUser(response.user);
      } else {
        setUser(null);
      }
    } catch (error) {
      // User not authenticated, stay as null
      setUser(null);
    } finally {
      setIsAuthResolved(true);
    }
  }, [resolveElectronInvoke]);

  const signIn = useCallback(async () => {
    try {
      setIsSigningIn(true);

      const invoke = resolveElectronInvoke();

      // Get OAuth URL
      const response = await invoke('api', {
        method: 'GET',
        path: '/oauth/google/auth-url',
      });

      if (!response.authUrl) {
        throw new Error('Failed to get authorization URL');
      }

      // Open OAuth flow in default browser
      await invoke('api', {
        method: 'POST',
        path: '/system/open-external',
        body: { url: response.authUrl },
      });

      // Poll for authentication completion
      const pollForAuthCompletion = () => {
        const checkForUser = async () => {
          try {
            const pollInvoke = resolveElectronInvoke();
            const userResponse = await pollInvoke('api', {
              method: 'GET',
              path: '/oauth/user',
            });
            if (userResponse.user) {
              const user = userResponse.user;
              console.log('✅ OAuth completed - authenticated user:', user.email);
              setUser(user);
              setIsAuthResolved(true);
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
  }, [resolveElectronInvoke]);

  const signInWithApple = useCallback(async () => {
    try {
      setIsSigningIn(true);

      const invoke = resolveElectronInvoke();

      // Get Apple OAuth URL
      const response = await invoke('api', {
        method: 'GET',
        path: '/oauth/apple/auth-url',
      });

      if (!response.authUrl) {
        throw new Error('Failed to get Apple authorization URL');
      }

      // Open Apple OAuth flow in default browser
      // The web app will handle the callback and token exchange
      await invoke('api', {
        method: 'POST',
        path: '/system/open-external',
        body: { url: response.authUrl },
      });

      // Poll for authentication completion
      // Apple Sign In goes through the web app, so we poll /oauth/user to check for the user
      const pollForAuthCompletion = () => {
        const checkForUser = async () => {
          try {
            const pollInvoke = resolveElectronInvoke();
            const userResponse = await pollInvoke('api', {
              method: 'GET',
              path: '/oauth/user',
            });
            if (userResponse.user) {
              const user = userResponse.user;
              console.log('✅ Apple OAuth completed - authenticated user:', user.email);
              setUser(user);
              setIsAuthResolved(true);
              setIsSigningIn(false);
              return;
            }
          } catch (error) {
            console.log('🍎 No user found yet, continuing to poll for Apple Sign In...');
          }

          // Continue polling every 2 seconds for up to 2 minutes
          setTimeout(checkForUser, 2000);
        };

        checkForUser();
      };

      pollForAuthCompletion();
    } catch (error) {
      console.error('Apple Sign in failed:', error);
      setIsSigningIn(false);
      throw error;
    }
  }, [resolveElectronInvoke]);

  const signOut = useCallback(async () => {
    try {
      // Clear authentication via backend
      const invoke = resolveElectronInvoke();
      await invoke('api', {
        method: 'POST',
        path: '/oauth/logout',
      });

      // Clear local state
      setUser(null);
      setIsAuthResolved(true);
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
  }, [clearSubscriptionData, resolveElectronInvoke]);

  // Check authentication status on mount (deferred to not block initial render)
  useEffect(() => {
    const authCheckTimer = setTimeout(() => {
      checkAuth();
    }, 0);

    return () => {
      clearTimeout(authCheckTimer);
    };
  }, [checkAuth]);

  // Listen for OAuth deep link callbacks (for Apple Sign In)
  useEffect(() => {
    const electronAPI = window.electronAPI as
      | {
          onOAuthComplete?: (callback: (data: { provider: string }) => void) => () => void;
          onOAuthError?: (
            callback: (data: { provider: string; error: string }) => void
          ) => () => void;
        }
      | undefined;

    if (!electronAPI?.onOAuthComplete || !electronAPI?.onOAuthError) {
      return;
    }

    const removeCompleteListener = electronAPI.onOAuthComplete(data => {
      console.log('✅ OAuth complete via deep link:', data.provider);
      setIsSigningIn(false);
      checkAuth(); // Refresh user data
    });

    const removeErrorListener = electronAPI.onOAuthError(data => {
      console.error('❌ OAuth error via deep link:', data.provider, data.error);
      setIsSigningIn(false);
      // Could show a toast/alert here
    });

    return () => {
      removeCompleteListener();
      removeErrorListener();
    };
  }, [checkAuth]);

  return {
    user,
    isSigningIn,
    isAuthenticated: user !== null,
    isAuthResolved,
    signIn,
    signInWithApple,
    signOut,
    checkAuth,
  };
}
