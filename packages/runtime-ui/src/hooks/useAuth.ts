import { privateDevAccountValue } from '../../../types/src/private-dev-account';
import {browserAccountServerOrigin,browserAccountServerHeaders,clearBrowserAccountServerSession,accountServerFetch} from '../config/browserAccountServer';
import { resolvePublicAccountOrigin } from '../config/publicAccountOrigin';
import { getPublicAppOrigin } from '../config/service-endpoints';
import { mobileNativeRuntimeBridge } from '../api/private-native-runtime';
import { customerHostBridge } from '../api/customer-host-transport';
import { setRemoteUserEmail } from '../config/api';
import { useCallback, useEffect } from 'react';

import {
  createPublicApiClient,
  type PublicApiMicrosoftClientConfigResponse,
  type PublicApiUserResponse,
  type PublicApiXRequestTokenResponse,
} from '@aglit-ai/public-api-client';
import {
  getLocalAppPublicOrigin,
  getLocalOAuthCallbackOrigin,
  getProductionAppOrigin,
  isHostedEnvironmentAppHostname,
  isLocalDevHostname,
  type User as UserType,
} from '@aglit-ai/types';
import { create } from 'zustand';

import { rawApiCall } from '@/api/desktop-api';
import { isBrowserHostedAppContext, isRemoteBrowserContext, isElectronDesktopContext } from '@/config/app-execution-context';
import { useWorkspaceAccessStore } from '@/stores/workspaceAccessStore';
import { useSelectedWorkspaceStore } from '@/stores/selectedWorkspaceStore';
import { useRemoteScopeStore } from '@/stores/remoteScopeStore';

import { useSubscriptionClear } from './useUser';
import { getRemotePublicApiAuthHeaders } from '../config/api';
import { normalizeUserFacingRemoteRedirectTarget } from '../utils/remoteWorkspaceAuthRedirect';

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
  setUser: user =>
    set(current => {
      setRemoteUserEmail(user?.email ?? null);
      if (current.user?.email && current.user.email.toLowerCase() !== user?.email?.toLowerCase()) {
        useRemoteScopeStore.getState().bumpCacheEpoch();
      }
      return { user };
    }),
  setIsSigningIn: isSigningIn => set({ isSigningIn }),
  setIsAuthResolved: isAuthResolved => set({ isAuthResolved }),
}));

let authCheckScheduled = false;
let oauthListenersAttached = false;

const GOOGLE_CLIENT_ID = privateDevAccountValue('googleLoginClientId',
  import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID ||
  '457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com');
const APPLE_CLIENT_ID = privateDevAccountValue('appleClientId', import.meta.env.VITE_APPLE_CLIENT_ID || 'ai.aglit.signin');
const FACEBOOK_APP_ID =
  import.meta.env.VITE_FACEBOOK_APP_ID || import.meta.env.VITE_META_APP_ID || '1457037565868722';
const OAUTH_CALLBACK_PATH = '/oauth/callback';
const APPLE_OAUTH_CALLBACK_PATH = '/auth/apple/callback';
const OAUTH_STATE_COOKIE_NAME = 'oauth_state';
const OAUTH_STATE_TTL_SECONDS = 5 * 60;
const X_REQUEST_TOKEN_SECRET_STORAGE_KEY = 'oauth_x_request_token_secrets';
const FACEBOOK_WEB_STATE_PREFIX = 'facebook::';

const resolvePublicApiBaseUrl = (): string => {
  if (typeof window !== 'undefined' && typeof window.location?.origin === 'string') {
    return resolvePublicAccountOrigin(window.location.origin);
  }
  return getProductionAppOrigin();
};

const browserPublicApiClient = () => {
 const selected=browserAccountServerOrigin();
 return createPublicApiClient({baseUrl:resolvePublicApiBaseUrl(),credentials:selected?'omit':'include',...(selected?{fetch:accountServerFetch(selected)}:{}),resolveHeaders:()=>selected?browserAccountServerHeaders(selected):getRemotePublicApiAuthHeaders()});
};

const writeCookie = (name: string, value: string, maxAgeSeconds?: number) => {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return;
  }
  const attributes = ['path=/', 'SameSite=Lax'];
  if (typeof maxAgeSeconds === 'number') {
    attributes.push(`Max-Age=${maxAgeSeconds}`);
  }
  if (window.location.protocol === 'https:') {
    attributes.push('Secure');
  }
  document.cookie = `${name}=${encodeURIComponent(value)}; ${attributes.join('; ')}`;
};

const storeOAuthState = (state: string) => {
  writeCookie(OAUTH_STATE_COOKIE_NAME, state, OAUTH_STATE_TTL_SECONDS);
};

const readXRequestTokenSecrets = (): Record<string, string> => {
  if (typeof window === 'undefined') {
    return {};
  }

  try {
    const rawValue = window.sessionStorage.getItem(X_REQUEST_TOKEN_SECRET_STORAGE_KEY);
    if (!rawValue) {
      return {};
    }
    const parsed = JSON.parse(rawValue) as Record<string, string> | null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

const storeXRequestTokenSecret = (oauthToken: string, oauthTokenSecret: string) => {
  if (typeof window === 'undefined') {
    return;
  }
  const nextSecrets = {
    ...readXRequestTokenSecrets(),
    [oauthToken]: oauthTokenSecret,
  };
  window.sessionStorage.setItem(X_REQUEST_TOKEN_SECRET_STORAGE_KEY, JSON.stringify(nextSecrets));
};

const resolveRedirectBase = (): string => {
  const privateDevOrigin = privateDevAccountValue('appOrigin', '');
  if (privateDevOrigin) return privateDevOrigin;
  if (typeof window === 'undefined') {
    return getProductionAppOrigin();
  }

  if (isLocalDevHostname(window.location.hostname)) {
    return getLocalOAuthCallbackOrigin();
  }

  return getPublicAppOrigin();
};

const getOAuthRedirectUri = (): string => {
  const base = resolveRedirectBase();
  const normalizedBase = base.endsWith('/') ? base.slice(0, -1) : base;
  return `${normalizedBase}${OAUTH_CALLBACK_PATH}`;
};

const getAppleOAuthRedirectUri = (): string => {
  const base = resolveRedirectBase();
  const normalizedBase = base.endsWith('/') ? base.slice(0, -1) : base;
  return `${normalizedBase}${APPLE_OAUTH_CALLBACK_PATH}`;
};

const buildBrowserHostedLoginUrl = (
  provider: 'google' | 'apple' | 'facebook' | 'x' | 'microsoft'
): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const hostname = window.location.hostname.trim().toLowerCase();
  // Private environments serve the existing provider modal on this document.
  if (isHostedEnvironmentAppHostname(hostname)) return null;
  const isLocalBrowserShell = isLocalDevHostname(hostname);
  const loginBaseUrl = isLocalBrowserShell ? getLocalAppPublicOrigin() : getPublicAppOrigin();
  const loginUrl = new URL('/', loginBaseUrl);
  if (isRemoteBrowserContext() || customerHostBridge()) {
    loginUrl.searchParams.set(
      'redirectTo',
      normalizeUserFacingRemoteRedirectTarget(window.location.href)
    );
  }
  loginUrl.searchParams.set('login', '1');
  loginUrl.searchParams.set('provider', provider);
  return loginUrl.toString();
};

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
      const accountBridge=mobileNativeRuntimeBridge();
      if(request.path==='/oauth/user'&&accountBridge?.accountServer){const account=await accountBridge.accountServer({action:'get_account_server'}) as {custom?:boolean;user?:UserType|null};if(account.custom)return {user:account.user??null} as T;}
      if (browserAccountServerOrigin() || isBrowserHostedAppContext() || isRemoteBrowserContext() || customerHostBridge()) {
        if (request.path === '/oauth/user') {
          // Remote and native-host account views use the same public principal.
          // Guest SDK authorization never authenticates a cloud account.
          // Returning null here clears the account while its handshake is running.
          const remotePublicAuthHeaders = browserAccountServerOrigin()?undefined:getRemotePublicApiAuthHeaders();
          const response = (await browserPublicApiClient().invoke(
            '/users/me',
            {},
            { headers: remotePublicAuthHeaders }
          )) as PublicApiUserResponse;
          return { user: response.user ?? null } as T;
        }

        if (request.path === '/oauth/logout') {
          await browserPublicApiClient().invoke('/users/me/logout', {});
          clearBrowserAccountServerSession();
          return { success: true } as T;
        }
      }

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
      // First-factor login must not require the model-owner scope used by the
      // general p1_system URL tool. Reuse the native OAuth navigation bridge;
      // the backend still owns state, callback validation and account storage.
      const native = isElectronDesktopContext() ? window.electronAPI as {
        openExternal?: (url: string) => Promise<{ success?: boolean } | void>;
      } : undefined;
      if (native?.openExternal) {
        const result = await native.openExternal(url);
        if (result && result.success === false) throw new Error('Authentication navigation unavailable');
        return;
      }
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

  useEffect(()=>{const refresh=()=>{void checkAuth();};window.addEventListener('aglit-account-server-authenticated',refresh);window.addEventListener('aglit-account-server-changed',refresh);return()=>{window.removeEventListener('aglit-account-server-authenticated',refresh);window.removeEventListener('aglit-account-server-changed',refresh);};},[checkAuth]);

  const signInWithProvider = useCallback(
    async (path: string, failureMessage: string) => {
      try {
        setIsSigningIn(true);

        const nativeAccount = mobileNativeRuntimeBridge();
        if (nativeAccount) {
          const provider = path === '/oauth/google/auth-url' ? 'google'
            : path === '/oauth/apple/auth-url' ? 'apple'
              : path === '/oauth/facebook/auth-url' ? 'facebook'
                : path === '/oauth/x/auth-url' ? 'x' : null;
          if (!provider) throw new Error('Unsupported mobile sign-in provider');
          if (nativeAccount.signInWithProvider) await nativeAccount.signInWithProvider(provider);
          else window.location.assign('aglit-mobile://close-chat?provider=' + provider);
          setIsSigningIn(false);
          return;
        }

        if (isBrowserHostedAppContext() || customerHostBridge() ||
            (typeof window !== 'undefined' && !isElectronDesktopContext() &&
              isHostedEnvironmentAppHostname(window.location.hostname))) {
          const delegatedProvider =
            path === '/oauth/google/auth-url'
              ? 'google'
              : path === '/oauth/apple/auth-url'
                ? 'apple'
                : path === '/oauth/facebook/auth-url'
                  ? 'facebook'
                  : path === '/oauth/x/auth-url'
                    ? 'x'
                    : path === '/oauth/microsoft/auth-url'
                      ? 'microsoft'
                      : null;
          if (delegatedProvider) {
            const delegatedLoginUrl = buildBrowserHostedLoginUrl(delegatedProvider);
            if (delegatedLoginUrl) {
              await openExternalUrl(delegatedLoginUrl);
              return;
            }
          }

          if (path === '/oauth/google/auth-url') {
            const state =
              typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
                ? crypto.randomUUID()
                : Math.random().toString(36).slice(2, 15);
            storeOAuthState(state);
            const params = new URLSearchParams({
              client_id: GOOGLE_CLIENT_ID,
              redirect_uri: getOAuthRedirectUri(),
              response_type: 'code',
              scope: 'openid email profile',
              state,
              access_type: 'offline',
              prompt: 'consent',
            });
            await openExternalUrl(
              `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`
            );
            return;
          }

          if (path === '/oauth/apple/auth-url') {
            const state =
              typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
                ? `apple::${crypto.randomUUID()}`
                : `apple::${Math.random().toString(36).slice(2, 15)}`;
            storeOAuthState(state);
            const params = new URLSearchParams({
              client_id: APPLE_CLIENT_ID,
              redirect_uri: getAppleOAuthRedirectUri(),
              response_type: 'code id_token',
              scope: 'name email',
              state,
              response_mode: 'form_post',
            });
            await openExternalUrl(`https://appleid.apple.com/auth/authorize?${params.toString()}`);
            return;
          }

          if (path === '/oauth/facebook/auth-url') {
            const state =
              typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
                ? `${FACEBOOK_WEB_STATE_PREFIX}${crypto.randomUUID()}`
                : `${FACEBOOK_WEB_STATE_PREFIX}${Math.random().toString(36).slice(2, 15)}`;
            storeOAuthState(state);
            const params = new URLSearchParams({
              client_id: FACEBOOK_APP_ID,
              redirect_uri: getOAuthRedirectUri(),
              response_type: 'code',
              scope: 'email,public_profile',
              state,
            });
            await openExternalUrl(
              `https://www.facebook.com/v22.0/dialog/oauth?${params.toString()}`
            );
            return;
          }

          if (path === '/oauth/x/auth-url') {
            const data = (await browserPublicApiClient().invoke('/users/oauth/x/request-token', {
              callbackUrl: getOAuthRedirectUri(),
            })) as PublicApiXRequestTokenResponse;
            const oauthToken = data.oauthToken?.trim();
            const oauthTokenSecret = data.oauthTokenSecret?.trim();
            const authUrl = data.authUrl?.trim();
            if (!oauthToken || !oauthTokenSecret || !authUrl) {
              throw new Error('X request token response was missing required fields');
            }
            storeXRequestTokenSecret(oauthToken, oauthTokenSecret);
            await openExternalUrl(authUrl);
            return;
          }

          if (path === '/oauth/microsoft/auth-url') {
            const data = (await browserPublicApiClient().invoke(
              '/users/oauth/microsoft/client-config',
              {}
            )) as PublicApiMicrosoftClientConfigResponse;
            const redirectUri = getOAuthRedirectUri();
            const state =
              typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
                ? `microsoft::${crypto.randomUUID()}`
                : `microsoft::${Math.random().toString(36).slice(2, 15)}`;
            storeOAuthState(state);
            const tenantId = data.tenantId?.trim() || 'common';
            const params = new URLSearchParams({
              client_id: data.clientId,
              redirect_uri: redirectUri,
              response_type: 'code',
              scope: 'openid profile email offline_access User.Read',
              state,
              response_mode: 'query',
            });
            await openExternalUrl(
              `https://login.microsoftonline.com/${encodeURIComponent(
                tenantId
              )}/oauth2/v2.0/authorize?${params.toString()}`
            );
            return;
          }
        }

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
      await signInWithProvider('/oauth/apple/auth-url', 'Failed to get Apple authorization URL');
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
    if(browserAccountServerOrigin()){try{await browserPublicApiClient().invoke('/users/me/logout',{});}finally{clearBrowserAccountServerSession();setUser(null);setIsAuthResolved(true);useRemoteScopeStore.getState().bumpCacheEpoch();clearSubscriptionData();clearActiveAccess();clearSelectedWorkspaceState();}return;}
    useRemoteScopeStore.getState().bumpCacheEpoch();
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
  }, [callAuthApi, clearActiveAccess, clearSelectedWorkspaceState, clearSubscriptionData]);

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
