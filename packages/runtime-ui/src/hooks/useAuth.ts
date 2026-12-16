import {browserAccountServerOrigin,browserAccountServerHeaders,clearBrowserAccountServerSession,accountServerFetch} from '../config/browserAccountServer';
import { resolvePublicAccountOrigin } from '../config/publicAccountOrigin';
import { getPublicAppOrigin } from '../config/service-endpoints';
import { mobileNativeRuntimeBridge } from '../api/private-native-runtime';
import { customerHostBridge } from '../api/customer-host-transport';
import { setRemoteUserEmail } from '../config/api';
import { useCallback, useEffect } from 'react';

import {
  createPublicApiClient,
  type PublicApiUserResponse,
} from '@aglit-ai/public-api-client';
import {
  getLocalAppPublicOrigin,
  getProductionAppOrigin,
  isBrowserHostedAppHostname,
  isHostedEnvironmentAppHostname,
  isProductionAppHostname,
  isLocalDevHostname,
  type User as UserType,
} from '@aglit-ai/types';
import { create } from 'zustand';

import { rawApiCall } from '../api/desktop-api';
import { isBrowserHostedAppContext, isRemoteBrowserContext, isElectronDesktopContext } from '../config/app-execution-context';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';

import { useSubscriptionClear } from './useUser';
import { createAuthObserver } from './auth-observer';
import { getRemotePublicApiAuthHeaders } from '../config/api';
import { buildRemoteWorkspaceHomepageLoginUrl, normalizeUserFacingRemoteRedirectTarget } from '../utils/remoteWorkspaceAuthRedirect';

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

let lastAccountEmail: string | null = null;
const useAuthStore = create<AuthState>(set => ({
  user: null,
  isSigningIn: false,
  isAuthResolved: false,
  setUser: user =>
    set(() => {
      setRemoteUserEmail(user?.email ?? null);
      // A failed account read (for example a 401 while the phone switches employees
      // and its device session is renewed) is not an account change. Reset account
      // caches only when a different account appears; explicit sign-out resets them itself.
      const email = user?.email?.trim().toLowerCase() || null;
      if (email && lastAccountEmail && email !== lastAccountEmail) {
        useRemoteScopeStore.getState().bumpCacheEpoch();
      }
      if (email) lastAccountEmail = email;
      return { user };
    }),
  setIsSigningIn: isSigningIn => set({ isSigningIn }),
  setIsAuthResolved: isAuthResolved => set({ isAuthResolved }),
}));

/** Snapshot the authenticated account when composing a new local message.
 * This must never be used to assign authors to historical messages.
 */
export const getAuthenticatedUser = (): UserType | null => useAuthStore.getState().user;
export const useAuthenticatedUser = (): UserType | null => useAuthStore(state => state.user);

const authObserver = createAuthObserver<UserType>({
  setUser: user => useAuthStore.getState().setUser(user),
  setResolved: () => useAuthStore.getState().setIsAuthResolved(true),
  setSigningIn: value => useAuthStore.getState().setIsSigningIn(value),
  attachEvents(events) {
    if (typeof window === 'undefined') return () => {};
    const electronAPI = window.electronAPI as {
      onOAuthComplete?: (callback: () => void) => () => void;
      onOAuthError?: (callback: () => void) => () => void;
    } | undefined;
    const removeComplete = electronAPI?.onOAuthComplete?.(events.complete);
    const removeError = electronAPI?.onOAuthError?.(events.failed);
    const visible = () => { if (document.visibilityState !== 'hidden') events.refresh(); };
    window.addEventListener('aglit-account-server-authenticated', events.complete);
    window.addEventListener('aglit-account-server-changed', events.changed);
    window.addEventListener('focus', events.refresh);
    document.addEventListener('visibilitychange', visible);
    return () => {
      removeComplete?.(); removeError?.();
      window.removeEventListener('aglit-account-server-authenticated', events.complete);
      window.removeEventListener('aglit-account-server-changed', events.changed);
      window.removeEventListener('focus', events.refresh);
      document.removeEventListener('visibilitychange', visible);
    };
  },
});

type BrowserLoginProvider = 'google' | 'apple' | 'facebook' | 'x' | 'microsoft';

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

export const buildBrowserHostedLoginUrl = (
  provider: BrowserLoginProvider,
  options: { reauthenticate?: boolean } = {}
): string => {
  const current = window.location;
  const hostname = current.hostname.trim().toLowerCase();
  const usesAccountWebsite =
    isProductionAppHostname(hostname) || isHostedEnvironmentAppHostname(hostname);
  const loginUrl = usesAccountWebsite
    ? new URL(buildRemoteWorkspaceHomepageLoginUrl(current.href))
    : new URL('/', isLocalDevHostname(hostname) ? getLocalAppPublicOrigin() : getPublicAppOrigin());
  if (!usesAccountWebsite && (isRemoteBrowserContext() || customerHostBridge())) {
    loginUrl.searchParams.set('redirectTo', normalizeUserFacingRemoteRedirectTarget(current.href));
  }
  loginUrl.searchParams.set('login', '1');
  loginUrl.searchParams.set('provider', provider);
  // Sign in again even when this browser already has a session (Confirm it’s you).
  if (options.reauthenticate) loginUrl.searchParams.set('reauth', '1');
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

  useEffect(() => authObserver.subscribe(async () => {
    const response = await callAuthApi<{ user?: UserType | null }>({ method: 'GET', path: '/oauth/user' });
    return response.user ?? null;
  }), [callAuthApi]);

  const pollForAuthCompletion = useCallback(() => authObserver.poll(), []);
  const checkAuth = useCallback(() => authObserver.check(), []);

  const signInWithProvider = useCallback(
    async (provider: BrowserLoginProvider, failureMessage: string) => {
      try {
        setIsSigningIn(true);

        const nativeAccount = mobileNativeRuntimeBridge();
        if (nativeAccount) {
          if (provider === 'microsoft') throw new Error('Unsupported mobile sign-in provider');
          if (nativeAccount.signInWithProvider) await nativeAccount.signInWithProvider(provider);
          else window.location.assign('aglit-mobile://close-chat?provider=' + provider);
          return;
        }

        // Host guest views expose native controls, but account sign-in belongs
        // to the public Console rather than the guest Desktop OAuth service.
        if (typeof window !== 'undefined' &&
            (customerHostBridge() || (!isElectronDesktopContext() &&
              (isBrowserHostedAppHostname(window.location.hostname) ||
                isBrowserHostedAppContext())))) {
          await openExternalUrl(buildBrowserHostedLoginUrl(provider));
          return;
        }

        if (!window.confirm('I am at least 13, meet the local minimum age (16 where required in the EU), and have parental permission if below the age of majority. I agree to https://aglit.ai/terms/ and acknowledge https://aglit.ai/privacy/.')) return;
        const response = await callAuthApi<{ authUrl?: string }>({
          method: 'GET',
          path: `/oauth/${provider}/auth-url?signupDeclaration=age-and-terms-2026-12-14`,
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
      } finally {
        // This flag guards launching OAuth, not the external browser lifetime.
        // A closed or abandoned provider page must leave sign-in retryable.
        setIsSigningIn(false);
      }
    },
    [callAuthApi, openExternalUrl, pollForAuthCompletion, setIsSigningIn]
  );

  const signIn = useCallback(async () => {
    try {
      await signInWithProvider('google', 'Failed to get authorization URL');
    } catch (error) {
      console.error('Sign in failed:', error);
      setIsSigningIn(false);
      throw error;
    }
  }, [setIsSigningIn, signInWithProvider]);

  const signInWithApple = useCallback(async () => {
    try {
      await signInWithProvider('apple', 'Failed to get Apple authorization URL');
    } catch (error) {
      console.error('Apple Sign in failed:', error);
      setIsSigningIn(false);
      throw error;
    }
  }, [setIsSigningIn, signInWithProvider]);

  const signInWithX = useCallback(async () => {
    try {
      await signInWithProvider('x', 'Failed to get X authorization URL');
    } catch (error) {
      console.error('X Sign in failed:', error);
      setIsSigningIn(false);
      throw error;
    }
  }, [setIsSigningIn, signInWithProvider]);

  const signInWithFacebook = useCallback(async () => {
    try {
      await signInWithProvider(
        'facebook',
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
        'microsoft',
        'Failed to get Microsoft authorization URL'
      );
    } catch (error) {
      console.error('Microsoft Sign in failed:', error);
      setIsSigningIn(false);
      throw error;
    }
  }, [setIsSigningIn, signInWithProvider]);

  const signOut = useCallback(async () => {
    const resumeObservation = authObserver.pause();
    try {
      if(browserAccountServerOrigin()){try{await browserPublicApiClient().invoke('/users/me/logout',{});}finally{clearBrowserAccountServerSession();setUser(null);setIsAuthResolved(true);useRemoteScopeStore.getState().bumpCacheEpoch();clearSubscriptionData();}return;}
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


      } catch (error) {
        console.error('Sign out failed:', error);
        // Clear local state anyway
        setUser(null);
        // Clear subscription data even if backend call fails
        clearSubscriptionData();


      }
    } finally {
      resumeObservation();
    }
  }, [callAuthApi, clearSubscriptionData]);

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
