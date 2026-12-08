import type { RemoteSessionRecord } from '../../remote-access/deviceSessionSelection';
import {subscribeMobileAccountServerSession} from '../../on-device-computer/accountServer';
import { REFRESH_TOKEN_STORAGE_KEY, USER_EMAIL_STORAGE_KEY, OAUTH_PROVIDER_STORAGE_KEY, PUBLIC_SESSION_ID_STORAGE_KEY, CSRF_TOKEN_STORAGE_KEY, REMOTE_SESSION_TOKEN_STORAGE_KEY, REMOTE_SESSION_ID_STORAGE_KEY, REMOTE_SESSION_MAP_STORAGE_KEY, ACTIVE_REMOTE_DEVICE_STORAGE_KEY, SIGNING_KEYS_STORAGE_KEY, ENCRYPTION_KEYS_STORAGE_KEY, CLIENT_INSTANCE_STORAGE_KEY, X_OAUTH_REQUEST_STORAGE_KEY } from '../../config/mobileStorageKeys';
import { injectMobileWebViewBridgeRepair } from '../../utils/mobileWebViewBridgeRepair';
import { useCallback, useEffect, useRef } from 'react';
import { Alert, Platform } from 'react-native';

import { GoogleSignin } from '@react-native-google-signin/google-signin';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as SecureStore from 'expo-secure-store';
import { ACTIVE_REMOTE_CHAT_TARGET_STORAGE_KEY } from '../../config/mobileStorageKeys';

import {
  buildNativeFacebookOAuthAuthorizeUrl,
  createNativeFacebookOAuthState,
} from '../../auth/mobileOAuth';
import { classifyMobileRefreshFailure } from '../../auth/mobileRefreshFailurePolicy';
import { resolveRuntimeGoogleLoginPolicy } from '../../auth/googleLoginRuntimePolicy';
import {
  API_BASE_URL,
  APPLE_OAUTH_REDIRECT_URI,
  FACEBOOK_APP_ID,
  FACEBOOK_OAUTH_REDIRECT_URI,
  GOOGLE_LOGIN_IOS_CLIENT_ID,
  GOOGLE_LOGIN_WEB_CLIENT_ID,
  GOOGLE_OAUTH_REDIRECT_URI,
  X_OAUTH_REDIRECT_URI,
} from '../../config/mobileRuntimeConfig';
import {
  deriveAESKey,
  generateNonce,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { setMobileTelemetryAccessToken } from '../../datadog';
import { useMobileAccountDrawerStore } from '../../stores/mobile-account-drawer-store';
import { useMobileMainSectionStore } from '../../stores/mobile-main-section-store';
import { useMobileNavDrawerStore } from '../../stores/mobile-nav-drawer-store';
import { saveDevSignInIntent } from '../../auth/devSignInIntent';
import { useMobileAuthSignIn } from '../useMobileAuthSignIn';
import { useMobileBootstrapAndWebViewRuntime } from '../useMobileBootstrapAndWebViewRuntime';
import { createMobilePublicApiClient } from '../../lib/publicApiClient';


const FALLBACK_ACCESS_TOKEN_TTL_MS = 55 * 60 * 1000;
const REFRESH_MARGIN_MS = 60 * 1000;
const TRANSIENT_REFRESH_RETRY_MS = 30 * 1000;
const mobilePublicApiClient = createMobilePublicApiClient(API_BASE_URL);

export type MobileAuthRefreshResult =
  | 'refreshed'
  | 'unavailable'
  | 'invalid_credentials'
  | 'transient_failure'
  | 'superseded';

const clampExpiryToFallbackWindow = (expiresAt: number | null): number | null => {
  if (typeof expiresAt !== 'number' || Number.isNaN(expiresAt)) {
    return null;
  }
  const maxAllowed = Date.now() + FALLBACK_ACCESS_TOKEN_TTL_MS;
  return Math.min(expiresAt, maxAllowed);
};

const inferSigningAlgorithm = (
  publicKeyBase64?: string | null
): 'Ed25519' | 'RSA-SHA256' | undefined => {
  if (!publicKeyBase64) {
    return undefined;
  }
  const trimmed = publicKeyBase64.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.startsWith('MCowBQYDK2Vw')) {
    return 'Ed25519';
  }
  if (trimmed.startsWith('MIIBIjANBgkq')) {
    return 'RSA-SHA256';
  }
  return undefined;
};

const describeGoogleSignInError = (
  error: unknown
): {
  code: string;
  message: string;
  raw: string;
  isDeveloperError: boolean;
  isInternalError: boolean;
  isServiceInvalid: boolean;
} => {
  const maybeCode = (error as { code?: unknown } | null)?.code;
  const maybeMessage = (error as { message?: unknown } | null)?.message;
  const code = typeof maybeCode === 'string' ? maybeCode.trim() : '';
  const message = typeof maybeMessage === 'string' ? maybeMessage.trim() : '';
  let raw = '';
  try {
    raw = JSON.stringify(error);
  } catch {
    raw = String(error ?? '');
  }
  const normalized = `${code} ${message} ${raw}`.toUpperCase();
  return {
    code,
    message,
    raw,
    isDeveloperError:
      normalized.includes('DEVELOPER_ERROR') || normalized.includes('STATUSCODE=10'),
    isInternalError:
      normalized.includes('INTERNAL_ERROR') ||
      normalized.includes('STATUSCODE=8') ||
      code.toUpperCase().includes('INTERNAL_ERROR'),
    isServiceInvalid: normalized.includes('SERVICE_INVALID') || normalized.includes('STATUSCODE=9'),
  };
};

export function useAuthSession(props: any) {
  const {
    accessTokenRef,
    setAccessTokenVersion,
    refreshTimeoutRef,
    refreshTokenRef,
    accessExpiryRef,
    publicSessionIdRef,
    csrfTokenRef,
    cancelPendingChatSchedule,
    pendingChatTargetRef,
    refreshInFlightRef,
    setUserEmail,
    setAgentsError,
    setChatsError,
    setAgents,
    setChats,
    setTasks,
    closeChatModal,
    setInfoModal,
    setChatLandingDraft,
    setAgentsPage,
    setAuthError,
    setHasSession,
    setIsPublicLoginRequired,
    setIsRestoringSession,
    setRemoteAuthBootstrapReady,
    setIsSigningIn,
    setIsAppleAuthAvailable,
    oauthProviderRef,
    remoteSessionTokenRef,
    remoteSessionIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    sharedKeychainModule,
    beforeClearAuthState,
    buildAuthHeaders,
    fetchWithRetry,
    userEmail,
    refreshAccessTokenRef,
    mountedChatTarget,
    accessTokenVersion,
    chatWebViewRef,
    clientInstanceIdRef,
    hadValidSessionRef,
    remoteSessionByDeviceRef,
    setRemoteSessionByDevice,
    activeRemoteDeviceIdRef,
    setActiveRemoteDeviceId,
    webViewAuthVersionRef,
    webViewUserEmailRef,
    setWebViewReloadKey,
    setAppLifecycleState,
    setChatReady,
    refreshAccessTokenSafely,
    finalizeWithAuthorizationCodeRef,
    finalizeWithFacebookAuthorizationCodeRef,
    finalizeWithXOAuth1Ref,
    finalizeWithXAuthorizationCodeRef,
    pendingGoogleBrowserOAuthStateRef,
    pendingFacebookBrowserOAuthStateRef,
    pendingXOAuthRequestRef,
    logAppEvent,
  } = props;
  const setShowAccountDrawer = useMobileAccountDrawerStore(state => state.setShowAccountDrawer);
  const resetSelectedMainSection = useMobileMainSectionStore(
    state => state.resetSelectedMainSection
  );
  const setShowNavDrawer = useMobileNavDrawerStore(state => state.setShowNavDrawer);
  const webSessionSyncRequiresLoginRef = useRef(false);

  const updateAccessToken = useCallback(
    (token: string | null | undefined) => {
      const normalized = typeof token === 'string' && token.trim().length > 0 ? token.trim() : null;
      setMobileTelemetryAccessToken(normalized);
      if (accessTokenRef.current !== normalized) {
        accessTokenRef.current = normalized;
        setAccessTokenVersion((version: number) => version + 1);
      }
    },
    [setAccessTokenVersion, accessTokenRef]
  );

  const clearRefreshTimer = useCallback(() => {
    if (refreshTimeoutRef.current) {
      clearTimeout(refreshTimeoutRef.current);
      refreshTimeoutRef.current = null;
    }
  }, [refreshTimeoutRef]);

  const clearAuthState = useCallback(
    async (message?: string, options?: { explicitSignOut?: boolean }) => {
      const explicitSignOut = options?.explicitSignOut === true;
      if (explicitSignOut) saveDevSignInIntent(null);
      if (typeof beforeClearAuthState === 'function') {
        await beforeClearAuthState(explicitSignOut);
      }
      webSessionSyncRequiresLoginRef.current = true;
      refreshTokenRef.current = null;
      accessExpiryRef.current = null;
      publicSessionIdRef.current = null;
      csrfTokenRef.current = null;
      clearRefreshTimer();
      cancelPendingChatSchedule();
      pendingChatTargetRef.current = null;
      refreshInFlightRef.current = null;
      setUserEmail(null);
      setAgentsError(null);
      setChatsError(null);
      setAgents([]);
      setChats([]);
      setTasks([]);
      closeChatModal();
      setInfoModal(null);
      resetSelectedMainSection();
      setChatLandingDraft('');
      setShowNavDrawer(false);
      setShowAccountDrawer(false);
      setAgentsPage(0);
      setAuthError(message ?? null);
      setHasSession(false);
      await SecureStore.deleteItemAsync(REFRESH_TOKEN_STORAGE_KEY);
      await SecureStore.deleteItemAsync(USER_EMAIL_STORAGE_KEY);
      await SecureStore.deleteItemAsync(ACTIVE_REMOTE_CHAT_TARGET_STORAGE_KEY);
      await SecureStore.deleteItemAsync(OAUTH_PROVIDER_STORAGE_KEY);
      await SecureStore.deleteItemAsync(PUBLIC_SESSION_ID_STORAGE_KEY);
      await SecureStore.deleteItemAsync(CSRF_TOKEN_STORAGE_KEY);
      await SecureStore.deleteItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY);
      await SecureStore.deleteItemAsync(REMOTE_SESSION_ID_STORAGE_KEY);
      await SecureStore.deleteItemAsync(X_OAUTH_REQUEST_STORAGE_KEY);
      if (explicitSignOut) {
        const account = typeof userEmail === 'string' ? userEmail.trim().toLowerCase() : null;
        const retained = Object.fromEntries(
          Object.entries(remoteSessionByDeviceRef.current as Record<string, RemoteSessionRecord>)
            .filter(([, session]) => session.verifiedAccountId && session.verifiedAccountId !== account)
        );
        remoteSessionByDeviceRef.current = retained;
        setRemoteSessionByDevice(retained);
        signingKeysRef.current = null;
        encryptionKeysRef.current = null;
        await Promise.all([
          SecureStore.deleteItemAsync(SIGNING_KEYS_STORAGE_KEY),
          SecureStore.deleteItemAsync(ENCRYPTION_KEYS_STORAGE_KEY),
          SecureStore.setItemAsync(REMOTE_SESSION_MAP_STORAGE_KEY, JSON.stringify(retained)),
        ]);
      }
      oauthProviderRef.current = 'google';
      remoteSessionTokenRef.current = null;
      remoteSessionIdRef.current = null;
      derivedAesKeyRef.current = null;
      updateAccessToken(null);
    },
    [
      accessExpiryRef,
      beforeClearAuthState,
      cancelPendingChatSchedule,
      clearRefreshTimer,
      closeChatModal,
      csrfTokenRef,
      derivedAesKeyRef,
      oauthProviderRef,
      OAUTH_PROVIDER_STORAGE_KEY,
      pendingChatTargetRef,
      publicSessionIdRef,
      userEmail,
      signingKeysRef,
      encryptionKeysRef,
      remoteSessionByDeviceRef,
      setRemoteSessionByDevice,
      refreshInFlightRef,
      refreshTokenRef,
      PUBLIC_SESSION_ID_STORAGE_KEY,
      REFRESH_TOKEN_STORAGE_KEY,
      remoteSessionIdRef,
      REMOTE_SESSION_ID_STORAGE_KEY,
      remoteSessionTokenRef,
      REMOTE_SESSION_TOKEN_STORAGE_KEY,
      setAgents,
      setAgentsError,
      setAgentsPage,
      setAuthError,
      setChatLandingDraft,
      setChats,
      setChatsError,
      setHasSession,
      setInfoModal,
      setShowAccountDrawer,
      setShowNavDrawer,
      setTasks,
      setUserEmail,
      resetSelectedMainSection,
      updateAccessToken,
      USER_EMAIL_STORAGE_KEY,
      X_OAUTH_REQUEST_STORAGE_KEY,
    ]
  );

  const handleAccountDeleted = useCallback(async () => {
    console.warn('[handleAccountDeleted] Account no longer exists, logging out...');
    await clearAuthState('Your account no longer exists. Please sign in again.');
  }, [clearAuthState]);

  const applyAuthPayload = useCallback(
    async (payload: any) => {
      const hasCookieBackedSession =
        Boolean(payload?.sessionId) &&
        Boolean(
          (typeof payload?.csrfToken === 'string' && payload.csrfToken.length > 0) ||
          csrfTokenRef.current
        );

      if (payload.userEmail || payload.user?.email) {
        const email = payload.userEmail ?? payload.user?.email ?? null;
        setUserEmail(email ?? null);
        if (email) {
          await SecureStore.setItemAsync(USER_EMAIL_STORAGE_KEY, email);
        }
      }

      if (payload.refreshToken === null) {
        refreshTokenRef.current = null;
        await SecureStore.deleteItemAsync(REFRESH_TOKEN_STORAGE_KEY);
      } else if (typeof payload.refreshToken === 'string' && payload.refreshToken.length > 0) {
        refreshTokenRef.current = payload.refreshToken;
        await SecureStore.setItemAsync(REFRESH_TOKEN_STORAGE_KEY, payload.refreshToken);
      }

      if (!hasCookieBackedSession && payload.refreshToken === null) {
        setHasSession(false);
      }

      if (payload.sessionId === null) {
        publicSessionIdRef.current = null;
        csrfTokenRef.current = null;
        await SecureStore.deleteItemAsync(PUBLIC_SESSION_ID_STORAGE_KEY);
        await SecureStore.deleteItemAsync(CSRF_TOKEN_STORAGE_KEY);
      } else if (typeof payload.sessionId === 'string' && payload.sessionId.length > 0) {
        const nextSessionId = payload.sessionId;
        const previousSessionId = publicSessionIdRef.current;
        publicSessionIdRef.current = nextSessionId;
        await SecureStore.setItemAsync(PUBLIC_SESSION_ID_STORAGE_KEY, nextSessionId);

        if (typeof payload.csrfToken === 'string' && payload.csrfToken.length > 0) {
          csrfTokenRef.current = payload.csrfToken;
          await SecureStore.setItemAsync(CSRF_TOKEN_STORAGE_KEY, payload.csrfToken);
        } else if (previousSessionId && previousSessionId !== nextSessionId) {
          csrfTokenRef.current = null;
          await SecureStore.deleteItemAsync(CSRF_TOKEN_STORAGE_KEY);
        }
      } else if (payload.csrfToken === null) {
        csrfTokenRef.current = null;
        await SecureStore.deleteItemAsync(CSRF_TOKEN_STORAGE_KEY);
      } else if (typeof payload.csrfToken === 'string' && payload.csrfToken.length > 0) {
        csrfTokenRef.current = payload.csrfToken;
        await SecureStore.setItemAsync(CSRF_TOKEN_STORAGE_KEY, payload.csrfToken);
      }

      if (payload.accessToken !== undefined) {
        updateAccessToken(payload.accessToken);
      }
      // Account-scoped children can request billing as soon as this becomes
      // true. Install the complete auth material before publishing readiness.
      if ((hasCookieBackedSession && !payload.refreshToken) ||
          (typeof payload.refreshToken === 'string' && payload.refreshToken.length > 0)) {
        setHasSession(true);
      }
      if (
        hasCookieBackedSession ||
        (typeof payload.refreshToken === 'string' && payload.refreshToken.length > 0)
      ) {
        setIsPublicLoginRequired(false);
      }

      let expiresAt: number | null = null;
      if (typeof payload.accessTokenExpiresAt === 'number') {
        expiresAt = payload.accessTokenExpiresAt;
      } else if (typeof payload.accessTokenExpiresAt === 'string') {
        const parsed = Number(payload.accessTokenExpiresAt);
        expiresAt = Number.isFinite(parsed) ? parsed : null;
      }

      accessExpiryRef.current = clampExpiryToFallbackWindow(expiresAt);
      setIsRestoringSession(false);
      if (hasCookieBackedSession && webSessionSyncRequiresLoginRef.current) {
        // A completed protected sign-in must replace the failed/revoked bootstrap,
        // while ordinary authenticated refreshes keep the healthy document.
        webSessionSyncRequiresLoginRef.current = false;
        setWebViewReloadKey((version: number) => version + 1);
      }
    },
    [
      accessExpiryRef,
      csrfTokenRef,
      clampExpiryToFallbackWindow,
      publicSessionIdRef,
      PUBLIC_SESSION_ID_STORAGE_KEY,
      refreshTokenRef,
      REFRESH_TOKEN_STORAGE_KEY,
      setHasSession,
      setIsPublicLoginRequired,
      setIsRestoringSession,
      setUserEmail,
      updateAccessToken,
      USER_EMAIL_STORAGE_KEY,
      setWebViewReloadKey,
    ]
  );

  useEffect(()=>subscribeMobileAccountServerSession(async session=>{oauthProviderRef.current='email';await applyAuthPayload({...session,refreshToken:null,userEmail:session.user.email,accessTokenExpiresAt:session.expiresAt});setIsRestoringSession(false);}),[applyAuthPayload,oauthProviderRef,setIsRestoringSession]);

  const scheduleRefresh = useCallback(
    (maybeExpiresAt: number | null | undefined) => {
      clearRefreshTimer();
      const refreshToken = refreshTokenRef.current;
      if (!refreshToken) {
        return;
      }

      let delay = FALLBACK_ACCESS_TOKEN_TTL_MS - REFRESH_MARGIN_MS;
      const expiresAt =
        typeof maybeExpiresAt === 'number' ? maybeExpiresAt : (accessExpiryRef.current ?? null);
      if (expiresAt && !Number.isNaN(expiresAt)) {
        delay = Math.max(5000, expiresAt - Date.now() - REFRESH_MARGIN_MS);
      }

      refreshTimeoutRef.current = setTimeout(() => {
        const fn = refreshAccessTokenRef.current;
        if (fn) {
          void fn();
        }
      }, delay);
    },
    [
      accessExpiryRef,
      clearRefreshTimer,
      FALLBACK_ACCESS_TOKEN_TTL_MS,
      REFRESH_MARGIN_MS,
      refreshTimeoutRef,
      refreshTokenRef,
      refreshAccessTokenRef,
    ]
  );

  const scheduleTransientRefreshRetry = useCallback(() => {
    clearRefreshTimer();
    refreshTimeoutRef.current = setTimeout(() => {
      const fn = refreshAccessTokenRef.current;
      if (fn) {
        void fn();
      }
    }, TRANSIENT_REFRESH_RETRY_MS);
  }, [clearRefreshTimer, refreshAccessTokenRef, refreshTimeoutRef]);

  const refreshAccessToken = useCallback(async (): Promise<MobileAuthRefreshResult> => {
    const refreshToken = refreshTokenRef.current;
    if (!refreshToken) {
      setIsRestoringSession(false);
      return 'unavailable';
    }
    const providerAtStart = oauthProviderRef.current;
    const userEmailAtStart = userEmail ?? undefined;
    const sessionIdAtStart = publicSessionIdRef.current;
    const hasMatchingAuthContext = (): boolean =>
      refreshTokenRef.current === refreshToken && oauthProviderRef.current === providerAtStart &&
      publicSessionIdRef.current === sessionIdAtStart;

    setIsRestoringSession(true);

    const controller = new AbortController();
    let refreshDeadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        refreshDeadline = setTimeout(() => {
          reject(new Error('Token refresh timeout'));
          controller.abort();
        }, 10000);
      });

      const refreshBody = {
        refreshToken,
        provider: providerAtStart,
        userEmail: userEmailAtStart,
        ...(providerAtStart === 'google' ? { oauthClientId: GOOGLE_LOGIN_WEB_CLIENT_ID } : {}),
      };

      const fetchPromise = mobilePublicApiClient.request('/users/refresh-token', refreshBody, {
        headers: buildAuthHeaders(refreshBody),
        credentials: 'include',
        signal: controller.signal,
      });

      const response = await Promise.race([fetchPromise, timeout]);

      if (!response.ok) {
        if (classifyMobileRefreshFailure(response.status) === 'invalid_credentials') {
          const failureBody = response.json().catch(error => {
            if (error instanceof SyntaxError) return null;
            throw error;
          });
          const failure = await Promise.race([failureBody, timeout]) as { code?: string } | null;
          if (!hasMatchingAuthContext()) {
            console.warn('[auth] Ignoring stale refresh auth failure after auth context changed', {
              providerAtStart,
              currentProvider: oauthProviderRef.current,
            });
            setIsRestoringSession(false);
            return 'superseded';
          }
          if (failure?.code === 'account_session_required') {
            await clearAuthState('Your session expired. Please sign in again.');
            return 'invalid_credentials';
          }
          if (publicSessionIdRef.current) {
            console.warn(
              '[auth] Refresh token is no longer valid; preserving cookie-backed session'
            );
            refreshTokenRef.current = null;
            accessExpiryRef.current = null;
            clearRefreshTimer();
            await SecureStore.deleteItemAsync(REFRESH_TOKEN_STORAGE_KEY);
            updateAccessToken(null);
            setHasSession(true);
            setAuthError(null);
            setIsRestoringSession(false);
            return 'invalid_credentials';
          }
          console.warn('Refresh token is no longer valid, signing out.');
          await clearAuthState('Your session expired. Please sign in again.');
          return 'invalid_credentials';
        }
        throw new Error(`Refresh failed (${response.status})`);
      }

      const data: any = await Promise.race([response.json(), timeout]);

      let expiresAt: number | null = null;
      if (typeof data.accessTokenExpiresAt === 'number') {
        expiresAt = data.accessTokenExpiresAt;
      } else if (typeof data.accessTokenExpiresAt === 'string') {
        const parsed = Number(data.accessTokenExpiresAt);
        expiresAt = Number.isFinite(parsed) ? parsed : null;
      } else if (typeof data.expiresIn === 'number' && Number.isFinite(data.expiresIn)) {
        expiresAt = Date.now() + data.expiresIn * 1000;
      } else {
        expiresAt = Date.now() + FALLBACK_ACCESS_TOKEN_TTL_MS;
      }

      if (!hasMatchingAuthContext()) {
        console.warn('[auth] Ignoring stale refresh result after auth context changed', {
          providerAtStart,
          currentProvider: oauthProviderRef.current,
        });
        setIsRestoringSession(false);
        return 'superseded';
      }

      accessExpiryRef.current = clampExpiryToFallbackWindow(expiresAt);
      await applyAuthPayload({
        ...data,
        accessTokenExpiresAt: accessExpiryRef.current,
      });
      scheduleRefresh(accessExpiryRef.current);
      setIsRestoringSession(false);
      return 'refreshed';
    } catch (error) {
      console.warn('[auth] Transient access-token refresh failure; preserving session', error);
      if (!hasMatchingAuthContext()) {
        setIsRestoringSession(false);
        return 'superseded';
      }
      setHasSession(true);
      setAuthError(null);
      setIsRestoringSession(false);
      scheduleTransientRefreshRetry();
      return 'transient_failure';
    } finally {
      clearTimeout(refreshDeadline);
    }
  }, [
    accessExpiryRef,
    API_BASE_URL,
    applyAuthPayload,
    buildAuthHeaders,
    clearAuthState,
    clearRefreshTimer,
    clampExpiryToFallbackWindow,
    csrfTokenRef,
    FALLBACK_ACCESS_TOKEN_TTL_MS,
    fetchWithRetry,
    oauthProviderRef,
    publicSessionIdRef,
    setAuthError,
    refreshTimeoutRef,
    refreshTokenRef,
    refreshAccessTokenRef,
    scheduleRefresh,
    scheduleTransientRefreshRetry,
    setHasSession,
    setIsRestoringSession,
    updateAccessToken,
    userEmail,
  ]);

  useEffect(() => {
    refreshAccessTokenRef.current = refreshAccessToken;
  }, [refreshAccessToken, refreshAccessTokenRef]);

  const webSessionSyncRecoveryRef = useRef<Promise<boolean> | null>(null);
  const webSessionSyncAttemptRef = useRef<string | null>(null);
  const webSessionSyncReplacementRef = useRef<{ sessionId: string; issuedAt: number } | null>(null);
  const recoverWebSessionSync = useCallback((reason: 'rejected' | 'interrupted' = 'rejected', isCurrent?: () => boolean): Promise<boolean> => {
    if (webSessionSyncRecoveryRef.current) {
      return webSessionSyncRecoveryRef.current;
    }
    const originalSessionId = publicSessionIdRef.current;
    const recover = async () => {
      const requirePublicLogin = async () => {
        if (publicSessionIdRef.current !== originalSessionId) return;
        // Public authentication expired; retain remote keys, selection and chats.
        // clearAuthState is a full sign-out and must not be used for this repair.
        webSessionSyncRequiresLoginRef.current = true;
        publicSessionIdRef.current = null;
        csrfTokenRef.current = null;
        setIsPublicLoginRequired(true);
        setAuthError('Your session expired. Please sign in again.');
        await SecureStore.deleteItemAsync(PUBLIC_SESSION_ID_STORAGE_KEY);
        await SecureStore.deleteItemAsync(CSRF_TOKEN_STORAGE_KEY);
      };
      try {
        setIsRestoringSession(true);
        const replacement = webSessionSyncReplacementRef.current;
        const rejectedFreshHandoff = replacement && replacement.sessionId === originalSessionId &&
          Date.now() - replacement.issuedAt < 60_000;
        if (reason === 'interrupted' && (!originalSessionId || !isCurrent?.())) return false;
        if (reason === 'rejected' && (!originalSessionId || webSessionSyncAttemptRef.current === originalSessionId || rejectedFreshHandoff)) {
          await requirePublicLogin();
          return false;
        }
        if (reason === 'rejected') webSessionSyncAttemptRef.current = originalSessionId;
        const requestTransfer = () =>
          mobilePublicApiClient.request(
            '/users/me/session-transfer',
            {},
            {
              headers: buildAuthHeaders(),
              credentials: 'include',
            }
          );
        let response = await requestTransfer();
        // An interrupted document does not establish rejected credentials. On
        // transfer failure leave recovery to the current WebView's retry action.
        if (reason === 'interrupted' && (!isCurrent?.() || !response.ok)) return false;
        if ((response.status === 401 || response.status === 403) && refreshTokenRef.current) {
          const refreshResult: MobileAuthRefreshResult = await refreshAccessTokenSafely();
          if (refreshResult === 'transient_failure') {
            // Do not retry a known-rejected handoff or require login merely
            // because refresh could not reach the authentication service.
            throw new Error('Authentication refresh temporarily unavailable');
          }
          if (refreshResult === 'superseded') return false;
          // A concurrent sign-in or refresh has already replaced the handoff.
          if (publicSessionIdRef.current !== originalSessionId) {
            if (publicSessionIdRef.current) {
              webSessionSyncReplacementRef.current = { sessionId: publicSessionIdRef.current, issuedAt: Date.now() };
            }
            setAccessTokenVersion((version: number) => version + 1);
            setWebViewReloadKey((version: number) => version + 1);
            return true;
          }
          response = await requestTransfer();
        }
        if (publicSessionIdRef.current !== originalSessionId) return false;
        if (response.status === 401 || response.status === 403) {
          await requirePublicLogin();
          return false;
        }
        if (!response.ok) throw new Error(`Session transfer failed (${response.status})`);
        const payload = await response.json();
        if (publicSessionIdRef.current !== originalSessionId || (isCurrent && !isCurrent())) return false;
        if (!payload?.sessionId?.trim() || !payload?.csrfToken?.trim()) {
          throw new Error('Session transfer returned an incomplete handoff');
        }
        // A newly issued handoff rejected immediately must not mint/reload forever.
        if (reason === 'rejected') webSessionSyncReplacementRef.current = { sessionId: payload.sessionId, issuedAt: Date.now() };
        await applyAuthPayload(payload);
        if (isCurrent && !isCurrent()) return false;
        // The rejected bootstrap is an error document, not a mounted chat.
        // Rebuild its POST with the fresh handoff instead of retaining that page.
        setAccessTokenVersion((version: number) => version + 1);
        setWebViewReloadKey((version: number) => version + 1);
        injectMobileWebViewBridgeRepair(chatWebViewRef, 'session-cookie-repaired');
        return true;
      } catch {
        if (reason === 'interrupted') return false;
        // Transport failures are not evidence of invalid credentials.
        webSessionSyncAttemptRef.current = null;
        setAuthError('Could not reconnect. Please try again.');
        Alert.alert('Could not reconnect', 'Check your connection and try again.', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Retry', onPress: () => { void recoverWebSessionSync(); } },
        ]);
        return false;
      } finally {
        setIsRestoringSession(false);
      }
    };
    webSessionSyncRecoveryRef.current = recover().finally(() => {
      webSessionSyncRecoveryRef.current = null;
    });
    return webSessionSyncRecoveryRef.current;
  }, [
    applyAuthPayload,
    chatWebViewRef,
    buildAuthHeaders,
    csrfTokenRef,
    publicSessionIdRef,
    refreshAccessTokenSafely,
    refreshTokenRef,
    setAccessTokenVersion,
    setAuthError,
    setIsPublicLoginRequired,
    setIsRestoringSession,
    setWebViewReloadKey,
  ]);

  useEffect(() => {
    try {
      const googleLoginPolicy = resolveRuntimeGoogleLoginPolicy(Platform.OS);
      console.log('[auth] GoogleSignin configured', {
        platform: Platform.OS,
        hasIosLoginClientId: Boolean(GOOGLE_LOGIN_IOS_CLIENT_ID),
        hasWebLoginClientId: Boolean(GOOGLE_LOGIN_WEB_CLIENT_ID),
        offlineAccess: googleLoginPolicy.configure.offlineAccess,
        scopes: googleLoginPolicy.configure.scopes,
      });
      GoogleSignin.configure(googleLoginPolicy.configure);
    } catch (error) {
      console.error('[auth] GoogleSignin configure failed', error);
    }

    if (Platform.OS === 'ios') {
      AppleAuthentication.isAvailableAsync().then(available => {
        setIsAppleAuthAvailable(available);
      });
    }
  }, [setIsAppleAuthAvailable]);

  useMobileBootstrapAndWebViewRuntime({
    mountedChatTarget,
    userEmail,
    accessTokenVersion,
    chatWebViewRef,
    accessTokenRef,
    publicSessionIdRef,
    remoteSessionIdRef,
    remoteSessionTokenRef,
    clientInstanceIdRef,
    signingKeysRef,
    encryptionKeysRef,
    derivedAesKeyRef,
    hadValidSessionRef,
    remoteSessionByDeviceRef,
    activeRemoteDeviceIdRef,
    oauthProviderRef,
    refreshTokenRef,
    refreshInFlightRef,
    webViewAuthVersionRef,
    webViewUserEmailRef,
    sharedKeychainModule,
    inferSigningAlgorithm,
    deriveAESKey,
    generateNonce,
    clearRefreshTimer,
    refreshAccessToken,
    setUserEmail,
    setRemoteSessionByDevice,
    setActiveRemoteDeviceId,
    setHasSession,
    setIsPublicLoginRequired,
    setAuthError,
    setIsRestoringSession,
    setRemoteAuthBootstrapReady,
    setAccessTokenVersion,
    setWebViewReloadKey,
    closeChatModal,
    setAppLifecycleState,
    setChatReady,
    refreshTokenStorageKey: REFRESH_TOKEN_STORAGE_KEY,
    userEmailStorageKey: USER_EMAIL_STORAGE_KEY,
    oauthProviderStorageKey: OAUTH_PROVIDER_STORAGE_KEY,
    csrfTokenStorageKey: CSRF_TOKEN_STORAGE_KEY,
    remoteSessionTokenStorageKey: REMOTE_SESSION_TOKEN_STORAGE_KEY,
    remoteSessionIdStorageKey: REMOTE_SESSION_ID_STORAGE_KEY,
    remoteSessionMapStorageKey: REMOTE_SESSION_MAP_STORAGE_KEY,
    activeRemoteDeviceStorageKey: ACTIVE_REMOTE_DEVICE_STORAGE_KEY,
    clientInstanceStorageKey: CLIENT_INSTANCE_STORAGE_KEY,
    signingKeysStorageKey: SIGNING_KEYS_STORAGE_KEY,
    encryptionKeysStorageKey: ENCRYPTION_KEYS_STORAGE_KEY,
    csrfTokenRef,
    apiBaseUrl: API_BASE_URL,
  });

  const {
    emailAddress,
    handleSignIn,
    handleEmailAddressChange,
    handleEmailLoginDismiss,
    handleEmailLoginStart,
    handleEmailVerificationCodeChange,
    handleFacebookSignIn,
    handleAppleSignIn,
    handleRequestDemoAccess,
    handleRequestEmailCode,
    handleVerifyEmailCode,
    handleXSignIn,
    isEmailCodeSent,
    emailDebugCodeHint,
    hasRequestedDemoAccess,
    isEmailIneligible,
    isEmailLoginVisible,
    verificationCode,
  } = useMobileAuthSignIn({
    restoredSignInIntent: props.restoredSignInIntent,
    apiBaseUrl: API_BASE_URL,
    buildAuthHeaders,
    fetchWithRetry,
    refreshAccessTokenSafely,
    applyAuthPayload,
    scheduleRefresh,
    accessExpiryRef,
    publicSessionIdRef,
    csrfTokenRef,
    oauthProviderRef,
    refreshTokenRef,
    setAuthError,
    setIsSigningIn,
    setUserEmail,
    setHasSession,
    setIsRestoringSession,
    finalizeWithAuthorizationCodeRef,
    finalizeWithFacebookAuthorizationCodeRef,
    finalizeWithXOAuth1Ref,
    finalizeWithXAuthorizationCodeRef,
    pendingGoogleBrowserOAuthStateRef,
    pendingFacebookBrowserOAuthStateRef,
    pendingXOAuthRequestRef,
    csrfTokenStorageKey: CSRF_TOKEN_STORAGE_KEY,
    oauthProviderStorageKey: OAUTH_PROVIDER_STORAGE_KEY,
    refreshTokenStorageKey: REFRESH_TOKEN_STORAGE_KEY,
    userEmailStorageKey: USER_EMAIL_STORAGE_KEY,
    xOauthRequestStorageKey: X_OAUTH_REQUEST_STORAGE_KEY,
    googleOauthRedirectUri: GOOGLE_OAUTH_REDIRECT_URI,
    facebookOauthRedirectUri: FACEBOOK_OAUTH_REDIRECT_URI,
    facebookAppId: FACEBOOK_APP_ID,
    appleOauthRedirectUri: APPLE_OAUTH_REDIRECT_URI,
    xOauthRedirectUri: X_OAUTH_REDIRECT_URI,
    logAppEvent,
    describeGoogleSignInError,
    createNativeFacebookOAuthState,
    buildNativeFacebookOAuthAuthorizeUrl,
  });

  return {
    clearAuthState,
    recoverWebSessionSync,
    handleAccountDeleted,
    emailAddress,
    handleSignIn,
    handleEmailAddressChange,
    handleEmailLoginDismiss,
    handleEmailLoginStart,
    handleEmailVerificationCodeChange,
    handleFacebookSignIn,
    handleAppleSignIn,
    handleRequestDemoAccess,
    handleRequestEmailCode,
    handleVerifyEmailCode,
    handleXSignIn,
    isEmailCodeSent,
    emailDebugCodeHint,
    hasRequestedDemoAccess,
    isEmailIneligible,
    isEmailLoginVisible,
    verificationCode,
  };
}
