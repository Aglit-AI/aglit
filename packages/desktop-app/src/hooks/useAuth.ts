import { useCallback, useEffect } from 'react';

import { type User as UserType } from '@aglit-ai/types';
import { create } from 'zustand';

import { useWorkspaceAccessStore } from '@/stores/workspaceAccessStore';
import { useSelectedWorkspaceStore } from '@/stores/selectedWorkspaceStore';

import { useSubscriptionClear } from './useUser';

interface UseAuthResult {
  user: UserType | null;
  isSigningIn: boolean;
  isAuthenticated: boolean;
  isAuthResolved: boolean;
  signIn: () => Promise<void>;
  signInWithX: () => Promise<void>;
  signInWithFacebook: () => Promise<void>;
  signInWithApple: () => Promise<void>;
  signInWithMicrosoft: () => Promise<void>;
  signOut: () => Promise<void>;
  checkAuth: () => Promise<void>;
}

interface AuthState {
  user: UserType | null;
  isSigningIn: boolean;
  isAuthResolved: boolean;
  setUser: (user: UserType | null) => void;
  setIsSigningIn: (isSigningIn: boolean) => void;
  setIsAuthResolved: (isAuthResolved: boolean) => void;
}

const useAuthStore = create<AuthState>(set => ({
  user: null,
  isSigningIn: false,
  isAuthResolved: false,
  setUser: user => set({ user }),
  setIsSigningIn: isSigningIn => set({ isSigningIn }),
  setIsAuthResolved: isAuthResolved => set({ isAuthResolved }),
}));

let authCheckScheduled = false;
let oauthListenersAttached = false;

/**
 * Hook for managing user authentication state
 * Uses the OAuth endpoints for Google, Facebook, Apple, X, and Microsoft authentication.
 */
export function useAuth(): UseAuthResult {
  const user = useAuthStore(state => state.user);
  const isSigningIn = useAuthStore(state => state.isSigningIn);
  const isAuthResolved = useAuthStore(state => state.isAuthResolved);
  const setUser = useAuthStore(state => state.setUser);
  const setIsSigningIn = useAuthStore(state => state.setIsSigningIn);
  const setIsAuthResolved = useAuthStore(state => state.setIsAuthResolved);
  const clearSubscriptionData = useSubscriptionClear();
  const clearActiveAccess = useWorkspaceAccessStore(state => state.clearActiveAccess);
  const clearSelectedWorkspaceState = useSelectedWorkspaceStore(
    state => state.clearSelectedWorkspaceState
  );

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
        setUser(response.user as UserType);
      } else {
        setUser(null);
      }
    } catch {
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
              const user = userResponse.user as UserType;
              setUser(user);
              setIsAuthResolved(true);
              setIsSigningIn(false);
              return;
            }
          } catch {
            // No user cookie found yet, continuing to poll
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
              const user = userResponse.user as UserType;
              setUser(user);
              setIsAuthResolved(true);
              setIsSigningIn(false);
              return;
            }
          } catch {
            // No user found yet, continuing to poll for Apple Sign In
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

  const signInWithX = useCallback(async () => {
    try {
      setIsSigningIn(true);

      const invoke = resolveElectronInvoke();
      const response = await invoke('api', {
        method: 'GET',
        path: '/oauth/x/auth-url',
      });

      if (!response.authUrl) {
        throw new Error('Failed to get X authorization URL');
      }

      await invoke('api', {
        method: 'POST',
        path: '/system/open-external',
        body: { url: response.authUrl },
      });

      const pollForAuthCompletion = () => {
        const checkForUser = async () => {
          try {
            const pollInvoke = resolveElectronInvoke();
            const userResponse = await pollInvoke('api', {
              method: 'GET',
              path: '/oauth/user',
            });
            if (userResponse.user) {
              const user = userResponse.user as UserType;
              setUser(user);
              setIsAuthResolved(true);
              setIsSigningIn(false);
              return;
            }
          } catch {
            // No user found yet, continue polling.
          }
          setTimeout(checkForUser, 2000);
        };

        checkForUser();
      };

      pollForAuthCompletion();
    } catch (error) {
      console.error('X Sign in failed:', error);
      setIsSigningIn(false);
      throw error;
    }
  }, [resolveElectronInvoke]);

  const signInWithFacebook = useCallback(async () => {
    try {
      setIsSigningIn(true);

      const invoke = resolveElectronInvoke();
      const response = await invoke('api', {
        method: 'GET',
        path: '/oauth/facebook/auth-url',
      });

      if (!response.authUrl) {
        throw new Error('Failed to get Facebook authorization URL');
      }

      await invoke('api', {
        method: 'POST',
        path: '/system/open-external',
        body: { url: response.authUrl },
      });

      const pollForAuthCompletion = () => {
        const checkForUser = async () => {
          try {
            const pollInvoke = resolveElectronInvoke();
            const userResponse = await pollInvoke('api', {
              method: 'GET',
              path: '/oauth/user',
            });
            if (userResponse.user) {
              const user = userResponse.user as UserType;
              setUser(user);
              setIsAuthResolved(true);
              setIsSigningIn(false);
              return;
            }
          } catch {
            // No user found yet, continue polling.
          }
          setTimeout(checkForUser, 2000);
        };

        checkForUser();
      };

      pollForAuthCompletion();
    } catch (error) {
      console.error('Facebook Sign in failed:', error);
      setIsSigningIn(false);
      throw error;
    }
  }, [resolveElectronInvoke]);

  const signInWithMicrosoft = useCallback(async () => {
    try {
      setIsSigningIn(true);

      const invoke = resolveElectronInvoke();
      const response = await invoke('api', {
        method: 'GET',
        path: '/oauth/microsoft/auth-url',
      });

      if (!response.authUrl) {
        throw new Error('Failed to get Microsoft authorization URL');
      }

      await invoke('api', {
        method: 'POST',
        path: '/system/open-external',
        body: { url: response.authUrl },
      });

      const pollForAuthCompletion = () => {
        const checkForUser = async () => {
          try {
            const pollInvoke = resolveElectronInvoke();
            const userResponse = await pollInvoke('api', {
              method: 'GET',
              path: '/oauth/user',
            });
            if (userResponse.user) {
              const user = userResponse.user as UserType;
              setUser(user);
              setIsAuthResolved(true);
              setIsSigningIn(false);
              return;
            }
          } catch {
            // No user found yet, continue polling.
          }
          setTimeout(checkForUser, 2000);
        };

        checkForUser();
      };

      pollForAuthCompletion();
    } catch (error) {
      console.error('Microsoft Sign in failed:', error);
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
      clearActiveAccess();
      clearSelectedWorkspaceState();
    } catch (error) {
      console.error('Sign out failed:', error);
      // Clear local state anyway
      setUser(null);
      // Clear subscription data even if backend call fails
      clearSubscriptionData();
      clearActiveAccess();
      clearSelectedWorkspaceState();
    }
  }, [
    clearActiveAccess,
    clearSelectedWorkspaceState,
    clearSubscriptionData,
    resolveElectronInvoke,
  ]);

  // Check authentication status once on mount (deferred to not block initial render)
  useEffect(() => {
    if (authCheckScheduled) {
      return;
    }
    authCheckScheduled = true;
    const authCheckTimer = setTimeout(() => {
      void checkAuth();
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

    if (typeof window === 'undefined') {
      return;
    }

    if (oauthListenersAttached) {
      return;
    }

    if (!electronAPI?.onOAuthComplete || !electronAPI?.onOAuthError) {
      return;
    }

    oauthListenersAttached = true;
    const removeCompleteListener = electronAPI.onOAuthComplete(_data => {
      setIsSigningIn(false);
      void checkAuth(); // Refresh user data
    });

    const removeErrorListener = electronAPI.onOAuthError(data => {
      console.error('❌ OAuth error via deep link:', data.provider, data.error);
      setIsSigningIn(false);
      // Could show a toast/alert here
    });

    return () => {
      removeCompleteListener();
      removeErrorListener();
      oauthListenersAttached = false;
    };
  }, [checkAuth]);

  return {
    user,
    isSigningIn,
    isAuthenticated: user !== null,
    isAuthResolved,
    signIn,
    signInWithX,
    signInWithFacebook,
    signInWithApple,
    signInWithMicrosoft,
    signOut,
    checkAuth,
  };
}
