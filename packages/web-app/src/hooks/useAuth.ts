import { privateDevAccountValue } from '../../../types/src/private-dev-account';
import { useCallback, useEffect, useState } from 'react';
import type { PublicApiUserResponse } from '@aglit-ai/public-api-client';
import { getLocalOAuthCallbackOrigin, isLoopbackHostname } from '@aglit-ai/types';
import { clearAglitCookies } from '../utils/fetchWithAuth';
import { clearRemoteSession } from '../utils/remoteSessionApi';
import { clearAllSigningKeys } from '../utils/requestSigning';
import { setAnalyticsUserIdentity } from '../utils/analytics';
import { webPublicApiClient, webPublicApiSecurity, setWebRemoteAuthenticatedAccount } from '../lib/publicApiClient';
import { publicWebUrl, publicWebSetting } from '../publicWebEnvironment';
import { APP_ORIGIN, DOMAIN_NAME, isLocalWebAppHost, isLocalWebDevHost } from '../config';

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
  isLoading: boolean;
  authCheckUnavailable: boolean;
  /** The mount-time session check was skipped for an anonymous website visitor. */
  authCheckSkipped: boolean;
  isAuthenticated: boolean;
  signIn: (loginHint?: string) => void;
  signInWithFacebook: () => void;
  signInWithX: () => Promise<void>;
  signInWithApple: () => void;
  signOut: () => Promise<void>;
  checkAuth: () => Promise<void>;
}

const OAUTH_STATE_COOKIE_NAME = 'oauth_state';
const OAUTH_STATE_TTL_SECONDS = 5 * 60;
const X_REQUEST_TOKEN_SECRET_STORAGE_KEY = 'oauth_x_request_token_secrets';
// Not a credential: only says this browser signed in before. The website host
// cannot read the Console's session cookie, so it reads this instead.
const SESSION_HINT_COOKIE_NAME = 'aglit_session_hint';
const SESSION_HINT_TTL_SECONDS = 400 * 24 * 60 * 60;

// Google OAuth configuration - loaded from env (root .env.shared), falls back to production
export const GOOGLE_CLIENT_ID = publicWebSetting('VITE_GOOGLE_WEB_CLIENT_ID') || privateDevAccountValue('googleLoginClientId',
  import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID ||
  '457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com');
// Apple OAuth configuration - Services ID configured in Apple Developer Portal
const APPLE_CLIENT_ID = publicWebSetting('VITE_APPLE_CLIENT_ID') || privateDevAccountValue('appleClientId', import.meta.env.VITE_APPLE_CLIENT_ID || 'ai.aglit.signin');
const FACEBOOK_APP_ID =
  import.meta.env.VITE_FACEBOOK_APP_ID || import.meta.env.VITE_META_APP_ID || '1457037565868722';
// Default redirect base for OAuth callbacks
const DEFAULT_REDIRECT_BASE = APP_ORIGIN;
const OAUTH_CALLBACK_PATH = '/oauth/callback';
const APPLE_OAUTH_CALLBACK_PATH = '/auth/apple/callback';
const FACEBOOK_WEB_STATE_PREFIX = 'facebook::';
const HOST_COOKIE_DOMAINS = [DOMAIN_NAME, 'aglit.app', 'aglit.test'] as const;

const isBrowser = typeof window !== 'undefined';

export const getAppProtocolScheme = (): string => {
  const configuredScheme =
    typeof import.meta !== 'undefined' ? (import.meta.env?.VITE_APP_SCHEME ?? '').trim() : '';
  if (configuredScheme.length > 0) {
    return configuredScheme;
  }

  if (!isBrowser) {
    return 'aglit-ai';
  }

  const { hostname } = window.location;
  return isLocalWebAppHost(hostname) || isLoopbackHostname(hostname) ? 'aglit-ai-dev' : 'aglit-ai';
};

export const getAppProtocolPrefix = (): string => `${getAppProtocolScheme()}://`;

const getCookieDomain = (): string | undefined => {
  if (!isBrowser) {
    return undefined;
  }
  const hostname = window.location.hostname.toLowerCase();
  const domain = HOST_COOKIE_DOMAINS.find(
    candidate => hostname === candidate || hostname.endsWith(`.${candidate}`)
  );
  return domain ? `.${domain}` : undefined;
};

const isSecureContext = () => isBrowser && window.location.protocol === 'https:';

const writeCookie = (name: string, value: string, maxAgeSeconds?: number) => {
  if (!isBrowser) {
    return;
  }
  const attributes = ['path=/', 'SameSite=Lax'];
  if (typeof maxAgeSeconds === 'number') {
    attributes.push(`Max-Age=${maxAgeSeconds}`);
  }
  const domain = getCookieDomain();
  if (domain) {
    attributes.push(`Domain=${domain}`);
  }
  if (isSecureContext()) {
    attributes.push('Secure');
  }
  document.cookie = `${name}=${encodeURIComponent(value)}; ${attributes.join('; ')}`;
};

const deleteCookie = (name: string) => {
  writeCookie(name, '', 0);
};

const readCookie = (name: string): string | null => {
  if (!isBrowser) {
    return null;
  }
  const pattern = new RegExp(`(?:^|; )${name.replace(/[-[\]/{}()*+?.\\^$|]/g, '\\$&')}=([^;]*)`);
  const match = document.cookie.match(pattern);
  if (!match) return null;
  try { return decodeURIComponent(match[1]); } catch { return null; }
};

const storeOAuthState = (state: string) => {
  // A legacy host-only cookie can shadow the domain cookie after switching
  // methods. Replace only this flow cookie; authenticated sessions are untouched.
  if (isBrowser) {
    document.cookie = `oauth_state=; path=/; SameSite=Lax; Max-Age=0${isSecureContext() ? '; Secure' : ''}`;
  }
  writeCookie(OAUTH_STATE_COOKIE_NAME, state, OAUTH_STATE_TTL_SECONDS);
};

const readXRequestTokenSecrets = (): Record<string, string> => {
  if (!isBrowser) {
    return {};
  }

  try {
    const rawValue = window.sessionStorage.getItem(X_REQUEST_TOKEN_SECRET_STORAGE_KEY);
    if (!rawValue) {
      return {};
    }

    const parsed = JSON.parse(rawValue) as Record<string, string> | null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (error) {
    console.warn('[useAuth] Failed to read X request-token secrets from sessionStorage:', error);
    return {};
  }
};

const storeXRequestTokenSecret = (oauthToken: string, oauthTokenSecret: string) => {
  if (!isBrowser) {
    return;
  }

  const nextSecrets = {
    ...readXRequestTokenSecrets(),
    [oauthToken]: oauthTokenSecret,
  };
  window.sessionStorage.setItem(X_REQUEST_TOKEN_SECRET_STORAGE_KEY, JSON.stringify(nextSecrets));
};

export const consumeOAuthState = (expectedState?: string): string | null => {
  const value = readCookie(OAUTH_STATE_COOKIE_NAME);
  // A stale callback must not consume a newer pending attempt.
  if (expectedState !== undefined && value !== expectedState) return null;
  if (value) {
    deleteCookie(OAUTH_STATE_COOKIE_NAME);
  }
  return value;
};

export const consumeXRequestTokenSecret = (oauthToken: string): string | null => {
  if (!isBrowser) {
    return null;
  }

  const secrets = readXRequestTokenSecrets();
  const value = typeof secrets[oauthToken] === 'string' ? secrets[oauthToken] : null;
  if (!value) {
    return null;
  }

  delete secrets[oauthToken];
  if (Object.keys(secrets).length === 0) {
    window.sessionStorage.removeItem(X_REQUEST_TOKEN_SECRET_STORAGE_KEY);
  } else {
    window.sessionStorage.setItem(X_REQUEST_TOKEN_SECRET_STORAGE_KEY, JSON.stringify(secrets));
  }
  return value;
};

const resolveRedirectBase = (): string => {
  const configured = publicWebUrl('VITE_OAUTH_CALLBACK_ORIGIN');
  if (configured) return configured;
  if (typeof window === 'undefined') {
    return DEFAULT_REDIRECT_BASE;
  }

  if (isLocalWebDevHost(window.location.hostname)) {
    return getLocalOAuthCallbackOrigin();
  }

  return DEFAULT_REDIRECT_BASE;
};

export const getOAuthRedirectUri = (): string => {
  const base = resolveRedirectBase();
  // Ensure we do not end up with duplicated slashes
  const normalizedBase = base.endsWith('/') ? base.slice(0, -1) : base;
  return `${normalizedBase}${OAUTH_CALLBACK_PATH}`;
};

export const getAppleOAuthRedirectUri = (): string => {
  const base = resolveRedirectBase();
  const normalizedBase = base.endsWith('/') ? base.slice(0, -1) : base;
  return `${normalizedBase}${APPLE_OAUTH_CALLBACK_PATH}`;
};

type HostSessionPayload = {
  sessionId?: string | null;
  csrfToken?: string | null;
  accessToken?: string | null;
  refreshToken?: string | null;
  accessTokenExpiresAt?: string | null;
};

export const ensureHostSessionCookies = (payload: HostSessionPayload) => {
  if (typeof window === 'undefined') {
    return;
  }

  const { hostname, protocol } = window.location;
  const isProdAppHost = hostname === DOMAIN_NAME || hostname.endsWith(`.${DOMAIN_NAME}`);
  const isLocalAppHost = isLocalWebAppHost(hostname);
  const shouldSetCookies = isProdAppHost || isLocalAppHost;
  if (!shouldSetCookies) {
    return;
  }

  const setCookie = (name: string, value: string) => {
    // Host-only cookies keep the app host isolated from vanity subdomains.
    const attributes = ['path=/', 'SameSite=Lax'];
    if (protocol === 'https:') {
      attributes.push('Secure');
    }
    document.cookie = `${name}=${encodeURIComponent(value)}; ${attributes.join('; ')}`;
  };

  if (payload.sessionId) {
    setCookie('aglit_session_id', payload.sessionId);
  }
  if (payload.csrfToken) {
    setCookie('aglit_csrf_token', payload.csrfToken);
  }
};

export const redirectToLogin = () => {
  if (typeof window === 'undefined') {
    return;
  }

  const { hostname, origin, pathname, search, hash } = window.location;
  if (isLocalWebAppHost(hostname)) {
    const currentUrl = new URL(`${pathname}${search}${hash}`, origin);
    const currentParams = currentUrl.searchParams;
    // A 401 from any of the login page's own bootstrap requests must not wrap the
    // current login URL in another redirectTo value. Checking redirectTo as well
    // makes the guard recover old/corrupted local URLs whose login flag was nested.
    if (currentParams.get('login') === '1' || currentParams.has('redirectTo')) {
      return;
    }
    const loginUrl = new URL('/', origin);
    loginUrl.searchParams.set('redirectTo', currentUrl.toString());
    loginUrl.searchParams.set('login', '1');
    window.location.href = loginUrl.toString();
    return;
  }

  if (isLoopbackHostname(hostname) && !isLocalWebAppHost(hostname)) {
    if (pathname === '/') {
      return;
    }
    window.location.href = `${origin}/`;
  }
};

const isSignOutReturn = () => {
  if (typeof window === 'undefined' || window.location.pathname !== '/') return false;
  const params = new URLSearchParams(window.location.search);
  const intent = params.get('finishSignOut');
  return params.get('login') !== '1' && (intent === '1' || intent === 'pending');
};

// The Console host, local development and any sign-in, sign-out or return flow
// always check the session. A plain website view checks only with the hint.
const mayHaveSession = (): boolean => {
  const params = new URLSearchParams(window.location.search);
  return (
    isLocalWebAppHost(window.location.hostname) ||
    isLocalWebDevHost(window.location.hostname) ||
    params.get('login') === '1' ||
    params.has('finishSignOut') ||
    params.has('redirectTo') ||
    readCookie(SESSION_HINT_COOKIE_NAME) !== null
  );
};

const signOutRequestOptions = () =>
  isSignOutReturn() ? { signal: AbortSignal.timeout(15_000) } : undefined;

export function useAuth(): UseAuthResult {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [authCheckUnavailable, setAuthCheckUnavailable] = useState(false);
  const [authCheckSkipped, setAuthCheckSkipped] = useState(false);

  const clearAuth = useCallback(() => {
    setWebRemoteAuthenticatedAccount(null);
    setUser(null);
    setAnalyticsUserIdentity(null);
  }, []);

  const checkAuth = useCallback(async () => {
    setAuthCheckSkipped(false);
    try {
      const data = (await webPublicApiClient.invoke('/users/me', {}, signOutRequestOptions())) as PublicApiUserResponse;
      setAuthCheckUnavailable(false);
      if (data.user) {
        setWebRemoteAuthenticatedAccount(data.user.email);
        setUser(data.user);
        setAnalyticsUserIdentity(data.user.id);
        writeCookie(SESSION_HINT_COOKIE_NAME, '1', SESSION_HINT_TTL_SECONDS);
        return;
      }

      deleteCookie(SESSION_HINT_COOKIE_NAME);
      clearAuth();
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      console.error('Auth check failed:', { status, error });
      setAuthCheckUnavailable(status !== 401);
      // Only a definite signed-out answer drops the hint; an outage keeps it.
      if (status === 401) deleteCookie(SESSION_HINT_COOKIE_NAME);
      clearAuth();
    } finally {
      setIsLoading(false);
    }
  }, [clearAuth]);

  const signIn = useCallback((loginHint?: string) => {
    const state = crypto.randomUUID();
    storeOAuthState(state);

    const redirectUri = getOAuthRedirectUri();

    const params = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      access_type: 'offline',
      prompt: 'consent',
    });
    const normalizedHint = typeof loginHint === 'string' ? loginHint.trim().toLowerCase() : '';
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedHint)) {
      // A provider selection hint is never an account or tenant identity.
      params.set('login_hint', normalizedHint);
    }

    window.location.href = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }, []);

  const signInWithX = useCallback(async () => {
    const redirectUri = getOAuthRedirectUri();
    const data = await webPublicApiClient.invoke('/users/oauth/x/request-token', {
      callbackUrl: redirectUri,
    });
    const oauthToken = data.oauthToken?.trim();
    const oauthTokenSecret = data.oauthTokenSecret?.trim();
    const authUrl = data.authUrl?.trim();

    if (!oauthToken || !oauthTokenSecret || !authUrl) {
      throw new Error('X request token response was missing required fields');
    }

    storeXRequestTokenSecret(oauthToken, oauthTokenSecret);
    window.location.href = authUrl;
  }, []);

  const signInWithFacebook = useCallback(() => {
    if (!FACEBOOK_APP_ID) {
      console.error('[signInWithFacebook] Facebook App ID not configured');
      alert('Facebook Sign In is not yet configured. Please use another sign-in option.');
      return;
    }

    const state =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `${FACEBOOK_WEB_STATE_PREFIX}${crypto.randomUUID()}`
        : `${FACEBOOK_WEB_STATE_PREFIX}${Math.random().toString(36).slice(2, 15)}`;
    storeOAuthState(state);

    const redirectUri = getOAuthRedirectUri();
    const params = new URLSearchParams({
      client_id: FACEBOOK_APP_ID,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'email,public_profile',
      state,
    });

    window.location.href = `https://www.facebook.com/v22.0/dialog/oauth?${params.toString()}`;
  }, []);

  /**
   * Sign In with Apple
   * Apple uses a different OAuth flow - it returns an identity token (JWT) directly
   * and optionally an authorization code for server-side token exchange.
   *
   * Apple only provides the user's name on the FIRST sign-in, so we must capture it
   * and send it to our backend.
   */
  const signInWithApple = useCallback(() => {
    if (!APPLE_CLIENT_ID) {
      console.error('[signInWithApple] Apple Client ID not configured');
      alert('Apple Sign In is not yet configured. Please use Google Sign In.');
      return;
    }

    const state =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `apple::${crypto.randomUUID()}`
        : `apple::${Math.random().toString(36).slice(2, 15)}`;
    storeOAuthState(state);

    const redirectUri = getAppleOAuthRedirectUri();

    // Apple OAuth parameters
    // response_type=code+id_token gives us both the JWT identity token and auth code
    // scope=name+email requests access to user's name and email
    // response_mode=form_post is required for web - Apple POSTs the response
    const params = new URLSearchParams({
      client_id: APPLE_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: 'code id_token',
      scope: 'name email',
      state,
      response_mode: 'form_post',
    });

    window.location.href = `https://appleid.apple.com/auth/authorize?${params.toString()}`;
  }, []);

  const signOut = useCallback(async () => {
    try {
      await webPublicApiClient.invoke('/users/me/logout', {}, signOutRequestOptions());
    } catch (error) {
      console.error('[signOut] Logout API failed:', error);
      // Continue with logout even if API fails
    }

    clearAuth();

    // Try to clear non-httpOnly cookies (CSRF token, etc.)
    // Note: Session cookies are httpOnly and can only be cleared by the server
    clearAglitCookies();

    // Clear Anywhere Access remote session data (localStorage and IndexedDB keys)
    clearRemoteSession();

    // Clear cryptographic keys from IndexedDB (signing and encryption keys)
    try {
      await Promise.all([clearAllSigningKeys(), webPublicApiSecurity.clearEncryptionKey()]);
    } catch (error) {
      console.warn('[signOut] Failed to clear cryptographic keys:', error);
      // Continue with logout even if key cleanup fails
    }

    await new Promise(resolve => setTimeout(resolve, 200));

    if (!isSignOutReturn()) redirectToLogin();
  }, [clearAuth]);

  useEffect(() => {
    // Skip auth check if we're in the middle of an OAuth callback
    // The callback handler will call checkAuth() after setting cookies
    const urlParams = new URLSearchParams(window.location.search);
    const isGoogleOAuthCallback = urlParams.has('code') && urlParams.has('state');
    const isAppleOAuthCallback = urlParams.has('apple_id_token');
    const isXOAuthCallback =
      urlParams.has('oauth_token') && (urlParams.has('oauth_verifier') || urlParams.has('denied'));

    if (isGoogleOAuthCallback || isAppleOAuthCallback || isXOAuthCallback) {
      // Don't call checkAuth, but stop showing loading state
      // The callback handler will call checkAuth after processing
      setIsLoading(false);
      return;
    }

    if (!mayHaveSession()) {
      // Anonymous website visitor: no session request. HomePage runs the check
      // when the sign-in dialog opens.
      setAuthCheckSkipped(true);
      setIsLoading(false);
      return;
    }

    checkAuth();
  }, [checkAuth]);

  return {
    user,
    isLoading,
    authCheckUnavailable,
    authCheckSkipped,
    isAuthenticated: user !== null,
    signIn,
    signInWithFacebook,
    signInWithX,
    signInWithApple,
    signOut,
    checkAuth,
  };
}
