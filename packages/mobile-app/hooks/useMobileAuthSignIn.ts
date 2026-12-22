import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Keyboard, Platform } from 'react-native';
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
import { saveDevSignInIntent } from '../auth/devSignInIntent';
import { resolveRuntimeGoogleLoginPolicy } from '../auth/googleLoginRuntimePolicy';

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
  idToken: string | null;
  email: string | null;
  hasRootIdToken: boolean;
  hasNestedIdToken: boolean;
  isCancelled: boolean;
};

// Names the way in that still works; the technical cause goes to the log and Analytics.
const GOOGLE_SIGN_IN_UNAVAILABLE =
  "Google sign-in isn't working on this phone right now. Continue with email instead.";

/** What Analytics needs to tell why someone could not sign in. */
const signInFailure = (error: unknown) => {
  const { code, name, message, status } = (error ?? {}) as {
    code?: unknown; name?: unknown; message?: unknown; status?: unknown;
  };
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  return {
    reason: text(code) || text(name) || 'unknown',
    error_message: text(message) || text(error) || text(code) || 'no error text',
    ...(typeof status === 'number' ? { error_status: status } : {}),
  };
};

type GoogleNativeLoginCredential = { loginIdentityToken: string };

const parseGoogleSignInResult = (value: unknown): GoogleSignInResult => {
  const accountAny = value as {
    idToken?: unknown;
    type?: unknown;
    user?: { email?: string | null };
    data?: {
      idToken?: unknown;
      type?: unknown;
      user?: { email?: string | null };
    };
  } | null;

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
    idToken,
    email,
    hasRootIdToken: typeof accountAny?.idToken === 'string',
    hasNestedIdToken: typeof accountAny?.data?.idToken === 'string',
    isCancelled: signInType === 'cancelled',
  };
};

// The login screen shows the Terms notice; continuing records the declaration.
async function mobileSignupDeclaration() {
  return 'age-and-terms-2026-12-14' as const;
}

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
    xOauthRedirectUri,
    logAppEvent,
    describeGoogleSignInError,
    createNativeFacebookOAuthState,
    buildNativeFacebookOAuthAuthorizeUrl,
  } = props;
  const restored = props.restoredSignInIntent;
  const [emailAddress, setEmailAddress] = useState<string>(restored?.stage === 'code' ? restored.email : '');
  const [verificationCode, setVerificationCode] = useState('');
  const [isEmailLoginVisible, setIsEmailLoginVisible] = useState(restored?.stage === 'email' || restored?.stage === 'code');
  const [isEmailCodeSent, setIsEmailCodeSent] = useState(restored?.stage === 'code');
  const emailRequestRevision = useRef(0);
  const [isEmailIneligible, setIsEmailIneligible] = useState(false);
  const [hasRequestedDemoAccess, setHasRequestedDemoAccess] = useState(false);
  const [emailDebugCodeHint, setEmailDebugCodeHint] = useState<string | null>(null);
  const emailVerifyInFlight = useRef(false);
  const previousEmailCodeInput = useRef('');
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
    saveDevSignInIntent({ stage: 'email' });
    setAuthError(null);
    setIsSigningIn(false);
    setIsEmailLoginVisible(true);
  }, [setAuthError, setIsSigningIn]);

  const handleEmailLoginDismiss = useCallback(() => {
    emailRequestRevision.current++;
    saveDevSignInIntent({ stage: 'account' });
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
      emailRequestRevision.current++;
      if (isEmailCodeSent) saveDevSignInIntent({ stage: 'email' });
      setEmailAddress(value);
      setIsEmailCodeSent(false);
      setIsEmailIneligible(false);
      setHasRequestedDemoAccess(false);
      setEmailDebugCodeHint(null);
      setVerificationCode('');
      setAuthError(null);
    },
    [isEmailCodeSent, setAuthError]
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
    const revision = ++emailRequestRevision.current;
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
      if (revision !== emailRequestRevision.current) return;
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
      })) as { debugCode?: string; expiresInSeconds?: number } | undefined;
      if (revision !== emailRequestRevision.current) return;
      saveDevSignInIntent({ stage: 'code', email: normalizedEmail }, requestPayload?.expiresInSeconds);

      setEmailAddress(normalizedEmail);
      setIsEmailIneligible(false);
      setIsEmailCodeSent(true);
      previousEmailCodeInput.current = '';
      setEmailDebugCodeHint(
        typeof requestPayload?.debugCode === 'string' && requestPayload.debugCode.trim().length > 0
          ? `Dev code: ${requestPayload.debugCode.trim()}`
          : null
      );
      setVerificationCode('');
      logAppEvent('signin_email_code_requested', {});
    } catch (error) {
      if (revision !== emailRequestRevision.current) return;
      const displayError = getEmailAuthDisplayError(
        error,
        apiBaseUrl,
        'Email sign in',
        'Unable to send verification code.'
      );
      setAuthError(displayError);
      logAppEvent('signin_failed', {
        provider: 'email',
        ...signInFailure(error),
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

  const handleVerifyEmailCode = useCallback(async (code: string = verificationCode) => {
    if (emailVerifyInFlight.current) {
      return;
    }
    const normalizedEmail = emailAddress.trim().toLowerCase();
    const normalizedCode = code.trim();
    if (!normalizedEmail || !normalizedCode) {
      setAuthError('Email and code are required.');
      return;
    }

    try {
      emailVerifyInFlight.current = true;
      setAuthError(null);
      setIsSigningIn(true);
      const payload = await fetchEmailAuth('/auth/email/verify-code', {
        signupDeclaration: await mobileSignupDeclaration(),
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
      saveDevSignInIntent(null);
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
        ...signInFailure(error),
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

  const handleEmailVerificationCodeChange = useCallback(
    (value: string) => {
      const normalized = value.replace(/\D+/g, '').slice(0, 6);
      if (normalized === previousEmailCodeInput.current) return;
      previousEmailCodeInput.current = normalized;
      setVerificationCode(normalized);
      setAuthError(null);
      if (isEmailCodeSent && normalized.length === 6) {
        void handleVerifyEmailCode(normalized);
      }
    },
    [handleVerifyEmailCode, isEmailCodeSent, setAuthError]
  );

  const finalizeWithAuthorizationCode = useCallback(
    async (
      authorizationCode: string,
      options?: {
        includeWebRedirectUri?: boolean;
      }
    ) => {
      const oauthRequest: Record<string, unknown> = {
        signupDeclaration: await mobileSignupDeclaration(),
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
        signupDeclaration: await mobileSignupDeclaration(),
        provider: 'google',
        loginIdentityToken: credentials.loginIdentityToken,
      };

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
        signupDeclaration: await mobileSignupDeclaration(),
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
      const signupDeclaration = await mobileSignupDeclaration();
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
            signupDeclaration,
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
      const signupDeclaration = await mobileSignupDeclaration();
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
            signupDeclaration,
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
        signupDeclaration: await mobileSignupDeclaration(),
        provider: 'apple',
        identityToken: params.identityToken,
        authorizationCode: params.authorizationCode,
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
        const payload = exchangeResponse.status === 403 ? await exchangeResponse.json().catch(() => null) : null;
        throw new Error(payload?.error === 'Invitation required'
          ? 'Ask a team administrator for an invitation to Aglit.'
          : 'Unable to finish signing in to Aglit with Apple. Please try again.');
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
      Keyboard.dismiss();
      const isAndroid = Platform.OS === 'android';
      pendingGoogleBrowserOAuthStateRef.current = null;
      setAuthError(null);
      setIsSigningIn(true);
      logAppEvent('signin_started', { provider: 'google' });

      const googleLoginPolicy = resolveRuntimeGoogleLoginPolicy(Platform.OS);
      const requiredGoogleLoginClientId = googleLoginPolicy.loginClientId;
      console.log('[auth] Starting native Google login', {
        platform: Platform.OS,
        loginClientId: requiredGoogleLoginClientId,
        scopes: googleLoginPolicy.configure.scopes,
        offlineAccess: googleLoginPolicy.configure.offlineAccess,
      });

      if (isAndroid && GoogleSignin.hasPlayServices) {
        await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
      }

      // Reuse the SDK's existing account grant. A normal sign-in must not revoke
      // the user's Google authorization or sign them out first.
      const runGoogleSignIn = async () => {
        const account = await GoogleSignin.signIn();
        const parsed = parseGoogleSignInResult(account);
        console.log('[auth] Google account result', {
          hasIdToken: Boolean(parsed.idToken),
          hasEmail: Boolean(parsed.email),
          isCancelled: parsed.isCancelled,
        });
        return parsed;
      };

      const signInResult: GoogleSignInResult = await runGoogleSignIn();

      if (signInResult.isCancelled) {
        const cancelError = new Error('Sign-in was cancelled before completion.') as Error & {
          code?: string;
        };
        cancelError.code = statusCodes.SIGN_IN_CANCELLED;
        throw cancelError;
      }

      if (!signInResult.idToken) {
        throw new Error(
          'Google Sign-In did not return an identity token. Check the native login OAuth client configuration.'
        );
      }

      if (signInResult.email) {
        setUserEmail(signInResult.email);
      }

      await finalizeWithGoogleNativeLoginCredential({
        loginIdentityToken: signInResult.idToken,
      });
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
        setAuthError(GOOGLE_SIGN_IN_UNAVAILABLE);
        logAppEvent('signin_failed', {
          provider: 'google',
          ...signInFailure(error),
          reason: 'play_services_unavailable',
        });
      } else if (diagnostics.isDeveloperError || diagnostics.isServiceInvalid) {
        console.error('[auth] Google sign-in is misconfigured for this build', diagnostics.raw);
        setAuthError(GOOGLE_SIGN_IN_UNAVAILABLE);
        logAppEvent('signin_failed', {
          provider: 'google',
          ...signInFailure(error),
          reason: diagnostics.isDeveloperError ? 'developer_error' : 'service_invalid',
        });
      } else if (diagnostics.isInternalError) {
        console.error('[auth] Google sign-in internal error', diagnostics.raw);
        setAuthError(GOOGLE_SIGN_IN_UNAVAILABLE);
        logAppEvent('signin_failed', {
          provider: 'google',
          ...signInFailure(error),
          reason: 'internal_error',
        });
      } else {
        console.error('Sign-in failed', error);
        setAuthError(
          error instanceof Error ? error.message : 'Unable to sign in. Please try again later.'
        );
        logAppEvent('signin_failed', {
          provider: 'google',
          ...signInFailure(error),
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
        requestedScopes: [AppleAuthentication.AppleAuthenticationScope.EMAIL],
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
          ...signInFailure(error),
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
        ...signInFailure(error),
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
        ...signInFailure(error),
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
