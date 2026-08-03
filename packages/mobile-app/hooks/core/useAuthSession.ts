import { useCallback, useEffect } from 'react';
import { Platform } from 'react-native';

import { GoogleSignin } from '@react-native-google-signin/google-signin';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as SecureStore from 'expo-secure-store';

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
import { useMobileAuthSignIn } from '../useMobileAuthSignIn';
import { useMobileBootstrapAndWebViewRuntime } from '../useMobileBootstrapAndWebViewRuntime';
import { createMobilePublicApiClient } from '../../lib/publicApiClient';

const REFRESH_TOKEN_STORAGE_KEY = 'aglit_refresh_token_secure';
const USER_EMAIL_STORAGE_KEY = 'aglit_user_email';
const OAUTH_PROVIDER_STORAGE_KEY = 'aglit_oauth_provider';
const PUBLIC_SESSION_ID_STORAGE_KEY = 'aglit_public_session_id';
const CSRF_TOKEN_STORAGE_KEY = 'aglit_csrf_token';
const REMOTE_SESSION_TOKEN_STORAGE_KEY = 'aglit_remote_session_token';
const REMOTE_SESSION_ID_STORAGE_KEY = 'aglit_remote_session_id';
const REMOTE_SESSION_MAP_STORAGE_KEY = 'aglit_remote_session_by_device';
const ACTIVE_REMOTE_DEVICE_STORAGE_KEY = 'aglit_active_remote_device_id';
const ACTIVE_REMOTE_WORKSPACE_STORAGE_KEY = 'aglit_active_remote_workspace_id';
const SIGNING_KEYS_STORAGE_KEY = 'aglit_signing_keys';
const ENCRYPTION_KEYS_STORAGE_KEY = 'aglit_encryption_keys';
const CLIENT_INSTANCE_STORAGE_KEY = 'aglit_client_instance_id';
const X_OAUTH_REQUEST_STORAGE_KEY = 'aglit_x_oauth_request';

const FALLBACK_ACCESS_TOKEN_TTL_MS = 55 * 60 * 1000;
const REFRESH_MARGIN_MS = 60 * 1000;
const TRANSIENT_REFRESH_RETRY_MS = 30 * 1000;
const mobilePublicApiClient = createMobilePublicApiClient(API_BASE_URL);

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
    hasUserSelectedWorkspaceRef,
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
    setSelectedWorkspaceId,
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
    async (message?: string) => {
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
      hasUserSelectedWorkspaceRef.current = false;
      setShowNavDrawer(false);
      setShowAccountDrawer(false);
      setAgentsPage(0);
      setAuthError(message ?? null);
      setHasSession(false);
      await SecureStore.deleteItemAsync(REFRESH_TOKEN_STORAGE_KEY);
      await SecureStore.deleteItemAsync(USER_EMAIL_STORAGE_KEY);
      await SecureStore.deleteItemAsync(OAUTH_PROVIDER_STORAGE_KEY);
      await SecureStore.deleteItemAsync(PUBLIC_SESSION_ID_STORAGE_KEY);
      await SecureStore.deleteItemAsync(CSRF_TOKEN_STORAGE_KEY);
      await SecureStore.deleteItemAsync(REMOTE_SESSION_TOKEN_STORAGE_KEY);
      await SecureStore.deleteItemAsync(REMOTE_SESSION_ID_STORAGE_KEY);
      await SecureStore.deleteItemAsync(X_OAUTH_REQUEST_STORAGE_KEY);
      oauthProviderRef.current = 'google';
      remoteSessionTokenRef.current = null;
      remoteSessionIdRef.current = null;
      derivedAesKeyRef.current = null;
      updateAccessToken(null);
    },
    [
      accessExpiryRef,
      cancelPendingChatSchedule,
      clearRefreshTimer,
      closeChatModal,
      csrfTokenRef,
      derivedAesKeyRef,
      hasUserSelectedWorkspaceRef,
      oauthProviderRef,
      OAUTH_PROVIDER_STORAGE_KEY,
      pendingChatTargetRef,
      publicSessionIdRef,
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
        setHasSession(true);
        await SecureStore.setItemAsync(REFRESH_TOKEN_STORAGE_KEY, payload.refreshToken);
      }

      if (hasCookieBackedSession && !payload.refreshToken) {
        setHasSession(true);
      } else if (payload.refreshToken === null) {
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
    ]
  );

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

  const refreshAccessToken = useCallback(async () => {
    const refreshToken = refreshTokenRef.current;
    if (!refreshToken) {
      setIsRestoringSession(false);
      return;
    }
    const providerAtStart = oauthProviderRef.current;
    if (providerAtStart === 'email') {
      refreshTokenRef.current = null;
      accessExpiryRef.current = null;
      publicSessionIdRef.current = null;
      csrfTokenRef.current = null;
      await SecureStore.deleteItemAsync(REFRESH_TOKEN_STORAGE_KEY);
      await SecureStore.deleteItemAsync(PUBLIC_SESSION_ID_STORAGE_KEY);
      await SecureStore.deleteItemAsync(CSRF_TOKEN_STORAGE_KEY);
      updateAccessToken(null);
      setHasSession(false);
      setAuthError('Please sign in again.');
      setIsRestoringSession(false);
      return;
    }
    const userEmailAtStart = userEmail ?? undefined;
    const hasMatchingAuthContext = (): boolean =>
      refreshTokenRef.current === refreshToken && oauthProviderRef.current === providerAtStart;

    setIsRestoringSession(true);

    try {
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Token refresh timeout')), 10000)
      );

      const refreshBody = {
        refreshToken,
        provider: providerAtStart,
        userEmail: userEmailAtStart,
        ...(providerAtStart === 'google' ? { oauthClientId: GOOGLE_LOGIN_WEB_CLIENT_ID } : {}),
      };

      const fetchPromise = mobilePublicApiClient.request('/users/refresh-token', refreshBody, {
        headers: buildAuthHeaders(refreshBody),
        credentials: 'include',
      });

      const response = await Promise.race([fetchPromise, timeout]);

      if (!response.ok) {
        if (classifyMobileRefreshFailure(response.status) === 'invalid_credentials') {
          if (!hasMatchingAuthContext()) {
            console.warn('[auth] Ignoring stale refresh auth failure after auth context changed', {
              providerAtStart,
              currentProvider: oauthProviderRef.current,
            });
            setIsRestoringSession(false);
            return;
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
            return;
          }
          console.warn('Refresh token is no longer valid, signing out.');
          await clearAuthState('Your session expired. Please sign in again.');
          return;
        }
        throw new Error(`Refresh failed (${response.status})`);
      }

      const data: any = await response.json();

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

      accessExpiryRef.current = clampExpiryToFallbackWindow(expiresAt);

      if (!hasMatchingAuthContext()) {
        console.warn('[auth] Ignoring stale refresh result after auth context changed', {
          providerAtStart,
          currentProvider: oauthProviderRef.current,
        });
        setIsRestoringSession(false);
        return;
      }

      await applyAuthPayload({
        ...data,
        accessTokenExpiresAt: accessExpiryRef.current,
      });
      scheduleRefresh(accessExpiryRef.current);
      setIsRestoringSession(false);
    } catch (error) {
      console.warn('[auth] Transient access-token refresh failure; preserving session', error);
      if (!hasMatchingAuthContext()) {
        setIsRestoringSession(false);
        return;
      }
      setHasSession(true);
      setAuthError(null);
      setIsRestoringSession(false);
      scheduleTransientRefreshRetry();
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
    setSelectedWorkspaceId,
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
    activeRemoteWorkspaceStorageKey: ACTIVE_REMOTE_WORKSPACE_STORAGE_KEY,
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
