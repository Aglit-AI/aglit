import { useCallback, useEffect } from 'react';

import { type User as UserType } from '@aglit-ai/types';
import { create } from 'zustand';

import { rawApiCall } from '@/api/desktop-api';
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
    return electronAPI?.invoke ?? null;
  }, []);

  const callAuthApi = useCallback(
    async <T>(request: { method: 'GET' | 'POST'; path: string; body?: unknown }): Promise<T> => {
      const invoke = resolveElectronInvoke();
      if (invoke) {
        return invoke('api', request) as Promise<T>;
      }
      return rawApiCall<T>(request);
    },
    [resolveElectronInvoke]
  );

  const openExternalUrl = useCallback(
    async (url: string): Promise<void> => {
      const invoke = resolveElectronInvoke();
      if (invoke) {
        await invoke('api', {
          method: 'POST',
          path: '/system/open-external',
          body: { url },
        });
        return;
      }

      if (typeof window !== 'undefined') {
        window.location.assign(url);
      }
    },
    [resolveElectronInvoke]
  );

  const pollForAuthCompletion = useCallback(() => {
    const checkForUser = async () => {
      try {
        const userResponse = await callAuthApi<{ user?: UserType | null }>({
          method: 'GET',
          path: '/oauth/user',
        });
        if (userResponse.user) {
          setUser(userResponse.user);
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
  }, [callAuthApi, setIsAuthResolved, setIsSigningIn, setUser]);

  const checkAuth = useCallback(async () => {
    try {
      const response = await callAuthApi<{ user?: UserType | null }>({
        method: 'GET',
        path: '/oauth/user',
      });
      if (response.user) {
        setUser(response.user);
      } else {
        setUser(null);
      }
    } catch {
      // User not authenticated, stay as null
      setUser(null);
    } finally {
      setIsAuthResolved(true);
    }
  }, [callAuthApi, setIsAuthResolved, setUser]);

  const signInWithProvider = useCallback(
    async (path: string, failureMessage: string) => {
      try {
        setIsSigningIn(true);

        const response = await callAuthApi<{ authUrl?: string }>({
          method: 'GET',
          path,
        });

        if (!response.authUrl) {
          throw new Error(failureMessage);
        }

        await openExternalUrl(response.authUrl);
        pollForAuthCompletion();
      } catch (error) {
        console.error(failureMessage, error);
        setIsSigningIn(false);
        throw error;
      }
    },
    [callAuthApi, openExternalUrl, pollForAuthCompletion, setIsSigningIn]
  );

  const signIn = useCallback(async () => {
    try {
      await signInWithProvider('/oauth/google/auth-url', 'Failed to get authorization URL');
    } catch (error) {
      console.error('Sign in failed:', error);
      setIsSigningIn(false);
      throw error;
    }
  }, [setIsSigningIn, signInWithProvider]);

  const signInWithApple = useCallback(async () => {
    try {
      await signInWithProvider(
        '/oauth/apple/auth-url',
        'Failed to get Apple authorization URL'
      );
    } catch (error) {
      console.error('Apple Sign in failed:', error);
      setIsSigningIn(false);
      throw error;
    }
  }, [setIsSigningIn, signInWithProvider]);

  const signInWithX = useCallback(async () => {
    try {
      await signInWithProvider('/oauth/x/auth-url', 'Failed to get X authorization URL');
    } catch (error) {
      console.error('X Sign in failed:', error);
      setIsSigningIn(false);
      throw error;
    }
  }, [setIsSigningIn, signInWithProvider]);

  const signInWithFacebook = useCallback(async () => {
    try {
      await signInWithProvider(
        '/oauth/facebook/auth-url',
        'Failed to get Facebook authorization URL'
      );
    } catch (error) {
      console.error('Facebook Sign in failed:', error);
      setIsSigningIn(false);
      throw error;
    }
  }, [setIsSigningIn, signInWithProvider]);

  const signInWithMicrosoft = useCallback(async () => {
    try {
      await signInWithProvider(
        '/oauth/microsoft/auth-url',
        'Failed to get Microsoft authorization URL'
      );
    } catch (error) {
      console.error('Microsoft Sign in failed:', error);
      setIsSigningIn(false);
      throw error;
    }
  }, [setIsSigningIn, signInWithProvider]);

  const signOut = useCallback(async () => {
    try {
      // Clear authentication via backend
      await callAuthApi({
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
    callAuthApi,
    clearActiveAccess,
    clearSelectedWorkspaceState,
    clearSubscriptionData,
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
