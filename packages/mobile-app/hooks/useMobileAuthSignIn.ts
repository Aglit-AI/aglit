import { useCallback, useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { GoogleSignin, statusCodes } from '@react-native-google-signin/google-signin';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as Linking from 'expo-linking';
import * as SecureStore from 'expo-secure-store';
import type { CreateUserWithOAuthRequest } from '@aglit-ai/types';
import {
  PublicApiClientError,
  type PublicApiRouteInput,
  type PublicApiRoutePath,
} from '@aglit-ai/public-api-client';
import {
  buildXPkceAuthorizeUrl,
  createOAuthNonce,
  createXPkceCodeChallenge,
  createXPkceCodeVerifier,
} from '../utils/xOauth';
import { createMobilePublicApiClient } from '../lib/publicApiClient';
import { GOOGLE_LOGIN_WEB_CLIENT_ID } from '../config/mobileRuntimeConfig';

const isLocalApiBaseUrl = (value: string): boolean => {
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  } catch {
    return false;
  }
};

const createDevApiNetworkError = (apiBaseUrl: string, surfaceLabel: string): Error => {
  const message = isLocalApiBaseUrl(apiBaseUrl)
    ? `${surfaceLabel} could not reach the dev API at ${apiBaseUrl}. On a physical device, set EXPO_PUBLIC_API_BASE_URL_${Platform.OS.toUpperCase()} and EXPO_PUBLIC_REMOTE_ACCESS_API_URL_${Platform.OS.toUpperCase()} to your Mac's LAN IP instead of localhost.`
    : `${surfaceLabel} could not reach ${apiBaseUrl}.`;
  return new Error(message);
};

const isNetworkFetchError = (error: unknown): boolean => {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.name === 'TypeError' || /network request failed/i.test(error.message);
};

const logEmailAuthFailure = (
  surface: 'request-code' | 'verify-code' | 'demo-eligibility',
  url: string,
  error: unknown
): void => {
  if (error instanceof PublicApiClientError) {
    console.warn('[email auth] Public API failure', {
      surface,
      url,
      status: error.status,
      path: error.path,
      message: error.message,
      errorName: error.name,
    });
    return;
  }

  if (error instanceof Error) {
    console.warn('[email auth] Request failure', {
      surface,
      url,
      message: error.message,
      errorName: error.name,
      isNetworkFetchError: isNetworkFetchError(error),
    });
    return;
  }

  console.warn('[email auth] Unknown failure', {
    surface,
    url,
    errorType: typeof error,
  });
};

const getEmailAuthDisplayError = (
  error: unknown,
  apiBaseUrl: string,
  surfaceLabel: string,
  fallbackMessage: string
): string => {
  if (error instanceof PublicApiClientError) {
    const trimmedMessage = error.message?.trim();
    return trimmedMessage && trimmedMessage.length > 0 ? trimmedMessage : fallbackMessage;
  }

  if (isNetworkFetchError(error)) {
    return createDevApiNetworkError(apiBaseUrl, surfaceLabel).message;
  }

  if (error instanceof Error) {
    const trimmedMessage = error.message.trim();
    return trimmedMessage.length > 0 ? trimmedMessage : fallbackMessage;
  }

  return fallbackMessage;
};

const getEmailVerifyDisplayError = (error: unknown): string => {
  if (error instanceof PublicApiClientError) {
    const trimmedMessage = error.message?.trim();
    return trimmedMessage && trimmedMessage.length > 0
      ? trimmedMessage
      : 'Unable to verify code. Please request a new code and try again.';
  }

  if (error instanceof Error) {
    const trimmedMessage = error.message.trim();
    if (/network request failed/i.test(trimmedMessage)) {
      return 'Unable to verify code right now. Please request a new code and try again.';
    }
    return trimmedMessage.length > 0
      ? trimmedMessage
      : 'Unable to verify code. Please request a new code and try again.';
  }

  return 'Unable to verify code. Please request a new code and try again.';
};

type EmailAuthPath =
  | '/auth/email/request-code'
  | '/auth/email/verify-code'
  | '/auth/email/demo-eligibility';

type GoogleSignInResult = {
  serverAuthCode: string | null;
  idToken: string | null;
  email: string | null;
  hasRootServerAuthCode: boolean;
  hasNestedServerAuthCode: boolean;
  hasRootIdToken: boolean;
  hasNestedIdToken: boolean;
  isCancelled: boolean;
};

type GoogleNativeLoginCredential =
  | { loginIdentityToken: string; apiAccessToken?: never }
  | { apiAccessToken: string; loginIdentityToken?: never };

const isInvalidGoogleIdentityTokenExchangeError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /Invalid or expired Google identity token/i.test(message);
};

const parseGoogleSignInResult = (value: unknown): GoogleSignInResult => {
  const accountAny = value as {
    serverAuthCode?: unknown;
    idToken?: unknown;
    type?: unknown;
    user?: { email?: string | null };
    data?: {
      serverAuthCode?: unknown;
      idToken?: unknown;
      type?: unknown;
      user?: { email?: string | null };
    };
  } | null;

  const rawServerAuthCode = accountAny?.serverAuthCode ?? accountAny?.data?.serverAuthCode ?? null;
  const serverAuthCode =
    typeof rawServerAuthCode === 'string' && rawServerAuthCode.trim().length > 0
      ? rawServerAuthCode.trim()
      : null;
  const rawIdToken = accountAny?.idToken ?? accountAny?.data?.idToken ?? null;
  const idToken =
    typeof rawIdToken === 'string' && rawIdToken.trim().length > 0 ? rawIdToken.trim() : null;
  const signedInUser = accountAny?.data?.user ?? accountAny?.user;
  const email =
    typeof signedInUser?.email === 'string' && signedInUser.email.trim().length > 0
      ? signedInUser.email
      : null;
  const signInType = accountAny?.type ?? accountAny?.data?.type;

  return {
    serverAuthCode,
    idToken,
    email,
    hasRootServerAuthCode: typeof accountAny?.serverAuthCode === 'string',
    hasNestedServerAuthCode: typeof accountAny?.data?.serverAuthCode === 'string',
    hasRootIdToken: typeof accountAny?.idToken === 'string',
    hasNestedIdToken: typeof accountAny?.data?.idToken === 'string',
    isCancelled: signInType === 'cancelled',
  };
};

export function useMobileAuthSignIn(props: any) {
  const {
    apiBaseUrl,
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
    csrfTokenStorageKey,
    oauthProviderStorageKey,
    refreshTokenStorageKey,
    userEmailStorageKey,
    xOauthRequestStorageKey,
    googleOauthRedirectUri,
    facebookOauthRedirectUri,
    facebookAppId,
    appleOauthRedirectUri,
    xOauthRedirectUri,
    logAppEvent,
    describeGoogleSignInError,
    createNativeFacebookOAuthState,
    buildNativeFacebookOAuthAuthorizeUrl,
  } = props;
  const [emailAddress, setEmailAddress] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [isEmailLoginVisible, setIsEmailLoginVisible] = useState(false);
  const [isEmailCodeSent, setIsEmailCodeSent] = useState(false);
  const [isEmailIneligible, setIsEmailIneligible] = useState(false);
  const [hasRequestedDemoAccess, setHasRequestedDemoAccess] = useState(false);
  const [emailDebugCodeHint, setEmailDebugCodeHint] = useState<string | null>(null);
  const emailVerifyInFlight = { current: false };
  const resolvePublicApiUrl = useCallback(
    <Path extends PublicApiRoutePath>(
      path: Path,
      input: PublicApiRouteInput<Path>,
      baseUrlOverride?: string
    ): string =>
      createMobilePublicApiClient(baseUrlOverride?.trim() || apiBaseUrl).resolveUrl(path, input),
    [apiBaseUrl]
  );

  const readResponseMessage = useCallback(async (response: Response): Promise<string> => {
    const rawText = await response.text();
    if (!rawText) {
      return '';
    }

    try {
      const parsed = JSON.parse(rawText) as { message?: string; error?: string };
      return parsed.message || parsed.error || rawText;
    } catch {
      return rawText;
    }
  }, []);

  const clearStoredRefreshToken = useCallback(async () => {
    refreshTokenRef.current = null;
    await SecureStore.deleteItemAsync(refreshTokenStorageKey);
  }, [refreshTokenRef, refreshTokenStorageKey]);

  const handleEmailLoginStart = useCallback(() => {
    setAuthError(null);
    setIsEmailLoginVisible(true);
  }, [setAuthError]);

  const handleEmailLoginDismiss = useCallback(() => {
    setIsEmailLoginVisible(false);
    setIsEmailCodeSent(false);
    setIsEmailIneligible(false);
    setHasRequestedDemoAccess(false);
    setEmailDebugCodeHint(null);
    setVerificationCode('');
    setAuthError(null);
  }, [setAuthError]);

  const handleEmailAddressChange = useCallback(
    (value: string) => {
      setEmailAddress(value);
      setIsEmailCodeSent(false);
      setIsEmailIneligible(false);
      setHasRequestedDemoAccess(false);
      setEmailDebugCodeHint(null);
      setVerificationCode('');
      setAuthError(null);
    },
    [setAuthError]
  );

  const handleEmailVerificationCodeChange = useCallback(
    (value: string) => {
      const normalized = value.replace(/\D+/g, '').slice(0, 6);
      setVerificationCode(normalized);
      setAuthError(null);
    },
    [setAuthError]
  );

  const fetchEmailAuth = useCallback(
    async <Path extends EmailAuthPath>(path: Path, payload: PublicApiRouteInput<Path>) => {
      const publicApiClient = createMobilePublicApiClient(apiBaseUrl);
      const url = publicApiClient.resolveUrl(path, payload);
      try {
        return await publicApiClient.invoke(path, payload);
      } catch (error) {
        const surface =
          path === '/auth/email/request-code'
            ? 'request-code'
            : path === '/auth/email/verify-code'
              ? 'verify-code'
              : 'demo-eligibility';
        logEmailAuthFailure(surface, url, error);
        throw error;
      }
    },
    [apiBaseUrl]
  );

  const submitDemoRequest = useCallback(
    async (normalizedEmail: string): Promise<void> => {
      const publicApiClient = createMobilePublicApiClient(apiBaseUrl);
      await publicApiClient.invoke('/demo-requests', { email: normalizedEmail });
    },
    [apiBaseUrl]
  );

  const handleRequestEmailCode = useCallback(async () => {
    const normalizedEmail = emailAddress.trim().toLowerCase();
    if (!normalizedEmail) {
      setAuthError('Email is required.');
      return;
    }

    try {
      setAuthError(null);
      setIsSigningIn(true);
      setIsEmailIneligible(false);
      setHasRequestedDemoAccess(false);
      const eligibilityPayload = await fetchEmailAuth('/auth/email/demo-eligibility', {
        email: normalizedEmail,
      });
      if (eligibilityPayload.eligible !== true) {
        setEmailAddress(normalizedEmail);
        setIsEmailCodeSent(false);
        setVerificationCode('');
        setIsEmailIneligible(true);
        setEmailDebugCodeHint(null);
        logAppEvent('signin_email_ineligible', {});
        return;
      }

      const requestPayload = (await fetchEmailAuth('/auth/email/request-code', {
        email: normalizedEmail,
      })) as { debugCode?: string } | undefined;

      setEmailAddress(normalizedEmail);
      setIsEmailIneligible(false);
      setIsEmailCodeSent(true);
      setEmailDebugCodeHint(
        typeof requestPayload?.debugCode === 'string' && requestPayload.debugCode.trim().length > 0
          ? `Dev code: ${requestPayload.debugCode.trim()}`
          : null
      );
      setVerificationCode('');
      logAppEvent('signin_email_code_requested', {});
    } catch (error) {
      const displayError = getEmailAuthDisplayError(
        error,
        apiBaseUrl,
        'Email sign in',
        'Unable to send verification code.'
      );
      setAuthError(displayError);
      logAppEvent('signin_failed', {
        provider: 'email',
        reason: error instanceof Error && error.name.trim().length > 0 ? error.name : 'unknown',
      });
    } finally {
      setIsSigningIn(false);
    }
  }, [emailAddress, fetchEmailAuth, logAppEvent, setAuthError, setIsSigningIn]);

  const handleRequestDemoAccess = useCallback(async () => {
    const normalizedEmail = emailAddress.trim().toLowerCase();
    if (!normalizedEmail) {
      setAuthError('Email is required.');
      return;
    }

    try {
      setAuthError(null);
      setIsSigningIn(true);
      await submitDemoRequest(normalizedEmail);
      setHasRequestedDemoAccess(true);
      logAppEvent('request_demo_submit', {
        surface: 'mobile_email_ineligible',
        status: 'success',
      });
    } catch (error) {
      setAuthError(
        error instanceof Error ? error.message : 'Failed to submit your request. Please try again.'
      );
      logAppEvent('request_demo_submit', {
        surface: 'mobile_email_ineligible',
        status: 'error',
      });
    } finally {
      setIsSigningIn(false);
    }
  }, [emailAddress, logAppEvent, setAuthError, setIsSigningIn, submitDemoRequest]);

  const handleVerifyEmailCode = useCallback(async () => {
    if (emailVerifyInFlight.current) {
      return;
    }
    const normalizedEmail = emailAddress.trim().toLowerCase();
    const normalizedCode = verificationCode.trim();
    if (!normalizedEmail || !normalizedCode) {
      setAuthError('Email and code are required.');
      return;
    }

    try {
      emailVerifyInFlight.current = true;
      setAuthError(null);
      setIsSigningIn(true);
      const payload = await fetchEmailAuth('/auth/email/verify-code', {
        email: normalizedEmail,
        code: normalizedCode,
      });

      if (payload.csrfToken) {
        csrfTokenRef.current = payload.csrfToken;
        await SecureStore.setItemAsync(csrfTokenStorageKey, payload.csrfToken);
      }
      if (typeof payload.sessionId === 'string' && payload.sessionId.trim().length > 0) {
        publicSessionIdRef.current = payload.sessionId.trim();
      }

      oauthProviderRef.current = 'email';
      await clearStoredRefreshToken();
      await SecureStore.setItemAsync(oauthProviderStorageKey, 'email');
      await applyAuthPayload(payload);
      setHasSession(true);
      setIsRestoringSession(false);
      setUserEmail(normalizedEmail);
      await SecureStore.setItemAsync(userEmailStorageKey, normalizedEmail);
      setEmailAddress(normalizedEmail);
      setVerificationCode('');
      setIsEmailCodeSent(false);
      setIsEmailIneligible(false);
      setHasRequestedDemoAccess(false);
      setEmailDebugCodeHint(null);
      setIsEmailLoginVisible(false);
      setAuthError(null);
      logAppEvent('signin_completed', { provider: 'email' });
    } catch (error) {
      const displayError = getEmailVerifyDisplayError(error);
      setAuthError(displayError);
      logAppEvent('signin_failed', {
        provider: 'email',
        reason: error instanceof Error && error.name.trim().length > 0 ? error.name : 'unknown',
      });
    } finally {
      emailVerifyInFlight.current = false;
      setIsSigningIn(false);
    }
  }, [
    applyAuthPayload,
    clearStoredRefreshToken,
    csrfTokenRef,
    csrfTokenStorageKey,
    emailAddress,
    emailVerifyInFlight,
    fetchEmailAuth,
    logAppEvent,
    publicSessionIdRef,
    oauthProviderRef,
    oauthProviderStorageKey,
    readResponseMessage,
    setAuthError,
    setHasSession,
    setIsRestoringSession,
    setIsSigningIn,
    setUserEmail,
    userEmailStorageKey,
    verificationCode,
  ]);

  const finalizeWithAuthorizationCode = useCallback(
    async (
      authorizationCode: string,
      options?: {
        includeWebRedirectUri?: boolean;
      }
    ) => {
      const oauthRequest: Record<string, unknown> = {
        provider: 'google',
        authorizationCode,
        oauthClientId: GOOGLE_LOGIN_WEB_CLIENT_ID,
      };
      const shouldIncludeRedirectUri = Platform.OS === 'web' || options?.includeWebRedirectUri;
      if (shouldIncludeRedirectUri) {
        oauthRequest.redirectUri = googleOauthRedirectUri;
      }

      const exchangeResponse = await fetchWithRetry(
        resolvePublicApiUrl('/users/create-with-oauth', oauthRequest as CreateUserWithOAuthRequest),
        () => ({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(oauthRequest),
        })
      );

      if (!exchangeResponse.ok) {
        const reason = await exchangeResponse.text();
        console.error('[auth] OAuth exchange failed', exchangeResponse.status, reason);
        throw new Error(reason || 'Failed to complete OAuth exchange.');
      }

      const payload = await exchangeResponse.json();

      if (payload.csrfToken) {
        csrfTokenRef.current = payload.csrfToken;
        await SecureStore.setItemAsync(csrfTokenStorageKey, payload.csrfToken);
      }

      oauthProviderRef.current = 'google';
      await SecureStore.setItemAsync(oauthProviderStorageKey, 'google');
      await applyAuthPayload(payload);
      scheduleRefresh(accessExpiryRef.current);
      setAuthError(null);
    },
    [
      accessExpiryRef,
      applyAuthPayload,
      csrfTokenRef,
      csrfTokenStorageKey,
      fetchWithRetry,
      googleOauthRedirectUri,
      oauthProviderRef,
      oauthProviderStorageKey,
      scheduleRefresh,
      setAuthError,
    ]
  );

  useEffect(() => {
    finalizeWithAuthorizationCodeRef.current = finalizeWithAuthorizationCode;
  }, [finalizeWithAuthorizationCode, finalizeWithAuthorizationCodeRef]);

  const finalizeWithGoogleNativeLoginCredential = useCallback(
    async (credentials: GoogleNativeLoginCredential) => {
      const oauthRequest: Record<string, unknown> = {
        provider: 'google',
      };
      if ('loginIdentityToken' in credentials) {
        oauthRequest.loginIdentityToken = credentials.loginIdentityToken;
      } else {
        oauthRequest.accessToken = credentials.apiAccessToken;
      }

      const exchangeResponse = await fetchWithRetry(
        resolvePublicApiUrl('/users/create-with-oauth', oauthRequest as CreateUserWithOAuthRequest),
        () => ({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(oauthRequest),
        })
      );

      if (!exchangeResponse.ok) {
        const reason = await exchangeResponse.text();
        console.error(
          '[auth] Native Google token exchange failed',
          exchangeResponse.status,
          reason
        );
        throw new Error(reason || 'Failed to complete Google Sign In.');
      }

      const payload = await exchangeResponse.json();

      if (payload.csrfToken) {
        csrfTokenRef.current = payload.csrfToken;
        await SecureStore.setItemAsync(csrfTokenStorageKey, payload.csrfToken);
      }

      oauthProviderRef.current = 'google';
      await SecureStore.setItemAsync(oauthProviderStorageKey, 'google');
      await applyAuthPayload(payload);

      if (payload.sessionId && !payload.refreshToken) {
        setHasSession(true);
        setIsRestoringSession(false);
      }

      scheduleRefresh(accessExpiryRef.current);
      setAuthError(null);
    },
    [
      accessExpiryRef,
      applyAuthPayload,
      csrfTokenRef,
      csrfTokenStorageKey,
      fetchWithRetry,
      oauthProviderRef,
      oauthProviderStorageKey,
      scheduleRefresh,
      setAuthError,
      setHasSession,
      setIsRestoringSession,
    ]
  );

  const finalizeWithFacebookAuthorizationCode = useCallback(
    async (authorizationCode: string) => {
      const oauthRequest: Record<string, unknown> = {
        provider: 'facebook',
        authorizationCode,
        redirectUri: facebookOauthRedirectUri,
      };

      const exchangeResponse = await fetchWithRetry(
        resolvePublicApiUrl('/users/create-with-oauth', oauthRequest as CreateUserWithOAuthRequest),
        () => ({
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...buildAuthHeaders() },
          credentials: 'include',
          body: JSON.stringify(oauthRequest),
        }),
        {
          onRetry: async (_: number, res: Response | undefined) => {
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
        }
      );

      if (!exchangeResponse.ok) {
        const reason = await exchangeResponse.text();
        console.error('[auth] Facebook OAuth exchange failed', exchangeResponse.status, reason);
        throw new Error(reason || 'Failed to complete Facebook Sign In.');
      }

      const payload = await exchangeResponse.json();

      if (payload.csrfToken) {
        csrfTokenRef.current = payload.csrfToken;
        await SecureStore.setItemAsync(csrfTokenStorageKey, payload.csrfToken);
      }

      oauthProviderRef.current = 'facebook';
      await SecureStore.setItemAsync(oauthProviderStorageKey, 'facebook');
      await applyAuthPayload(payload);

      if (payload.sessionId && !payload.refreshToken) {
        setHasSession(true);
        setIsRestoringSession(false);
      }

      scheduleRefresh(accessExpiryRef.current);
      setAuthError(null);
    },
    [
      accessExpiryRef,
      applyAuthPayload,
      buildAuthHeaders,
      csrfTokenRef,
      csrfTokenStorageKey,
      facebookOauthRedirectUri,
      fetchWithRetry,
      oauthProviderRef,
      oauthProviderStorageKey,
      resolvePublicApiUrl,
      refreshAccessTokenSafely,
      scheduleRefresh,
      setAuthError,
      setHasSession,
      setIsRestoringSession,
    ]
  );

  useEffect(() => {
    finalizeWithFacebookAuthorizationCodeRef.current = finalizeWithFacebookAuthorizationCode;
  }, [finalizeWithFacebookAuthorizationCode, finalizeWithFacebookAuthorizationCodeRef]);

  const finalizeWithXOAuth1 = useCallback(
    async (params: {
      oauthToken: string;
      oauthVerifier: string;
      oauthTokenSecret: string;
      apiBaseUrlOverride?: string;
    }) => {
      const exchangeApiBaseUrl = params.apiBaseUrlOverride?.trim() || apiBaseUrl;
      const exchangeResponse = await fetchWithRetry(
        resolvePublicApiUrl(
          '/users/create-with-oauth',
          {
            provider: 'x',
            oauthToken: params.oauthToken,
            oauthVerifier: params.oauthVerifier,
            oauthTokenSecret: params.oauthTokenSecret,
          },
          exchangeApiBaseUrl
        ),
        () => ({
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...buildAuthHeaders() },
          credentials: 'include',
          body: JSON.stringify({
            provider: 'x',
            oauthToken: params.oauthToken,
            oauthVerifier: params.oauthVerifier,
            oauthTokenSecret: params.oauthTokenSecret,
          }),
        }),
        {
          onRetry: async (_: number, res: Response | undefined) => {
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
        }
      );

      if (!exchangeResponse.ok) {
        const reason = await exchangeResponse.text();
        console.error('[auth] X OAuth exchange failed', exchangeResponse.status, reason);
        throw new Error(reason || 'Failed to complete X Sign In.');
      }

      const payload = await exchangeResponse.json();

      if (payload.csrfToken) {
        csrfTokenRef.current = payload.csrfToken;
        await SecureStore.setItemAsync(csrfTokenStorageKey, payload.csrfToken);
      }

      oauthProviderRef.current = 'x';
      await SecureStore.setItemAsync(oauthProviderStorageKey, 'x');
      await SecureStore.deleteItemAsync(xOauthRequestStorageKey);
      pendingXOAuthRequestRef.current = null;
      await applyAuthPayload(payload);

      if (payload.sessionId && !payload.refreshToken) {
        setHasSession(true);
        setIsRestoringSession(false);
      }

      scheduleRefresh(accessExpiryRef.current);
      setAuthError(null);
    },
    [
      accessExpiryRef,
      apiBaseUrl,
      applyAuthPayload,
      buildAuthHeaders,
      csrfTokenRef,
      csrfTokenStorageKey,
      fetchWithRetry,
      oauthProviderRef,
      oauthProviderStorageKey,
      pendingXOAuthRequestRef,
      refreshAccessTokenSafely,
      scheduleRefresh,
      setAuthError,
      setHasSession,
      setIsRestoringSession,
      xOauthRequestStorageKey,
    ]
  );

  useEffect(() => {
    finalizeWithXOAuth1Ref.current = finalizeWithXOAuth1;
  }, [finalizeWithXOAuth1, finalizeWithXOAuth1Ref]);

  const finalizeWithXAuthorizationCode = useCallback(
    async (params: {
      authorizationCode: string;
      codeVerifier: string;
      apiBaseUrlOverride?: string;
    }) => {
      const exchangeApiBaseUrl = params.apiBaseUrlOverride?.trim() || apiBaseUrl;
      const exchangeResponse = await fetchWithRetry(
        resolvePublicApiUrl(
          '/users/create-with-oauth',
          {
            provider: 'x',
            authorizationCode: params.authorizationCode,
            redirectUri: xOauthRedirectUri,
            codeVerifier: params.codeVerifier,
          },
          exchangeApiBaseUrl
        ),
        () => ({
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...buildAuthHeaders() },
          credentials: 'include',
          body: JSON.stringify({
            provider: 'x',
            authorizationCode: params.authorizationCode,
            redirectUri: xOauthRedirectUri,
            codeVerifier: params.codeVerifier,
          }),
        }),
        {
          onRetry: async (_: number, res: Response | undefined) => {
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
        }
      );

      if (!exchangeResponse.ok) {
        const reason = await readResponseMessage(exchangeResponse);
        console.error('[auth] X PKCE exchange failed', exchangeResponse.status, reason);
        throw new Error(reason || 'Failed to complete X Sign In.');
      }

      const payload = await exchangeResponse.json();

      if (payload.csrfToken) {
        csrfTokenRef.current = payload.csrfToken;
        await SecureStore.setItemAsync(csrfTokenStorageKey, payload.csrfToken);
      }

      oauthProviderRef.current = 'x';
      await SecureStore.setItemAsync(oauthProviderStorageKey, 'x');
      await SecureStore.deleteItemAsync(xOauthRequestStorageKey);
      pendingXOAuthRequestRef.current = null;
      await applyAuthPayload(payload);

      if (payload.sessionId && !payload.refreshToken) {
        setHasSession(true);
        setIsRestoringSession(false);
      }

      scheduleRefresh(accessExpiryRef.current);
      setAuthError(null);
    },
    [
      accessExpiryRef,
      apiBaseUrl,
      applyAuthPayload,
      buildAuthHeaders,
      csrfTokenRef,
      csrfTokenStorageKey,
      fetchWithRetry,
      oauthProviderRef,
      oauthProviderStorageKey,
      pendingXOAuthRequestRef,
      readResponseMessage,
      refreshAccessTokenSafely,
      scheduleRefresh,
      setAuthError,
      setHasSession,
      setIsRestoringSession,
      xOauthRedirectUri,
      xOauthRequestStorageKey,
    ]
  );

  useEffect(() => {
    finalizeWithXAuthorizationCodeRef.current = finalizeWithXAuthorizationCode;
  }, [finalizeWithXAuthorizationCode, finalizeWithXAuthorizationCodeRef]);

  const finalizeWithAppleAuth = useCallback(
    async (params: {
      identityToken: string;
      authorizationCode?: string;
      firstName?: string;
      lastName?: string;
    }) => {
      const oauthRequest: Record<string, unknown> = {
        provider: 'apple',
        identityToken: params.identityToken,
        authorizationCode: params.authorizationCode,
        redirectUri: appleOauthRedirectUri,
        firstName: params.firstName,
        lastName: params.lastName,
      };
      const exchangeResponse = await fetchWithRetry(
        resolvePublicApiUrl('/users/create-with-oauth', oauthRequest as CreateUserWithOAuthRequest),
        () => ({
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...buildAuthHeaders() },
          credentials: 'include',
          body: JSON.stringify(oauthRequest),
        }),
        {
          onRetry: async (_: number, res: Response | undefined) => {
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
        }
      );

      if (!exchangeResponse.ok) {
        const reason = await exchangeResponse.text();
        console.error('[auth] Apple OAuth exchange failed', exchangeResponse.status, reason);
        throw new Error(reason || 'Failed to complete Apple Sign In.');
      }

      const payload = await exchangeResponse.json();
      console.log('[auth] Apple OAuth exchange successful, applying auth payload...', {
        hasSessionId: !!payload.sessionId,
        hasRefreshToken: !!payload.refreshToken,
        hasCsrfToken: !!payload.csrfToken,
      });

      if (payload.csrfToken) {
        csrfTokenRef.current = payload.csrfToken;
        await SecureStore.setItemAsync(csrfTokenStorageKey, payload.csrfToken);
        console.log('[auth] CSRF token extracted and stored');
      } else {
        console.warn('[auth] No CSRF token found in Apple OAuth response');
      }

      oauthProviderRef.current = 'apple';
      await SecureStore.setItemAsync(oauthProviderStorageKey, 'apple');
      await applyAuthPayload(payload);

      if (payload.sessionId && !payload.refreshToken) {
        console.log('[auth] Apple Sign In: no refresh token, but session is valid via sessionId');
        setHasSession(true);
        setIsRestoringSession(false);
      }

      scheduleRefresh(accessExpiryRef.current);
      setAuthError(null);
      if (__DEV__) {
        console.log('[auth] Apple OAuth exchange succeeded, auth state updated.');
      }
    },
    [
      accessExpiryRef,
      apiBaseUrl,
      appleOauthRedirectUri,
      applyAuthPayload,
      buildAuthHeaders,
      csrfTokenRef,
      csrfTokenStorageKey,
      fetchWithRetry,
      oauthProviderRef,
      oauthProviderStorageKey,
      refreshAccessTokenSafely,
      scheduleRefresh,
      setAuthError,
      setHasSession,
      setIsRestoringSession,
    ]
  );

  const handleSignIn = useCallback(async () => {
    try {
      const isAndroid = Platform.OS === 'android';
      pendingGoogleBrowserOAuthStateRef.current = null;
      setAuthError(null);
      setIsSigningIn(true);
      logAppEvent('signin_started', { provider: 'google' });

      if (isAndroid && GoogleSignin.hasPlayServices) {
        await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
      }

      const resetGoogleSignInState = async (): Promise<void> => {
        try {
          if (typeof (GoogleSignin as any).revokeAccess === 'function') {
            await (GoogleSignin as any).revokeAccess();
          }
        } catch (revokeError) {
          console.warn('[auth] revokeAccess failed during retry path', revokeError);
        }
        try {
          await GoogleSignin.signOut();
        } catch (signOutError) {
          console.warn('[auth] signOut failed during retry path', signOutError);
        }
      };

      const hasPreviousGoogleGrant = (() => {
        try {
          return typeof (GoogleSignin as any).hasPreviousSignIn === 'function'
            ? Boolean((GoogleSignin as any).hasPreviousSignIn())
            : false;
        } catch (grantCheckError) {
          console.warn('[auth] Failed to inspect previous Google sign-in state', grantCheckError);
          return false;
        }
      })();

      if (hasPreviousGoogleGrant) {
        console.log('[auth] Clearing previous Google grant before sign-in to avoid stale scopes');
        await resetGoogleSignInState();
      }

      const runGoogleSignIn = async () => {
        const account = await GoogleSignin.signIn();
        const parsed = parseGoogleSignInResult(account);
        console.log('[auth] Google account result', {
          hasIdToken: Boolean(parsed.idToken),
          hasAccessTokenFallback: typeof (GoogleSignin as any).getTokens === 'function',
          hasServerAuthCode: Boolean(parsed.serverAuthCode),
          hasEmail: Boolean(parsed.email),
          isCancelled: parsed.isCancelled,
        });
        return parsed;
      };
      const getNativeGoogleAccessToken = async (): Promise<string | null> => {
        try {
          const tokens = await (GoogleSignin as any).getTokens?.();
          const accessToken =
            typeof tokens?.accessToken === 'string' && tokens.accessToken.trim().length > 0
              ? tokens.accessToken.trim()
              : null;
          return accessToken;
        } catch (tokenError) {
          console.warn('[auth] Failed to read native Google access token', tokenError);
          return null;
        }
      };

      let signInResult: GoogleSignInResult;
      try {
        signInResult = await runGoogleSignIn();
      } catch (initialError) {
        const diagnostics = describeGoogleSignInError(initialError);
        const shouldRetryWithReset =
          isAndroid && (diagnostics.isInternalError || diagnostics.isServiceInvalid);
        if (!shouldRetryWithReset) {
          throw initialError;
        }
        console.warn('[auth] Google sign-in failed on first attempt; retrying after reset', {
          code: diagnostics.code,
          message: diagnostics.message,
          isInternalError: diagnostics.isInternalError,
          isServiceInvalid: diagnostics.isServiceInvalid,
        });
        await resetGoogleSignInState();
        signInResult = await runGoogleSignIn();
      }

      if (signInResult.isCancelled) {
        const cancelError = new Error('Sign-in was cancelled before completion.') as Error & {
          code?: string;
        };
        cancelError.code = statusCodes.SIGN_IN_CANCELLED;
        throw cancelError;
      }

      let nativeGoogleAccessToken = await getNativeGoogleAccessToken();

      if (!signInResult.idToken && !nativeGoogleAccessToken) {
        console.warn(
          '[auth] Missing Google identity token and access token on first attempt; retrying once'
        );
        await resetGoogleSignInState();
        signInResult = await runGoogleSignIn();
        nativeGoogleAccessToken = await getNativeGoogleAccessToken();
      }

      if (signInResult.isCancelled) {
        const cancelError = new Error('Sign-in was cancelled before completion.') as Error & {
          code?: string;
        };
        cancelError.code = statusCodes.SIGN_IN_CANCELLED;
        throw cancelError;
      }

      if (!signInResult.idToken && !nativeGoogleAccessToken) {
        console.warn('[auth] Missing native Google token in Google sign-in response', {
          hasServerAuthCode: signInResult.hasRootServerAuthCode,
          hasDataServerAuthCode: signInResult.hasNestedServerAuthCode,
          hasRootIdToken: signInResult.hasRootIdToken,
          hasNestedIdToken: signInResult.hasNestedIdToken,
        });
        throw new Error('Google Sign-In did not return a usable login token. Please try again.');
      }

      if (signInResult.email) {
        setUserEmail(signInResult.email);
      }

      if (signInResult.serverAuthCode) {
        try {
          await finalizeWithAuthorizationCode(signInResult.serverAuthCode);
        } catch (authorizationCodeError) {
          if (!signInResult.idToken && !nativeGoogleAccessToken) {
            throw authorizationCodeError;
          }
          console.warn(
            '[auth] Google server auth code exchange failed; retrying with native token fallback'
          );
          if (signInResult.idToken) {
            try {
              await finalizeWithGoogleNativeLoginCredential({
                loginIdentityToken: signInResult.idToken,
              });
            } catch (identityTokenError) {
              if (
                !nativeGoogleAccessToken ||
                !isInvalidGoogleIdentityTokenExchangeError(identityTokenError)
              ) {
                throw identityTokenError;
              }
              console.warn(
                '[auth] Google identity token exchange failed; retrying with native access token fallback'
              );
              await finalizeWithGoogleNativeLoginCredential({
                apiAccessToken: nativeGoogleAccessToken,
              });
            }
          } else {
            await finalizeWithGoogleNativeLoginCredential({
              apiAccessToken: nativeGoogleAccessToken!,
            });
          }
        }
      } else if (signInResult.idToken) {
        try {
          await finalizeWithGoogleNativeLoginCredential({
            loginIdentityToken: signInResult.idToken,
          });
        } catch (identityTokenError) {
          if (
            !nativeGoogleAccessToken ||
            !isInvalidGoogleIdentityTokenExchangeError(identityTokenError)
          ) {
            throw identityTokenError;
          }
          console.warn(
            '[auth] Google identity token exchange failed; retrying with native access token fallback'
          );
          await finalizeWithGoogleNativeLoginCredential({
            apiAccessToken: nativeGoogleAccessToken,
          });
        }
      } else {
        await finalizeWithGoogleNativeLoginCredential({
          apiAccessToken: nativeGoogleAccessToken!,
        });
      }
      logAppEvent('signin_completed', { provider: 'google' });
    } catch (error: any) {
      const diagnostics = describeGoogleSignInError(error);
      if (error?.code === statusCodes.SIGN_IN_CANCELLED) {
        setAuthError('Sign-in was cancelled before completion.');
        logAppEvent('signin_cancelled', { provider: 'google' });
      } else if (error?.code === statusCodes.IN_PROGRESS) {
        setAuthError('A sign-in attempt is already in progress.');
        logAppEvent('signin_blocked', { provider: 'google', reason: 'in_progress' });
      } else if (error?.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) {
        setAuthError('Google Play Services are not available.');
        logAppEvent('signin_failed', {
          provider: 'google',
          reason: 'play_services_unavailable',
        });
      } else if (diagnostics.isDeveloperError || diagnostics.isServiceInvalid) {
        setAuthError(
          'Google Sign-In configuration error (DEVELOPER_ERROR). Check Play signing SHA-1/256 and Android OAuth client setup.'
        );
        logAppEvent('signin_failed', {
          provider: 'google',
          reason: diagnostics.isDeveloperError ? 'developer_error' : 'service_invalid',
        });
      } else if (diagnostics.isInternalError) {
        setAuthError(
          'Google Sign-In failed with INTERNAL_ERROR. Verify Play Services and Google OAuth Android client/signing fingerprints.'
        );
        logAppEvent('signin_failed', {
          provider: 'google',
          reason: 'internal_error',
        });
      } else {
        console.error('Sign-in failed', error);
        setAuthError(
          error instanceof Error ? error.message : 'Unable to sign in. Please try again later.'
        );
        logAppEvent('signin_failed', {
          provider: 'google',
          reason: error instanceof Error ? error.name : 'unknown',
        });
      }
    } finally {
      setIsSigningIn(false);
    }
  }, [
    describeGoogleSignInError,
    finalizeWithGoogleNativeLoginCredential,
    logAppEvent,
    setAuthError,
    setIsSigningIn,
    setUserEmail,
  ]);

  const handleAppleSignIn = useCallback(async () => {
    if (Platform.OS !== 'ios') {
      setAuthError('Apple Sign In is only available on iOS. Please use Google Sign In.');
      logAppEvent('signin_failed', { provider: 'apple', reason: 'unsupported_platform' });
      return;
    }

    const isAvailable = await AppleAuthentication.isAvailableAsync();

    if (!isAvailable) {
      setAuthError('Apple Sign In is not available on this device.');
      logAppEvent('signin_failed', { provider: 'apple', reason: 'not_available' });
      return;
    }

    try {
      setAuthError(null);
      setIsSigningIn(true);
      logAppEvent('signin_started', { provider: 'apple' });

      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
      });

      if (!credential.identityToken) {
        throw new Error('No identity token returned from Apple Sign In.');
      }

      const firstName = credential.fullName?.givenName ?? undefined;
      const lastName = credential.fullName?.familyName ?? undefined;

      if (credential.email) {
        setUserEmail(credential.email);
      }

      await finalizeWithAppleAuth({
        identityToken: credential.identityToken,
        authorizationCode: credential.authorizationCode ?? undefined,
        firstName,
        lastName,
      });
      logAppEvent('signin_completed', { provider: 'apple' });
    } catch (error: any) {
      if (error?.code === 'ERR_REQUEST_CANCELED') {
        setAuthError('Apple Sign In was cancelled.');
        logAppEvent('signin_cancelled', { provider: 'apple' });
      } else {
        console.error('[auth] Apple Sign In failed:', error);
        setAuthError(
          error instanceof Error ? error.message : 'Unable to sign in with Apple. Please try again.'
        );
        logAppEvent('signin_failed', {
          provider: 'apple',
          reason: error instanceof Error ? error.name : 'unknown',
        });
      }
    } finally {
      setIsSigningIn(false);
    }
  }, [finalizeWithAppleAuth, logAppEvent, setAuthError, setIsSigningIn, setUserEmail]);

  const handleFacebookSignIn = useCallback(async () => {
    if (!facebookAppId) {
      setAuthError(
        'Facebook Sign In is not configured. Set EXPO_PUBLIC_FACEBOOK_APP_ID or EXPO_PUBLIC_META_APP_ID.'
      );
      logAppEvent('signin_failed', { provider: 'facebook', reason: 'missing_facebook_app_id' });
      return;
    }

    try {
      setAuthError(null);
      setIsSigningIn(true);
      logAppEvent('signin_started', { provider: 'facebook' });

      const state = createNativeFacebookOAuthState();
      pendingFacebookBrowserOAuthStateRef.current = {
        value: state,
        createdAtMs: Date.now(),
      };

      const authUrl = buildNativeFacebookOAuthAuthorizeUrl(state);
      await Linking.openURL(authUrl);
      setIsSigningIn(false);
    } catch (error) {
      console.error('[auth] Facebook Sign In failed to start', error);
      pendingFacebookBrowserOAuthStateRef.current = null;
      setAuthError(
        error instanceof Error
          ? error.message
          : 'Unable to start Facebook Sign In. Please try again.'
      );
      logAppEvent('signin_failed', {
        provider: 'facebook',
        reason: error instanceof Error ? error.name : 'unknown',
      });
      setIsSigningIn(false);
    }
  }, [
    buildNativeFacebookOAuthAuthorizeUrl,
    createNativeFacebookOAuthState,
    facebookAppId,
    logAppEvent,
    pendingFacebookBrowserOAuthStateRef,
    setAuthError,
    setIsSigningIn,
  ]);

  const handleXSignIn = useCallback(async () => {
    try {
      setAuthError(null);
      setIsSigningIn(true);
      logAppEvent('signin_started', { provider: 'x' });
      let clientConfigResponse: Response | null = null;
      let clientConfigError: unknown = null;
      try {
        clientConfigResponse = await fetchWithRetry(
          resolvePublicApiUrl('/users/oauth/x/client-config', {}),
          () => ({
            method: 'GET',
            headers: buildAuthHeaders(),
            credentials: 'include',
          })
        );
      } catch (error) {
        clientConfigError = error;
        console.warn('[auth] X client-config request failed, falling back to request-token flow', {
          apiBaseUrl,
          error: error instanceof Error ? error.message : String(error),
        });
      }

      if (clientConfigResponse?.ok) {
        try {
          const clientConfigPayload = (await clientConfigResponse.json()) as {
            clientId?: string;
          };
          const clientId = clientConfigPayload.clientId?.trim();

          if (!clientId) {
            throw new Error('X Sign In client configuration was missing a clientId.');
          }

          const state = createOAuthNonce();
          const codeVerifier = createXPkceCodeVerifier();
          const codeChallenge = await createXPkceCodeChallenge(codeVerifier);
          const authUrl = buildXPkceAuthorizeUrl({
            clientId,
            redirectUri: xOauthRedirectUri,
            state,
            codeChallenge,
          });

          pendingXOAuthRequestRef.current = {
            flow: 'pkce',
            state,
            codeVerifier,
            createdAtMs: Date.now(),
            apiBaseUrl,
          };
          await SecureStore.setItemAsync(
            xOauthRequestStorageKey,
            JSON.stringify(pendingXOAuthRequestRef.current)
          );

          await Linking.openURL(authUrl);
          setIsSigningIn(false);
          return;
        } catch (error) {
          clientConfigError = error;
          console.warn('[auth] X PKCE startup failed, falling back to request-token flow', {
            apiBaseUrl,
            error: error instanceof Error ? error.message : String(error),
          });
          pendingXOAuthRequestRef.current = null;
          await SecureStore.deleteItemAsync(xOauthRequestStorageKey);
        }
      }

      let requestTokenResponse: Response;
      try {
        requestTokenResponse = await fetchWithRetry(
          resolvePublicApiUrl('/users/oauth/x/request-token', {
            callbackUrl: xOauthRedirectUri,
          }),
          () => ({
            method: 'GET',
            headers: buildAuthHeaders(),
            credentials: 'include',
          })
        );
      } catch (error) {
        if (isNetworkFetchError(error)) {
          throw createDevApiNetworkError(apiBaseUrl, 'X Sign In');
        }
        throw error;
      }

      if (!requestTokenResponse.ok) {
        const configReason = clientConfigResponse
          ? await readResponseMessage(clientConfigResponse)
          : clientConfigError instanceof Error
            ? clientConfigError.message
            : '';
        const requestTokenReason = await readResponseMessage(requestTokenResponse);
        console.error('[auth] X startup failed', {
          apiBaseUrl,
          clientConfigStatus: clientConfigResponse?.status ?? null,
          clientConfigReason: configReason,
          requestTokenStatus: requestTokenResponse.status,
          requestTokenReason,
        });
        throw new Error(requestTokenReason || configReason || 'Unable to start X Sign In.');
      }

      const payload = (await requestTokenResponse.json()) as {
        oauthToken?: string;
        oauthTokenSecret?: string;
        authUrl?: string;
      };
      const oauthToken = payload.oauthToken?.trim();
      const oauthTokenSecret = payload.oauthTokenSecret?.trim();
      const authUrl = payload.authUrl?.trim();

      if (!oauthToken || !oauthTokenSecret || !authUrl) {
        throw new Error('X Sign In did not return the required request token details.');
      }

      pendingXOAuthRequestRef.current = {
        flow: 'oauth1',
        oauthToken,
        oauthTokenSecret,
        createdAtMs: Date.now(),
        apiBaseUrl,
      };
      await SecureStore.setItemAsync(
        xOauthRequestStorageKey,
        JSON.stringify(pendingXOAuthRequestRef.current)
      );

      await Linking.openURL(authUrl);
      setIsSigningIn(false);
    } catch (error) {
      console.error('[auth] X Sign In failed to start', error);
      pendingXOAuthRequestRef.current = null;
      await SecureStore.deleteItemAsync(xOauthRequestStorageKey);
      setAuthError(
        error instanceof Error ? error.message : 'Unable to start X Sign In. Please try again.'
      );
      logAppEvent('signin_failed', {
        provider: 'x',
        reason: error instanceof Error ? error.name : 'unknown',
      });
      setIsSigningIn(false);
    }
  }, [
    apiBaseUrl,
    buildAuthHeaders,
    fetchWithRetry,
    logAppEvent,
    pendingXOAuthRequestRef,
    readResponseMessage,
    setAuthError,
    setIsSigningIn,
    xOauthRedirectUri,
    xOauthRequestStorageKey,
  ]);

  return {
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
