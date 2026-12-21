import { publicWebUrl } from '../publicWebEnvironment';
import {TailscaleIcon} from '../../../shared-ui/src/components/TailscaleIcon';
import {useLoginProviders} from '../../../host-setup-shared/src/account-server/useLoginProviders';
import { AuthenticationDialogHeader } from '../../../shared-ui/src/components/AuthenticationDialogHeader';
import { desktopOAuthCallbackTarget } from '@aglit-ai/host-setup-shared/desktop-oauth-callback';
import {
  type FormEvent,
  Fragment,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';

import {
  type PublicApiCreateUserWithOAuthResponse,
  type PublicApiDeviceListResponse,
} from '@aglit-ai/public-api-client';
import {
  CompanyEmailLoginDialog,
  type EmailLoginDialogRequestCodeResult,
  type EmailLoginDialogVerifyCodeResult,
} from '../../../shared-ui/src/components/CompanyEmailLoginDialog';
import {
  ACCOUNT_SESSION_SYNC_PATH,
  getLocalAppPublicOrigin,
  getLocalDesktopRuntimeOrigin,
  isLoopbackHostname,
  isChatRoutePath,
  parseTeamInvitationUrl,
} from '@aglit-ai/types';

import { Footer } from '../components/Footer';
import { HomeHeroTerrain } from './HomeHeroTerrain';
import './HomeLandingHero.css';
import './HomeAppearance.css';
import aglitWordmark from '../../../runtime-ui/src/components/aglit/aglit-wordmark.svg?inline';
import { cliSetup, homeMarketing, webMarketingHeadline } from '../content/marketingSeo';
import { HomeOpenSource } from './HomeOpenSource';
import { HomeSectionDepth } from './HomeSectionDepth';
import { HomeHeroInstallCommand, HomeHeroNavigation, HomeLaunchFilm, HomeNextSection, SetupDownloadLink } from '../components/HomeHeroActions';
import {
  APP_CHAT_BASE_URL,
  API_BASE_URL,
  APP_ORIGIN,
  DOMAIN_NAME,
  HOME_ORIGIN,
  LOCAL_DEV_APP_HOSTNAME,
  isLocalWebAppHost,
  isLocalWebDevHost,
} from '../config';
import {
  GOOGLE_CLIENT_ID,
  consumeOAuthState,
  consumeXRequestTokenSecret,
  ensureHostSessionCookies,
  getAppProtocolPrefix,
  getAppleOAuthRedirectUri,
  getOAuthRedirectUri,
  useAuth,
} from '../hooks/useAuth';
import { useStartupSplash } from '../hooks/useStartupSplash';
import { useWebPushNotifications } from '../hooks/useWebPushNotifications';
import { useTypedTranslation } from '../i18n';
import { webPublicApiClient } from '../lib/publicApiClient';
import { setPublicChatAuthSessionId } from '../utils/remoteSessionStorage';
import { trackEvent } from '../utils/analytics';
import {
  buildAuthenticatedAppRootPath,
  clearAuthenticatedLoginIntent,
  shouldAutoNavigateAuthenticatedAppRoot,
} from '../utils/appRootNavigation';
import {
  extractPostLoginRedirectFromSearch,
  hasOAuthCallbackParams,
  normalizePostLoginRedirect,
} from '../utils/postLoginRedirect';
import { getPinnedRemoteDeviceId, setPinnedRemoteDeviceId } from '../utils/remoteSessionApi';

const USER_SESSION_SYNC_PATH = ACCOUNT_SESSION_SYNC_PATH;
const APP_PROTOCOL_PREFIX = getAppProtocolPrefix();
const FACEBOOK_DESKTOP_STATE_MARKER = '::facebook-desktop::';
const FACEBOOK_WEB_STATE_PREFIX = 'facebook::';
const POST_LOGIN_REDIRECT_STORAGE_KEY = 'aglit_post_login_redirect_to';
const PIPELINE_LOGIN_RETURN_COOKIE = 'aglit_pipeline_login_return';
const TEAM_LOGIN_RETURN_COOKIE = 'aglit_team_login_return';
const MANAGEMENT_LOGIN_RETURN_COOKIE = 'aglit_management_login_return';
const CONSOLE_LOGIN_RETURN_COOKIE = 'aglit_console_login_return';
const isManagementReturn = (value: string) => {
  const normalized = normalizePostLoginRedirect(value);
  return Boolean(normalized && [`https://pipelines.${DOMAIN_NAME}`, `https://teams.${DOMAIN_NAME}`].includes(new URL(normalized).origin));
};
const REMOTE_LAUNCHED_QUERY_PARAM = 'remoteLaunched';
const ALLOWED_LOCAL_POST_LOGIN_HOSTNAMES = LOCAL_DEV_APP_HOSTNAME ? [LOCAL_DEV_APP_HOSTNAME] : [];
// The sign-in dialog shows the Terms notice; continuing records the declaration.
function confirmSignupTerms() {
  return 'age-and-terms-2026-12-14';
}

const normalizeConfiguredPostLoginRedirect = (value: string | null | undefined): string | null =>
  normalizePostLoginRedirect(value, ALLOWED_LOCAL_POST_LOGIN_HOSTNAMES);
const isLocalWebHost = (hostname: string): boolean => isLocalWebDevHost(hostname);
const isAuthenticatedWebAppHost = (hostname: string): boolean =>
  new URL(APP_ORIGIN).pathname === '/' &&
  (hostname === new URL(APP_ORIGIN).hostname || isLocalWebAppHost(hostname));

type DemoModalMode = 'login' | 'ineligible' | 'request' | 'demo';
type SessionTransferPayload = {
  sessionId: string;
  csrfToken?: string | null;
  accessToken?: string | null;
  refreshToken?: string | null;
  accessTokenExpiresAt?: string | null;
};

const readStoredPostLoginRedirect = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  // This tab's explicit destination wins over another tab's short-lived cookie.
  try {
    const stored = normalizeConfiguredPostLoginRedirect(
      window.sessionStorage.getItem(POST_LOGIN_REDIRECT_STORAGE_KEY)
    );
    if (stored) return stored;
  } catch { /* Cookie fallback also works when session storage is unavailable. */ }
  if ([DOMAIN_NAME, new URL(APP_ORIGIN).hostname].includes(window.location.hostname)) {
    const shared = normalizeConfiguredPostLoginRedirect(readCurrentOriginCookie(MANAGEMENT_LOGIN_RETURN_COOKIE));
    if (shared && isManagementReturn(shared)) return shared;
    if (readCurrentOriginCookie(CONSOLE_LOGIN_RETURN_COOKIE) === '1') return new URL('/', APP_ORIGIN).href;
    // Compatibility for login journeys started before this update.
    if (readCurrentOriginCookie(TEAM_LOGIN_RETURN_COOKIE) === '1') return `https://teams.${DOMAIN_NAME}/`;
    if (readCurrentOriginCookie(PIPELINE_LOGIN_RETURN_COOKIE) === '1') return `https://pipelines.${DOMAIN_NAME}/`;
  }
  return null;
};

const writeStoredPostLoginRedirect = (value: string | null): void => {
  if (typeof window === 'undefined') {
    return;
  }

  if ([DOMAIN_NAME, new URL(APP_ORIGIN).hostname].includes(window.location.hostname) && window.location.protocol === 'https:') {
    const destination = normalizeConfiguredPostLoginRedirect(value);
    const managementReturn = destination && isManagementReturn(destination) ? destination : null;
    const consoleReturn = destination && new URL(destination).origin === new URL(APP_ORIGIN).origin && new URL(destination).pathname === '/' && new URL(destination).search === '';
    document.cookie = [CONSOLE_LOGIN_RETURN_COOKIE+'='+(consoleReturn?'1':''), 'Path=/', 'Domain=.'+DOMAIN_NAME, 'Secure', 'SameSite=Lax', 'Max-Age='+(consoleReturn?300:0)].join('; ');
    // Navigation hint only: the receiving site still validates the session and
    // CSRF. Store one closed destination so stale Teams/Pipeline flags cannot win.
    document.cookie = `${MANAGEMENT_LOGIN_RETURN_COOKIE}=${managementReturn ? encodeURIComponent(managementReturn) : ''}; Path=/; Domain=.${DOMAIN_NAME}; Secure; SameSite=Lax; Max-Age=${managementReturn ? 300 : 0}`;
    for (const name of [TEAM_LOGIN_RETURN_COOKIE, PIPELINE_LOGIN_RETURN_COOKIE])
      document.cookie = `${name}=; Path=/; Domain=.${DOMAIN_NAME}; Secure; SameSite=Lax; Max-Age=0`;
  }
  try {
    if (value) {
      window.sessionStorage.setItem(POST_LOGIN_REDIRECT_STORAGE_KEY, value);
      return;
    }
    window.sessionStorage.removeItem(POST_LOGIN_REDIRECT_STORAGE_KEY);
  } catch {
    // Best effort only.
  }
};

const extractRemoteDeviceIdFromRedirect = (redirectTo: string): string | null => {
  try {
    const url = new URL(redirectTo);
    return url.searchParams.get('deviceId')?.trim() || null;
  } catch {
    return null;
  }
};

const getRemoteAccessAppOrigin = (): string => {
  if (typeof window !== 'undefined' && isLocalWebHost(window.location.hostname)) {
    return APP_CHAT_BASE_URL || getLocalAppPublicOrigin(
      isLoopbackHostname(window.location.hostname) ? 'localhost' : LOCAL_DEV_APP_HOSTNAME || undefined
    );
  }

  return APP_CHAT_BASE_URL || window.location.origin;
};

const getAppEntryUrl = (): string => {
  if (typeof window === 'undefined') {
    return APP_CHAT_BASE_URL || `${APP_ORIGIN}/`;
  }

  const hostname = window.location.hostname.trim().toLowerCase();
  const destination = new URL(isLocalWebDevHost(hostname)
    ? getRemoteAccessAppOrigin() : APP_CHAT_BASE_URL || APP_ORIGIN, APP_ORIGIN);
  // A different Console origin may require its own normal sign-in session.
  if (destination.origin !== window.location.origin) {
    destination.searchParams.set('redirectTo', destination.toString());
    destination.searchParams.set('login', '1');
  }
  return destination.toString();
};

const getFacebookDesktopCallbackPort = (state: string): string => {
  const fallbackPort = new URL(getLocalDesktopRuntimeOrigin('localhost')).port;
  const markerIndex = state.indexOf(FACEBOOK_DESKTOP_STATE_MARKER);
  if (markerIndex === -1) {
    return fallbackPort;
  }
  const encodedConfig = state.slice(markerIndex + FACEBOOK_DESKTOP_STATE_MARKER.length).trim();
  const port = encodedConfig.split('::')[1]?.trim() ?? '';
  return /^\d+$/.test(port) ? port : fallbackPort;
};

const getFacebookDesktopCallbackPath = (state: string): string => {
  const markerIndex = state.indexOf(FACEBOOK_DESKTOP_STATE_MARKER);
  if (markerIndex === -1) {
    return '/oauth/facebook/callback';
  }
  const encodedConfig = state.slice(markerIndex + FACEBOOK_DESKTOP_STATE_MARKER.length).trim();
  const encodedPath = encodedConfig.split('::')[2]?.trim() ?? '';
  if (!encodedPath) {
    return '/oauth/facebook/callback';
  }
  try {
    const decoded = decodeURIComponent(encodedPath);
    return decoded.startsWith('/') ? decoded : '/oauth/facebook/callback';
  } catch {
    return '/oauth/facebook/callback';
  }
};

const resolveWithin = async <T,>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T
): Promise<T> => {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>(resolve => {
        timeoutId = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
};

const writeCurrentOriginSessionCookies = (payload: {
  sessionId?: string | null;
  csrfToken?: string | null;
}) => {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return;
  }
  if (!isLocalWebHost(window.location.hostname)) {
    return;
  }

  const attributes = ['path=/', 'SameSite=Lax'];
  if (payload.sessionId) {
    document.cookie = `aglit_session_id=${encodeURIComponent(payload.sessionId)}; ${attributes.join('; ')}`;
  }
  if (payload.csrfToken) {
    document.cookie = `aglit_csrf_token=${encodeURIComponent(payload.csrfToken)}; ${attributes.join('; ')}`;
  }
};

const readCurrentOriginCookie = (name: string): string | null => {
  if (typeof document === 'undefined') {
    return null;
  }

  const cookies = document.cookie.split(';');
  for (const cookie of cookies) {
    const [cookieName, ...valueParts] = cookie.trim().split('=');
    if (cookieName !== name) {
      continue;
    }
    try {
      const value = decodeURIComponent(valueParts.join('=')).trim();
      return value.length > 0 ? value : null;
    } catch {
      return null;
    }
  }

  return null;
};

const syncSessionToRemoteOrigin = async (
  targetOrigin: string,
  payload: SessionTransferPayload,
  options?: { deviceId?: string | null; requireConfirmedSession?: boolean }
): Promise<void> => {
  const syncUrl = new URL(USER_SESSION_SYNC_PATH, targetOrigin);
  const deviceId = options?.deviceId?.trim();
  if (
    deviceId &&
    isLocalWebHost(syncUrl.hostname.replace(/^[^.]+\./, '')) &&
    !syncUrl.searchParams.has('deviceId')
  ) {
    syncUrl.searchParams.set('deviceId', deviceId);
  }

  const response = await fetch(syncUrl.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  });
  if (!response.ok || options?.requireConfirmedSession && (await response.json()).success !== true) {
    throw new Error('The account server did not confirm the Console session handoff.');
  }
};

const submitSessionSyncRedirectForm = async (
  targetOrigin: string,
  payload: SessionTransferPayload,
  redirectTo: string,
  options?: { deviceId?: string | null }
): Promise<void> => {
  if (typeof document === 'undefined') {
    return;
  }

  // Console owns its sign-in session. The public homepage must navigate there
  // without posting credentials to its origin-restricted session-sync endpoint.
  const consoleOrigin = new URL(APP_ORIGIN).origin;
  const configuredCallback = publicWebUrl('VITE_OAUTH_CALLBACK_ORIGIN');
  const destination = new URL(redirectTo, consoleOrigin);
  if (configuredCallback && destination.origin === consoleOrigin &&
      new URL(APP_ORIGIN).hostname === 'console.'+DOMAIN_NAME &&
      new URL(configuredCallback).hostname === DOMAIN_NAME &&
      [new URL(configuredCallback).origin, consoleOrigin].includes(window.location.origin)) {
    // Use the canonical account endpoint's confirmed JSON handoff, then navigate
    // to the pinned Console. The backend still validates session, Origin and CSRF.
    await syncSessionToRemoteOrigin(consoleOrigin, payload, {...options, requireConfirmedSession: true});
    window.location.assign(destination.href);
    return;
  }
  if (
    window.location.origin === HOME_ORIGIN &&
    !isLocalWebHost(new URL(HOME_ORIGIN).hostname) &&
    new URL(targetOrigin).origin === consoleOrigin &&
    consoleOrigin !== window.location.origin
  ) {
    const destination = new URL(redirectTo, consoleOrigin);
    if (destination.origin === consoleOrigin) {
      window.location.assign(destination.href);
    }
    return;
  }

  const syncUrl = new URL(USER_SESSION_SYNC_PATH, targetOrigin);
  const deviceId = options?.deviceId?.trim();
  if (
    deviceId &&
    isLocalWebHost(syncUrl.hostname.replace(/^[^.]+\./, '')) &&
    !syncUrl.searchParams.has('deviceId')
  ) {
    syncUrl.searchParams.set('deviceId', deviceId);
  }

  const form = document.createElement('form');
  form.method = 'POST';
  form.action = syncUrl.toString();
  form.style.display = 'none';

  const appendField = (name: string, value: string | null | undefined) => {
    if (typeof value !== 'string' || value.length === 0) {
      return;
    }
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.appendChild(input);
  };

  appendField('sessionId', payload.sessionId);
  appendField('csrfToken', payload.csrfToken ?? null);
  appendField('accessToken', payload.accessToken ?? null);
  appendField('refreshToken', payload.refreshToken ?? null);
  appendField('accessTokenExpiresAt', payload.accessTokenExpiresAt ?? null);
  appendField('redirectTo', redirectTo);

  document.body.appendChild(form);
  form.submit();
};

const isPublicApiClientError = (
  error: unknown
): error is { message: string; status: number; path: string; url: string } => {
  return (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    'status' in error &&
    'path' in error &&
    'url' in error
  );
};

const HomeProductTour = lazy(() => import('./HomeProductTour').then(module => ({ default: module.HomeProductTour })));

const requestConsoleEligibility = () => webPublicApiClient.invoke('/users/me/demo-eligibility', {});
const CONSOLE_ELIGIBILITY_TTL_MS = 10_000;

function MarketingHomePage() {
  const { t } = useTypedTranslation();
  const {
    user,
    isAuthenticated,
    isLoading: authLoading,
    authCheckUnavailable,
    signIn,
    signInWithFacebook,
    signInWithX,
    signInWithApple,
    signOut,
    checkAuth,
  } = useAuth();
  const [consolePending, setConsolePending] = useState(false);
  const consolePendingRef = useRef(false);
  const consoleEligibilityRef = useRef<{
    user: typeof user;
    request: ReturnType<typeof requestConsoleEligibility>;
    expiresAt: number;
  } | null>(null);
  useStartupSplash(!authLoading);
  useWebPushNotifications(!authLoading && isAuthenticated);
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const loginRequested = new URLSearchParams(search).get('login') === '1';
  const signOutParams = new URLSearchParams(search);
  const signOutReturn = signOutParams.get('finishSignOut');
  const checkSignOut = pathname === '/' && !loginRequested && (signOutReturn === '1' || signOutReturn === 'pending');
  const [endingSession, setEndingSession] = useState(false);
  const [isMobileApp, setIsMobileApp] = useState(false);
  const [isLoginDialogOpen, setIsLoginDialogOpen] = useState(false);
  const loginOrigin = new URL(API_BASE_URL, typeof window === 'undefined' ? HOME_ORIGIN : window.location.origin).origin;
  const loginOptions = useLoginProviders(loginOrigin, isLoginDialogOpen);
  const [isLoginDialogEmailMode, setIsLoginDialogEmailMode] = useState(false);
  const loginDialogSurface: 'marketing_nav' = 'marketing_nav';
  const [pendingPostLoginRedirect, setPendingPostLoginRedirect] = useState<string | null>(() =>
    typeof window === 'undefined'
      ? null
      : (normalizeConfiguredPostLoginRedirect(
          new URLSearchParams(window.location.search).get('redirectTo')
        ) ?? readStoredPostLoginRedirect())
  );
  const [isCompletingPostLoginRedirect, setIsCompletingPostLoginRedirect] = useState(false);
  const isInvitationLogin = pendingPostLoginRedirect !== null &&
    parseTeamInvitationUrl(pendingPostLoginRedirect) !== null;
  const isSignInPage =
    (loginRequested && (authLoading || !user || Boolean(pendingPostLoginRedirect))) ||
    isCompletingPostLoginRedirect ||
    ((pathname === '/' || pathname === '/oauth/callback' || pathname === '/auth/apple/callback') &&
      hasOAuthCallbackParams(search));
  const postLoginRedirectFailedRef = useRef(false);
  const [loginAuthError, setLoginAuthError] = useState<string | null>(null);
  const [loginAuthProvider, setLoginAuthProvider] = useState<
    'google' | 'apple' | 'facebook' | 'x' | null
  >(null);
  const autoStartProviderRef = useRef<string | null>(null);
  // "Confirm it’s you" sends a signed-in person back here to sign in again with
  // their provider; an existing session must not short-circuit that sign-in.
  const reauthRequestedRef = useRef(
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('reauth') === '1'
  );
  const oauthCallbackStartedRef = useRef(false);
  const rootAutoRedirectStartedRef = useRef(false);
  const [isDemoModalOpen, setIsDemoModalOpen] = useState(false);
  const [demoModalMode, setDemoModalMode] = useState<DemoModalMode>('login');
  const [demoEmail, setDemoEmail] = useState('');
  const [isDemoRequestSubmitting, setIsDemoRequestSubmitting] = useState(false);
  const [demoRequestError, setDemoRequestError] = useState<string | null>(null);
  const [demoRequestSuccess, setDemoRequestSuccess] = useState<string | null>(null);
  const [oauthAppRedirectUrl, setOauthAppRedirectUrl] = useState<string | null>(null);

  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      // Returning from the provider via Back can restore a disabled button.
      if (event.persisted) setLoginAuthProvider(null);
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const className = 'aglit-home-modal-open';
    const shouldMarkModalOpen = isLoginDialogOpen || isDemoModalOpen;
    document.body.classList.toggle(className, shouldMarkModalOpen);
    return () => {
      document.body.classList.remove(className);
    };
  }, [isDemoModalOpen, isLoginDialogOpen]);

  const loginDialogBrandLogo = '/logo-icon-white.png';
  const loginDialogCompanyName = t('webApp.brandName');
  useEffect(() => {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
    setIsMobileApp(ua.includes('aglit-mobile'));
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'auto';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    if (
      authLoading ||
      user ||
      typeof window === 'undefined' ||
      isLocalWebDevHost(window.location.hostname) ||
      window.location.hostname !== new URL(APP_ORIGIN).hostname ||
      window.location.origin === HOME_ORIGIN ||
      window.location.pathname !== '/'
    ) {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const hasExplicitLoginRequest = params.get('login') === '1';
    const hasPostLoginRedirect = Boolean(
      normalizeConfiguredPostLoginRedirect(params.get('redirectTo'))
    );
    if (
      hasExplicitLoginRequest ||
      hasPostLoginRedirect ||
      hasOAuthCallbackParams(window.location.search)
    ) {
      return;
    }

    window.location.replace(`${HOME_ORIGIN}/`);
  }, [authLoading, user]);

  useEffect(() => {
    if (!isDemoModalOpen || typeof document === 'undefined') {
      return;
    }
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isDemoModalOpen]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    if (checkSignOut) {
      writeStoredPostLoginRedirect(null);
      setPendingPostLoginRedirect(null);
      return;
    }
    const { redirectTo, nextSearch } = extractPostLoginRedirectFromSearch(
      window.location.search,
      ALLOWED_LOCAL_POST_LOGIN_HOSTNAMES
    );
    if (redirectTo) {
      writeStoredPostLoginRedirect(redirectTo);
      setPendingPostLoginRedirect(redirectTo);
    } else {
      setPendingPostLoginRedirect(readStoredPostLoginRedirect());
    }

    if (window.location.search !== nextSearch) {
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${nextSearch}${window.location.hash || ''}`
      );
    }
  }, [checkSignOut]);

  useEffect(() => {
    if (authLoading || !user || reauthRequestedRef.current) {
      return;
    }
    setIsLoginDialogOpen(false);
    setIsDemoModalOpen(false);
    setLoginAuthError(null);
    setLoginAuthProvider(null);

    if (typeof window !== 'undefined') {
      const nextSearch = clearAuthenticatedLoginIntent(window.location.search);
      if (nextSearch !== window.location.search) {
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}${nextSearch}${window.location.hash || ''}`
        );
      }
    }
  }, [authLoading, user]);

  const getCurrentSessionTransferPayload = useCallback((): SessionTransferPayload | null => {
    if (typeof window === 'undefined') {
      return null;
    }

    const sessionId = readCurrentOriginCookie('aglit_session_id');
    if (!sessionId) {
      return null;
    }

    return {
      sessionId,
      csrfToken: readCurrentOriginCookie('aglit_csrf_token'),
      accessToken: null,
      refreshToken: null,
      accessTokenExpiresAt: null,
    };
  }, []);

  const resolveCurrentSessionTransferPayload = useCallback(
    async (
      sessionTransfer?: SessionTransferPayload | null,
      requireValidatedSession = false
    ): Promise<SessionTransferPayload | null> => {
      const explicitPayload = sessionTransfer?.sessionId ? sessionTransfer : null;
      if (explicitPayload) {
        return explicitPayload;
      }

      const cookiePayload = getCurrentSessionTransferPayload();
      if (!requireValidatedSession && cookiePayload?.sessionId) {
        return cookiePayload;
      }

      if (!user) {
        return null;
      }

      try {
        const payload = (await webPublicApiClient.invoke(
          '/users/me/session-transfer',
          {}
        )) as SessionTransferPayload | null;
        if (payload?.sessionId) {
          ensureHostSessionCookies(payload);
          return {
            sessionId: payload.sessionId,
            csrfToken: payload.csrfToken ?? null,
            accessToken: payload.accessToken ?? null,
            refreshToken: payload.refreshToken ?? null,
            accessTokenExpiresAt: payload.accessTokenExpiresAt ?? null,
          };
        }
      } catch (error) {
        console.warn('Failed to resolve current session transfer payload:', error);
        if (requireValidatedSession) throw error;
      }

      return null;
    },
    [getCurrentSessionTransferPayload, user]
  );

  const completePendingPostLoginRedirect = useCallback(
    async (sessionTransfer?: SessionTransferPayload | null): Promise<boolean> => {
      if (typeof window === 'undefined' || isCompletingPostLoginRedirect) {
        return false;
      }
      if (sessionTransfer?.sessionId) postLoginRedirectFailedRef.current = false;

      const redirectTo =
        normalizeConfiguredPostLoginRedirect(pendingPostLoginRedirect) ??
        readStoredPostLoginRedirect();
      if (!redirectTo) {
        writeStoredPostLoginRedirect(null);
        setPendingPostLoginRedirect(null);
        return false;
      }

      // Hold this guard until the document leaves; the default workspace
      // redirect must not race the submitted session-sync return navigation.
      setIsCompletingPostLoginRedirect(true);
      try {
        const targetUrl = new URL(redirectTo);
        if (targetUrl.origin === `https://sites.${DOMAIN_NAME}`) {
          // Sites owns its login cookie and per-site challenge. Resume that
          // journey without posting a console session to its origin.
          writeStoredPostLoginRedirect(null);
          setPendingPostLoginRedirect(null);
          window.location.assign(targetUrl.href);
          return true;
        }
        const effectiveSessionTransfer =
          await resolveCurrentSessionTransferPayload(
            sessionTransfer, isManagementReturn(redirectTo)
          );

        if (isManagementReturn(redirectTo) && !effectiveSessionTransfer?.sessionId) {
          throw new Error('Management pages require a validated login session');
        }

        writeStoredPostLoginRedirect(null);
        setPendingPostLoginRedirect(null);

        if (targetUrl.origin === window.location.origin) {
          // This origin already owns the validated session; no cross-origin
          // cookie handoff or second session-sync POST is necessary.
          window.location.assign(targetUrl.toString());
          return true;
        }

        if (effectiveSessionTransfer?.sessionId) {
          await submitSessionSyncRedirectForm(
            targetUrl.origin,
            effectiveSessionTransfer,
            targetUrl.toString(),
            {
              deviceId: extractRemoteDeviceIdFromRedirect(targetUrl.toString()),
            }
          );
          return true;
        }

        window.location.assign(targetUrl.toString());
        return true;
      } catch (error) {
        setIsCompletingPostLoginRedirect(false);
        if (!isManagementReturn(redirectTo)) throw error;
        postLoginRedirectFailedRef.current = true;
        if (isPublicApiClientError(error) && error.status === 401) void signOut();
        setIsLoginDialogOpen(true);
        setIsLoginDialogEmailMode(false);
        setLoginAuthError('Sign in again to continue. Your saved session could not be verified.');
        return false;
      }
    },
    [isCompletingPostLoginRedirect, pendingPostLoginRedirect, resolveCurrentSessionTransferPayload, signOut]
  );

  useEffect(() => {
    if (
      checkSignOut ||
      authLoading ||
      !user ||
      reauthRequestedRef.current ||
      isCompletingPostLoginRedirect ||
      postLoginRedirectFailedRef.current
    ) {
      return;
    }

    const redirectTo =
      normalizeConfiguredPostLoginRedirect(pendingPostLoginRedirect) ??
      readStoredPostLoginRedirect();
    if (!redirectTo) {
      return;
    }

    void completePendingPostLoginRedirect();
  }, [
    checkSignOut,
    authLoading,
    completePendingPostLoginRedirect,
    isCompletingPostLoginRedirect,
    pendingPostLoginRedirect,
    user,
  ]);

  useEffect(() => {
    if (
      authLoading ||
      (user && !reauthRequestedRef.current) ||
      typeof window === 'undefined' ||
      hasOAuthCallbackParams(window.location.search)
    ) {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const provider = params.get('provider');
    if (params.get('login') !== '1') return;
    if (!provider) {
      setIsLoginDialogOpen(true);
      setIsLoginDialogEmailMode(false);
      return;
    }
    if (provider !== 'google' && provider !== 'apple' && provider !== 'facebook' && provider !== 'x') return;
    if (autoStartProviderRef.current === provider) {
      return;
    }

    autoStartProviderRef.current = provider;
    setIsLoginDialogOpen(true);
    setLoginAuthError(null);
    setLoginAuthProvider(provider);

    window.setTimeout(() => {
      if (provider === 'google') {
        signIn();
        return;
      }
      if (provider === 'apple') {
        signInWithApple();
        return;
      }
      if (provider === 'facebook') {
        signInWithFacebook();
        return;
      }
      void signInWithX();
    }, 0);
  }, [authLoading, signIn, signInWithApple, signInWithFacebook, signInWithX, user]);

  // Handle OAuth callback (Google and Apple)
  useEffect(() => {
    if (oauthCallbackStartedRef.current) {
      return;
    }

    const callbackSearch = window.location.search;
    const callbackParams = new URLSearchParams(callbackSearch);
    const hasOAuthCallback =
      callbackParams.has('code') ||
      callbackParams.has('error') ||
      callbackParams.has('apple_id_token') ||
      callbackParams.has('apple_code') ||
      callbackParams.has('apple_error');
    if (!hasOAuthCallback) {
      return;
    }
    // React development StrictMode re-runs effects. OAuth authorization codes are single-use, so
    // claim this callback synchronously before the first async exchange can yield.
    oauthCallbackStartedRef.current = true;

    const handleOAuthCallback = async () => {
      try {
        const target = desktopOAuthCallbackTarget(window.location.href);
        if (target) {
          window.history.replaceState(null, '', '/oauth/callback');
          window.location.replace(target);
          return;
        }
      } catch {
        setLoginAuthError('This desktop sign-in callback is invalid. Start sign-in again.');
        setIsLoginDialogOpen(true);
        return;
      }
      const params = new URLSearchParams(window.location.search);
      const openAppRedirect = (url: string) => {
        setOauthAppRedirectUrl(url);
        window.setTimeout(() => {
          window.location.replace(url);
        }, 50);
      };
      const buildNativeDeepLink = (
        provider: 'google' | 'facebook',
        nextParams: Record<string, string | null | undefined>
      ) => {
        const deepLinkParams = new URLSearchParams();
        Object.entries(nextParams).forEach(([key, value]) => {
          if (typeof value === 'string' && value.length > 0) {
            deepLinkParams.set(key, value);
          }
        });
        openAppRedirect(
          `${APP_PROTOCOL_PREFIX}oauth/${provider}/callback?${deepLinkParams.toString()}`
        );
      };

      const buildFacebookDesktopCallbackRedirect = (
        nextParams: Record<string, string | null | undefined>
      ) => {
        const callbackPort =
          typeof state === 'string'
            ? getFacebookDesktopCallbackPort(state)
            : new URL(getLocalDesktopRuntimeOrigin('localhost')).port;
        const callbackPath =
          typeof state === 'string'
            ? getFacebookDesktopCallbackPath(state)
            : '/oauth/facebook/callback';
        const deepLinkParams = new URLSearchParams();
        Object.entries(nextParams).forEach(([key, value]) => {
          if (typeof value === 'string' && value.length > 0) {
            deepLinkParams.set(key, value);
          }
        });
        openAppRedirect(
          `http://localhost:${callbackPort}${callbackPath}?${deepLinkParams.toString()}`
        );
      };

      // Check for Apple OAuth callback (Apple uses form_post, so tokens come via query params from our server redirect)
      const appleIdToken = params.get('apple_id_token');
      const appleCode = params.get('apple_code');
      const appleFirstName = params.get('apple_first_name');
      const appleLastName = params.get('apple_last_name');
      const appleError = params.get('apple_error');

      // Check for Google OAuth callback
      const code = params.get('code');
      const state = params.get('state');
      const oauthError = params.get('error');
      const isFacebookWebFlow =
        typeof state === 'string' && state.startsWith(FACEBOOK_WEB_STATE_PREFIX);
      const isGoogleNativeFlow = typeof state === 'string' && state.includes('::native::');
      const isFacebookNativeFlow =
        typeof state === 'string' && state.includes('::facebook-native::');
      const isFacebookDesktopFlow =
        typeof state === 'string' && state.includes(FACEBOOK_DESKTOP_STATE_MARKER);

      // Handle Apple error
      const showAppleLoginError = (message: string) => {
        setLoginAuthProvider(null);
        setIsLoginDialogEmailMode(false);
        setIsLoginDialogOpen(true);
        setLoginAuthError(message);
        navigate('/?login=1', { replace: true });
      };
      if (appleError) {
        showAppleLoginError('Apple sign-in was cancelled or could not finish. Please try again.');
        return;
      }

      // Handle Apple OAuth callback
      if (appleIdToken) {
        try {
          // Verify state for Apple
          const appleState = params.get('state');
          const isNativeFlow = typeof appleState === 'string' && appleState.includes('::native::');
          const savedState = consumeOAuthState();

          // Apple state is prefixed with 'apple::'
          if (!isNativeFlow && savedState && savedState !== appleState) {
            showAppleLoginError('This sign-in attempt expired. Please try again.');
            return;
          }

          // Call create-with-oauth with Apple provider
          const redirectUri = getAppleOAuthRedirectUri();
          const data: PublicApiCreateUserWithOAuthResponse = await webPublicApiClient.invoke(
            '/users/create-with-oauth',
            {
              signupDeclaration: confirmSignupTerms(),
              provider: 'apple',
              identityToken: appleIdToken,
              authorizationCode: appleCode || undefined,
              redirectUri,
              firstName: appleFirstName || undefined,
              lastName: appleLastName || undefined,
            }
          );
          if (typeof data.seatWarning === 'string' && data.seatWarning.trim().length > 0) {
            alert(data.seatWarning);
          }

          if (data.sessionId && typeof window !== 'undefined') {
            const isAppHost = isLocalWebAppHost(window.location.hostname);
            const syncPayload = {
              sessionId: data.sessionId,
              csrfToken: data.csrfToken,
              accessToken: typeof data.accessToken === 'string' ? data.accessToken : null,
              refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
              accessTokenExpiresAt:
                typeof data.accessTokenExpiresAt === 'string' ? data.accessTokenExpiresAt : null,
            };
            try {
              if (isAppHost) {
                ensureHostSessionCookies(syncPayload);
              }

              await fetch(
                isAppHost
                  ? USER_SESSION_SYNC_PATH
                  : `${APP_CHAT_BASE_URL}${USER_SESSION_SYNC_PATH}`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  credentials: 'include',
                  body: JSON.stringify(syncPayload),
                }
              );
            } catch (syncError) {
              console.warn('Failed to sync session cookie:', syncError);
            }

            if (await completePendingPostLoginRedirect(syncPayload)) {
              return;
            }
          }
          navigate('/', { replace: true });
          await checkAuth();
        } catch (error) {
          const payload = isPublicApiClientError(error) && error.status === 403 && 'payload' in error
            ? error.payload : null;
          const needsInvitation = payload && typeof payload === 'object' &&
            'error' in payload && payload.error === 'Invitation required';
          showAppleLoginError(needsInvitation
            ? 'Ask a team administrator for an invitation to Aglit.'
            : 'Unable to finish signing in to Aglit with Apple. Please try again.');
        }
        return;
      }

      // Handle Google OAuth callback
      if (oauthError && isFacebookNativeFlow) {
        buildNativeDeepLink('facebook', {
          error: oauthError,
          state,
        });
        return;
      }

      if (oauthError && isFacebookWebFlow) {
        console.error('Facebook OAuth callback error:', oauthError);
        navigate('/', { replace: true });
        return;
      }

      if (oauthError && isFacebookDesktopFlow) {
        buildFacebookDesktopCallbackRedirect({
          error: oauthError,
          state,
        });
        return;
      }

      if (oauthError && isGoogleNativeFlow) {
        buildNativeDeepLink('google', {
          error: oauthError,
          state,
        });
        return;
      }

      if (oauthError) {
        if (state) consumeOAuthState(state);
        setLoginAuthProvider(null);
        setIsLoginDialogEmailMode(false);
        setIsLoginDialogOpen(true);
        setLoginAuthError('Google sign-in was cancelled or could not finish. Please try again.');
        navigate('/', { replace: true });
        return;
      }

      if (params.has('denied')) {
        console.error('X OAuth authorization was denied');
        navigate('/', { replace: true });
        return;
      }

      if (params.has('oauth_token') && params.has('oauth_verifier')) {
        try {
          const oauthToken = params.get('oauth_token')?.trim();
          const oauthVerifier = params.get('oauth_verifier')?.trim();
          if (!oauthToken || !oauthVerifier) {
            console.error('Missing X OAuth callback params');
            return;
          }

          const oauthTokenSecret = consumeXRequestTokenSecret(oauthToken);
          if (!oauthTokenSecret) {
            console.error('Missing X OAuth request token secret');
            return;
          }

          const data: PublicApiCreateUserWithOAuthResponse = await webPublicApiClient.invoke(
            '/users/create-with-oauth',
            {
              signupDeclaration: confirmSignupTerms(),
              provider: 'x',
              oauthToken,
              oauthVerifier,
              oauthTokenSecret,
            }
          );
          if (typeof data.seatWarning === 'string' && data.seatWarning.trim().length > 0) {
            alert(data.seatWarning);
          }

          if (data.sessionId && typeof window !== 'undefined') {
            const isAppHost = isLocalWebAppHost(window.location.hostname);
            const syncPayload = {
              sessionId: data.sessionId,
              csrfToken: data.csrfToken,
              accessToken: typeof data.accessToken === 'string' ? data.accessToken : null,
              refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
              accessTokenExpiresAt:
                typeof data.accessTokenExpiresAt === 'string' ? data.accessTokenExpiresAt : null,
            };
            try {
              if (isAppHost) {
                ensureHostSessionCookies(syncPayload);
              }

              await fetch(
                isAppHost
                  ? USER_SESSION_SYNC_PATH
                  : `${APP_CHAT_BASE_URL}${USER_SESSION_SYNC_PATH}`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  credentials: 'include',
                  body: JSON.stringify(syncPayload),
                }
              );
            } catch (syncError) {
              console.warn('Failed to sync session cookie:', syncError);
            }

            if (await completePendingPostLoginRedirect(syncPayload)) {
              return;
            }
          }
          navigate('/', { replace: true });
          await checkAuth();
        } catch (error) {
          console.error('X OAuth callback error:', error);
        }
        return;
      }

      if (code && !state) {
        setLoginAuthProvider(null);
        setIsLoginDialogOpen(true);
        setLoginAuthError('This sign-in attempt expired. Please try again.');
        navigate('/', { replace: true });
        return;
      }

      if (code && state) {
        try {
          // Verify state
          const isManagedExternallyFlow =
            isGoogleNativeFlow || isFacebookNativeFlow || isFacebookDesktopFlow;
          const savedState = isManagedExternallyFlow ? null : consumeOAuthState(state);
          if (!isManagedExternallyFlow && (!savedState || savedState !== state)) {
            console.error('Invalid OAuth state');
            setLoginAuthProvider(null);
            setIsLoginDialogOpen(true);
            setLoginAuthError('This sign-in attempt expired. Please try again.');
            navigate('/', { replace: true });
            return;
          }

          if (isFacebookNativeFlow) {
            buildNativeDeepLink('facebook', {
              code,
              state,
            });
            return;
          }

          if (isFacebookDesktopFlow) {
            buildFacebookDesktopCallbackRedirect({
              code,
              state,
            });
            return;
          }

          if (isGoogleNativeFlow) {
            buildNativeDeepLink('google', {
              code,
              state,
            });
            return;
          }

          const redirectUri = getOAuthRedirectUri();
          const data: PublicApiCreateUserWithOAuthResponse = isFacebookWebFlow
            ? await webPublicApiClient.invoke('/users/create-with-oauth', {
                signupDeclaration: confirmSignupTerms(),
                provider: 'facebook',
                authorizationCode: code,
                redirectUri,
              })
            : await webPublicApiClient.invoke('/users/create-with-oauth', {
                signupDeclaration: confirmSignupTerms(),
                provider: 'google',
                authorizationCode: code,
                redirectUri,
                oauthClientId: GOOGLE_CLIENT_ID,
              });
          if (typeof data.seatWarning === 'string' && data.seatWarning.trim().length > 0) {
            alert(data.seatWarning);
          }

          if (data.sessionId && typeof window !== 'undefined') {
            const isAppHost = isLocalWebAppHost(window.location.hostname);
            const syncPayload = {
              sessionId: data.sessionId,
              csrfToken: data.csrfToken,
              accessToken: typeof data.accessToken === 'string' ? data.accessToken : null,
              refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
              accessTokenExpiresAt:
                typeof data.accessTokenExpiresAt === 'string' ? data.accessTokenExpiresAt : null,
            };
            try {
              if (isAppHost) {
                ensureHostSessionCookies(syncPayload);
              }

              await fetch(
                isAppHost
                  ? USER_SESSION_SYNC_PATH
                  : `${APP_CHAT_BASE_URL}${USER_SESSION_SYNC_PATH}`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  credentials: 'include',
                  body: JSON.stringify(syncPayload),
                }
              );
            } catch (syncError) {
              console.warn('Failed to sync session cookie:', syncError);
            }

            if (await completePendingPostLoginRedirect(syncPayload)) {
              return;
            }
          }
          navigate('/', { replace: true });

          // Trigger auth check
          await checkAuth();
        } catch (error) {
          console.error('OAuth callback error:', error);
          setLoginAuthProvider(null);
          setIsLoginDialogOpen(true);
          setLoginAuthError('Google sign-in could not finish. Please try again.');
          navigate('/', { replace: true });
        }
      }
    };

    void handleOAuthCallback().finally(() => {
      // Keep a single-use callback claimed while its URL is still present.
      // A dependency rerender must not exchange the same authorization code again.
      if (window.location.search !== callbackSearch) {
        oauthCallbackStartedRef.current = false;
      }
    });
  }, [checkAuth, completePendingPostLoginRedirect, navigate]);

  const closeLoginDialog = useCallback(() => {
    setIsLoginDialogOpen(false);
    setIsLoginDialogEmailMode(false);
    setLoginAuthError(null);
    setLoginAuthProvider(null);
  }, []);

  const cancelLoginDialog = useCallback(() => {
    closeLoginDialog();
    if (isInvitationLogin) {
      writeStoredPostLoginRedirect(null);
      setPendingPostLoginRedirect(null);
    }
    if (isSignInPage) navigate('/', { replace: true });
  }, [closeLoginDialog, isInvitationLogin, isSignInPage, navigate]);

  const loginModalRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = loginModalRef.current;
    if (!isLoginDialogOpen || !dialog) return;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [isLoginDialogOpen]);

  const openMarketingLoginDialog = useCallback(() => {
    trackEvent('login_click', {
      surface: loginDialogSurface,
    });
    setIsLoginDialogOpen(true);
    setIsLoginDialogEmailMode(false);
    setLoginAuthError(null);
    setLoginAuthProvider(null);
  }, [loginDialogSurface]);

  const navigateToWorkspace = useCallback(
    async (sessionTransfer?: SessionTransferPayload | null): Promise<void> => {
      if (typeof window === 'undefined') {
        return;
      }

      let devicesPayload: PublicApiDeviceListResponse | null = null;
      try {
        devicesPayload = await resolveWithin(
          webPublicApiClient.invoke(
            '/users/me/devices',
            {}
          ) as Promise<PublicApiDeviceListResponse>,
          5_000,
          null as PublicApiDeviceListResponse | null
        );
      } catch (error) {
        console.warn('Failed to load remote devices after login; opening chat home.', error);
      }
      const devices = (devicesPayload?.devices ?? []).filter(device => device.enabled !== false);
      const pinnedDeviceId = getPinnedRemoteDeviceId();
      const selectedDevice = devices.find(device => device.deviceId === pinnedDeviceId) ?? devices[0];
      const demoDeviceId = selectedDevice?.deviceId?.trim() || '';
      if (demoDeviceId) setPinnedRemoteDeviceId(demoDeviceId);
      const resolvedDeviceId = demoDeviceId;
      const targetBaseOrigin = demoDeviceId
        ? getRemoteAccessAppOrigin()
        : resolvedDeviceId
          ? getRemoteAccessAppOrigin()
          : APP_CHAT_BASE_URL || window.location.origin;
      const targetPath = buildAuthenticatedAppRootPath({
        deviceId: resolvedDeviceId,
      });
      const targetUrl = new URL(targetPath, targetBaseOrigin);
      const isBareChatsRoute = isChatRoutePath(targetUrl.pathname);
      if (targetPath !== '/' && !isBareChatsRoute) {
        targetUrl.searchParams.set(REMOTE_LAUNCHED_QUERY_PARAM, '1');
      }
      if (
        targetPath === '/' &&
        window.location.pathname === '/' &&
        window.location.origin === targetUrl.origin
      ) {
        return;
      }

      const effectiveSessionTransfer = await resolveCurrentSessionTransferPayload(sessionTransfer);
      if (effectiveSessionTransfer?.sessionId) {
        if (isLocalWebHost(window.location.hostname)) {
          await submitSessionSyncRedirectForm(
            targetUrl.origin,
            effectiveSessionTransfer,
            targetUrl.toString(),
            {
              deviceId: demoDeviceId,
            }
          );
          return;
        }
        try {
          await syncSessionToRemoteOrigin(targetUrl.origin, effectiveSessionTransfer, {
            deviceId: demoDeviceId,
          });
        } catch (syncError) {
          console.warn('Failed to sync session to remote workspace origin:', syncError);
        }
      }

      window.location.assign(targetUrl.toString());
    },
    [resolveCurrentSessionTransferPayload]
  );

  useEffect(() => {
    if (
      authLoading ||
      !user ||
      isCompletingPostLoginRedirect ||
      rootAutoRedirectStartedRef.current ||
      typeof window === 'undefined' ||
      !isAuthenticatedWebAppHost(window.location.hostname)
    ) {
      return;
    }

    const hasPendingRedirect = Boolean(
      normalizeConfiguredPostLoginRedirect(pendingPostLoginRedirect) ??
      readStoredPostLoginRedirect()
    );
    if (
      !shouldAutoNavigateAuthenticatedAppRoot({
        pathname: window.location.pathname || '/',
        search: window.location.search || '',
        hasPendingPostLoginRedirect: hasPendingRedirect,
      })
    ) {
      return;
    }

    rootAutoRedirectStartedRef.current = true;
    void navigateToWorkspace().catch(error => {
      rootAutoRedirectStartedRef.current = false;
      console.error('Failed to auto-open remote workspace from app root:', error);
    });
  }, [
    authLoading,
    isCompletingPostLoginRedirect,
    navigateToWorkspace,
    pendingPostLoginRedirect,
    user,
  ]);

  const startLoginSignIn = useCallback(
    async (provider: 'google' | 'apple' | 'facebook' | 'x', loginHint?: string) => {
      setLoginAuthError(null);
      setLoginAuthProvider(provider);

      trackEvent('login_click', {
        provider,
        surface: isMobileApp ? 'marketing_hero' : 'marketing_nav',
      });

      try {
        if (pendingPostLoginRedirect) {
          writeStoredPostLoginRedirect(pendingPostLoginRedirect);
        }
        if (provider === 'google') {
          setIsDemoModalOpen(false);
          setIsLoginDialogOpen(true);
          setIsLoginDialogEmailMode(false);
          signIn(loginHint);
          return;
        }
        if (provider === 'apple') {
          signInWithApple();
          return;
        }
        if (provider === 'facebook') {
          signInWithFacebook();
          return;
        }
        await signInWithX();
      } catch (error) {
        console.error('Login sign-in failed:', error);
        setLoginAuthError('Failed to start sign-in. Please try again.');
        setLoginAuthProvider(null);
      }
    },
    [
      isMobileApp,
      pendingPostLoginRedirect,
      signIn,
      signInWithApple,
      signInWithFacebook,
      signInWithX,
    ]
  );

  const openLoginEmailDialog = useCallback(() => {
    trackEvent('login_click', {
      provider: 'email',
      surface: loginDialogSurface,
    });
    setIsLoginDialogEmailMode(true);
    setLoginAuthError(null);
    setLoginAuthProvider(null);
  }, [loginDialogSurface]);

  const closeDemoModal = useCallback(() => {
    if (isDemoRequestSubmitting) {
      return;
    }
    setIsDemoModalOpen(false);
    setDemoModalMode('login');
    setDemoEmail('');
    setDemoRequestError(null);
    setDemoRequestSuccess(null);
  }, [isDemoRequestSubmitting]);

  const getConsoleEligibility = useCallback(() => {
    const cached = consoleEligibilityRef.current;
    if (user && cached?.user === user && performance.now() < cached.expiresAt) {
      return cached.request;
    }
    const request = requestConsoleEligibility();
    if (user) {
      const entry = { user, request, expiresAt: Infinity };
      consoleEligibilityRef.current = entry;
      void request.then(() => {
        entry.expiresAt = performance.now() + CONSOLE_ELIGIBILITY_TTL_MS;
      }, () => {
        if (consoleEligibilityRef.current === entry) consoleEligibilityRef.current = null;
      });
    }
    return request;
  }, [user]);

  const prefetchConsoleEligibility = useCallback(() => {
    if (!authLoading && user && new URL(APP_ORIGIN).pathname === '/') {
      void getConsoleEligibility().catch(() => {});
    }
  }, [authLoading, getConsoleEligibility, user]);

  useEffect(() => {
    prefetchConsoleEligibility();
    return () => { consoleEligibilityRef.current = null; };
  }, [prefetchConsoleEligibility]);

  const finishConsolePress = useCallback(() => {
    consolePendingRef.current = false;
    setConsolePending(false);
  }, []);

  useEffect(() => {
    const resetConsolePress = (event: PageTransitionEvent) => {
      if (event.persisted) {
        consoleEligibilityRef.current = null;
        finishConsolePress();
      }
    };
    window.addEventListener('pageshow', resetConsolePress);
    return () => window.removeEventListener('pageshow', resetConsolePress);
  }, [finishConsolePress]);

  const handleConsoleClick = useCallback(async () => {
    if (consolePendingRef.current) return;
    const authenticated = Boolean(user || isAuthenticated);
    const appEntryUrl = new URL(getAppEntryUrl());
    trackEvent('remote_access_click', {
      surface: 'marketing_nav',
      authenticated,
    });
    const pathBasedConsole = new URL(APP_ORIGIN).pathname !== '/';
    if (pathBasedConsole && (authenticated || appEntryUrl.origin !== window.location.origin)) {
      consolePendingRef.current = true;
      setConsolePending(true);
      window.location.assign(appEntryUrl.href);
      return;
    }
    if (!authenticated) {
      setPendingPostLoginRedirect(normalizeConfiguredPostLoginRedirect(appEntryUrl.href));
      openMarketingLoginDialog();
      return;
    }

    consolePendingRef.current = true;
    setConsolePending(true);
    try {
      const eligibility = await getConsoleEligibility();
      if ('eligible' in eligibility && eligibility.eligible === false) {
        setDemoEmail(user?.email ?? '');
        setDemoModalMode('ineligible');
        setDemoRequestError(null);
        setDemoRequestSuccess(null);
        setIsDemoModalOpen(true);
        finishConsolePress();
        return;
      }
    } catch (error) {
      console.error('Console eligibility check failed:', error);
      // A failed authenticated request is not evidence that the user's company is
      // ineligible. Most commonly this means the public session cookie expired or
      // was not restored. Keep auth failures distinct from the explicit
      // `eligible: false` response so approved users are never shown a false
      // whitelist rejection.
      setIsDemoModalOpen(false);
      setIsLoginDialogOpen(true);
      setIsLoginDialogEmailMode(false);
      setLoginAuthProvider(null);
      if (isPublicApiClientError(error) && error.status === 401) {
        // The public session is authoritative. Clear any restored/stale client auth
        // immediately so the marketing shell cannot continue presenting Console
        // access after the cookie has expired or disappeared.
        void signOut();
      }
      setLoginAuthError(
        isPublicApiClientError(error) && error.status === 401
          ? 'Your session expired. Sign in again to open the Console.'
          : 'We could not verify Console access. Please retry or sign in again.'
      );
      finishConsolePress();
      return;
    }

    window.location.assign(getAppEntryUrl());
  }, [finishConsolePress, getConsoleEligibility, isAuthenticated, openMarketingLoginDialog, signOut, user]);

  const openRequestDemoFlow = useCallback((mode: 'demo' | 'request') => {
    trackEvent('request_demo_click', {
      surface: mode === 'demo' ? 'enterprise_demo' : 'marketing_try_demo_ineligible',
    });
    setIsDemoModalOpen(true);
    setDemoModalMode(mode);
    setDemoRequestError(null);
    setDemoRequestSuccess(null);
  }, []);

  const handleDemoRequestSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const isDemo = demoModalMode === 'demo';
      const surface = isDemo ? 'enterprise_demo' : 'marketing_nav';
      const normalizedEmail = demoEmail.trim().toLowerCase();
      const isValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail);
      if (!isValidEmail) {
        setDemoRequestError('Please enter a valid email address.');
        setDemoRequestSuccess(null);
        return;
      }

      setIsDemoRequestSubmitting(true);
      setDemoRequestError(null);
      setDemoRequestSuccess(null);

      try {
        await webPublicApiClient.invoke('/demo-requests', {
          email: normalizedEmail,
          requestType: isDemo ? 'demo' : 'whitelist',
        });

        trackEvent('request_demo_submit', {
          surface,
          status: 'success',
        });
        setDemoRequestSuccess(isDemo
          ? 'Demo request received. We’ll email you to arrange the walkthrough.'
          : 'Console access request received. We’ll follow up by email.');
      } catch (error) {
        console.error('Demo request failed:', error);
        trackEvent('request_demo_submit', {
          surface,
          status: 'error',
        });
        setDemoRequestError(isDemo
          ? 'We couldn’t confirm delivery. Please try again or message the Aglit AI page on LinkedIn.'
          : 'Failed to submit your request. Please try again.');
      } finally {
        setIsDemoRequestSubmitting(false);
      }
    },
    [demoEmail, demoModalMode]
  );

  const syncPublicApiSession = useCallback(async (payload: SessionTransferPayload) => {
    if (typeof window === 'undefined') {
      return;
    }

    const isAppHost = isLocalWebAppHost(window.location.hostname);
    try {
      if (isAppHost) {
        ensureHostSessionCookies(payload);
      }

      await fetch(
        isAppHost ? USER_SESSION_SYNC_PATH : `${APP_CHAT_BASE_URL}${USER_SESSION_SYNC_PATH}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(payload),
        }
      );
    } catch (syncError) {
      console.warn('Failed to sync session cookie:', syncError);
    }
  }, []);

  const handleDemoEmailRequest = useCallback(
    async (rawEmail: string): Promise<EmailLoginDialogRequestCodeResult> => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      const isValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail);
      if (!isValidEmail) {
        return { ok: false, message: 'Please enter a valid work email address.' };
      }


      try {


        const eligibility = await webPublicApiClient.invoke('/auth/email/demo-eligibility', {
          email: normalizedEmail,
        });

        if (eligibility.eligible !== true) {
          setDemoModalMode('ineligible');
          return { ok: false, ineligible: true };
        }

        await webPublicApiClient.invoke('/auth/email/request-code', { email: normalizedEmail });

        trackEvent('try_demo_login_click', {
          provider: 'email',
          surface: 'marketing_try_demo_modal',
        });
        return { ok: true };
      } catch (error) {
        console.error('Try demo email code request failed:', error);
        return {
          ok: false,
          message:
            isPublicApiClientError(error) && error.message.trim().length > 0
              ? error.message
              : error instanceof Error && error.message.trim().length > 0
                ? error.message
                : 'Failed to send a code. Please try again.',
        };
      }
    },
    []
  );

  const handleLoginEmailRequest = useCallback(
    async (rawEmail: string): Promise<EmailLoginDialogRequestCodeResult> => {
      const result = await handleDemoEmailRequest(rawEmail);
      if (result.ok || !result.ineligible) {
        return result;
      }
      return {
        ok: false,
        message:
          'This company is not currently approved for direct sign in. Please request access first.',
      };
    },
    [handleDemoEmailRequest]
  );

  const handleDemoEmailVerify = useCallback(
    async (rawEmail: string, rawCode: string): Promise<EmailLoginDialogVerifyCodeResult> => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      const normalizedCode = rawCode.trim();
      if (!normalizedCode) {
        return { ok: false, message: 'Enter the verification code we sent to your email.' };
      }


      try {
        const data = await webPublicApiClient.invoke('/auth/email/verify-code', {
          email: normalizedEmail,
          signupDeclaration: 'age-and-terms-2026-12-14',
          code: normalizedCode,
        });

        setPublicChatAuthSessionId(data.sessionId);

        writeCurrentOriginSessionCookies({
          sessionId: data.sessionId,
          csrfToken: data.csrfToken,
        });

        const sessionTransfer = {
          sessionId: data.sessionId,
          csrfToken: data.csrfToken,
        } satisfies SessionTransferPayload;

        await syncPublicApiSession(sessionTransfer);

        setIsDemoModalOpen(false);
        await checkAuth();
        if (await completePendingPostLoginRedirect(sessionTransfer)) {
          return { ok: true };
        }
        await navigateToWorkspace(sessionTransfer);
        return { ok: true };
      } catch (error) {
        console.error('Try demo email verification failed:', error);
        return {
          ok: false,
          message:
            isPublicApiClientError(error) && error.message.trim().length > 0
              ? error.message
              : error instanceof Error && error.message.trim().length > 0
                ? error.message
                : 'Invalid code or expired code. Please try again.',
        };
      }
    },
    [
      checkAuth,
      completePendingPostLoginRedirect,
      navigateToWorkspace,
      syncPublicApiSession
    ]
  );

  const handleLoginEmailVerify = useCallback(
    async (rawEmail: string, rawCode: string): Promise<EmailLoginDialogVerifyCodeResult> => {
      const result = await handleDemoEmailVerify(rawEmail, rawCode);
      if (result.ok) {
        closeLoginDialog();
      }
      return result;
    },
    [closeLoginDialog, handleDemoEmailVerify]
  );

  return (
    <div className="home-page home-redesign safe-area-container relative flex min-h-screen flex-col overflow-x-hidden bg-white text-black">
      {!isSignInPage && <HomeSectionDepth />}
      <div className={isSignInPage ? 'hidden' : 'home-ambient'} aria-hidden="true">
        <div className="home-ambient-grid" />
        <div className="home-ambient-plane home-ambient-plane-left" />
        <div className="home-ambient-plane home-ambient-plane-right" />
      </div>

      {isSignInPage && !isLoginDialogOpen && !oauthAppRedirectUrl && (
        <p role="status" className="home-signin-status self-center pt-24 text-sm text-black/60">Completing sign-in…</p>
      )}
      {oauthAppRedirectUrl && (
        <section className="home-signin-card mx-auto mt-24 w-full max-w-2xl rounded-2xl border border-black/10 bg-white/85 p-4 text-center shadow-[0_24px_70px_rgba(0,0,0,0.12)] backdrop-blur">
          <p className="text-sm font-semibold text-black">Completing sign-in in the app.</p>
          <p className="mt-1 text-sm text-black/55">
            If nothing opened automatically, use the button below.
          </p>
          <a
            href={oauthAppRedirectUrl}
            className="mt-4 inline-flex items-center justify-center rounded-full border border-black bg-black px-4 py-2 text-sm font-semibold text-white transition hover:bg-neutral-800"
          >
            Open app
          </a>
        </section>
      )}

      {!isSignInPage && <main className="home-main relative z-10 flex flex-1 flex-col items-center px-4 pb-24 pt-24 sm:px-6 sm:pt-28">
        {checkSignOut && !authLoading && (user || authCheckUnavailable || endingSession || signOutReturn === 'pending') ? (
          <section aria-label="Sign out" className="mb-4 flex max-w-lg flex-col items-center gap-3 rounded-xl border border-black/15 bg-white p-4 text-center text-sm">
            {signOutReturn === 'pending' && signOutParams.get('cleanup') === 'failed' ? (
              <p role="status">Aglit couldn’t confirm removal of this browser’s local credentials.</p>
            ) : null}
            {signOutReturn === 'pending' && signOutParams.get('revocation') === 'unconfirmed' ? (
              <p role="status">Aglit couldn’t confirm that the team revoked this browser’s access.</p>
            ) : null}
            {signOutReturn === 'pending' && !signOutParams.has('cleanup') && !signOutParams.has('revocation') ? (
              <p role="status">Some team devices haven’t confirmed revocation yet.</p>
            ) : null}
            {user || authCheckUnavailable || endingSession ? (
              <>
                <p className="break-all" role="status">
                  {endingSession ? 'Checking your session…' : user
                    ? `You’re still signed in to Aglit as ${user.email}.`
                    : 'We couldn’t confirm sign-out. Your account may still be open in this browser.'}
                </p>
                <button
                  type="button"
                  className="home-hero-action-button"
                  disabled={endingSession}
                  onClick={async () => {
                    setEndingSession(true);
                    try {
                      if (user) await signOut();
                      await checkAuth();
                    } finally {
                      setEndingSession(false);
                    }
                  }}
                >
                  {endingSession ? 'Checking…' : user ? 'Finish signing out' : 'Check again'}
                </button>
              </>
            ) : null}
          </section>
        ) : null}
        <section className="home-landing-hero" aria-labelledby="home-hero-title">
          <div className="home-hero-layout">
            <div className="home-landing-brand">
              <a href="/" aria-label="Aglit home">
                <img src={aglitWordmark} alt="Aglit" width={1583} height={152} />
              </a>
            </div>
            <div className="home-hero-copy">
              <h1 className="home-hero-title" id="home-hero-title">{webMarketingHeadline}</h1>
              <p className="home-hero-description">
                {homeMarketing.description}
              </p>
              <HomeHeroInstallCommand />
              <SetupDownloadLink surface="home_hero" />
            </div>
            <HomeHeroNavigation
              consoleHref={getAppEntryUrl()}
              consolePending={consolePending}
              onConsoleIntent={prefetchConsoleEligibility}
              onConsoleClick={() => { void handleConsoleClick(); }}
            />
            <HomeHeroTerrain />
          </div>
          <HomeNextSection id="example-workflow" label="Process Supervision" className="home-hero-next" />
        </section>

        <HomeLaunchFilm />

        <Suspense fallback={null}><HomeProductTour onRequestDemo={() => openRequestDemoFlow('demo')} /></Suspense>

        <HomeOpenSource />

        <section id="try-aglit" aria-labelledby="try-aglit-title" className="w-full max-w-6xl px-4 pb-20 pt-10 sm:px-6">
          <h2 id="try-aglit-title" className="home-try-title">Put your first virtual employee to work.</h2>
          <p className="mb-7 mt-3 max-w-xl text-neutral-600">Choose where your employee works and what it can access.</p>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="grid min-w-0 gap-4 rounded-2xl border border-black/10 bg-white p-6 md:col-span-2 md:grid-cols-[1fr_1.2fr] md:items-center md:p-8">
              <div>
                <h3 className="text-2xl font-semibold tracking-tight">Set up a virtual employee</h3>
                <p className="mt-2 text-neutral-600">Run the Aglit CLI installer in Terminal on an Apple silicon Mac or PowerShell on a Windows x64 PC. Sign in to connect your phone.</p>
                <Link to={cliSetup.href} className="mt-3 inline-block text-sm font-semibold underline underline-offset-4">{cliSetup.label}</Link>
              </div>
              <HomeHeroInstallCommand />
            </div>
            <div id="request-a-demo" className="flex flex-col items-start gap-4 rounded-2xl border border-black/10 bg-white p-6 md:col-span-2 md:p-8">
              <h3 id="enterprise-solutions" className="text-2xl font-semibold tracking-tight">Request a custom demo</h3>
              <p className="text-neutral-600">See how an operator can take control of a team computer while a teammate watches the live desktop. We’ll use sample data for the walkthrough.</p>
              <Link to="/docs/#self-hosting" className="text-sm font-semibold underline underline-offset-4">Self-hosting guide</Link>
              <button type="button" onClick={() => openRequestDemoFlow('demo')}
                className="mt-auto rounded-lg border border-[var(--aglit-color-border)] px-4 py-2 text-sm font-semibold text-[var(--aglit-color-text)] hover:bg-[var(--aglit-color-raised)]">
                Talk to us
              </button>
            </div>
          </div>
        </section>

      </main>}

      {isLoginDialogOpen && (
        <dialog
          ref={loginModalRef}
          aria-label={isLoginDialogEmailMode ? 'Email sign-in' : 'Sign in or sign up'}
          aria-modal="true"
          onCancel={event => {
            event.preventDefault();
            cancelLoginDialog();
          }}
          className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-[400px] overflow-y-auto rounded-2xl border-0 bg-transparent p-0 backdrop:bg-black/45 backdrop:backdrop-blur-sm"
        >
          <div className="aglit-auth-surface w-full max-w-[400px] overflow-hidden rounded-2xl border border-black/10 bg-white shadow-[0_28px_84px_-38px_rgba(0,0,0,0.52)]">
            {isLoginDialogEmailMode ? (
              <CompanyEmailLoginDialog
                isOpen
                title="Email"
                emailPromptText={
                  isInvitationLogin ? 'To accept this invite, login below' : 'Enter your email to receive a one-time verification code.'
                }
                emailPlaceholder={
                  ('name@example.com')
                }
                companyLogoSrc={loginDialogBrandLogo}
                companyName={loginDialogCompanyName}
                onRequestCode={handleLoginEmailRequest}
                onGoogleSignIn={loginHint => startLoginSignIn('google', loginHint)}
                onVerifyCode={handleLoginEmailVerify}
                onClose={cancelLoginDialog}
                onDialogShown={() => {
                  trackEvent('login_modal_shown', {
                    surface: 'marketing_login_email_modal',
                  });
                }}
                showCloseButton
                showHeader
                className="w-full rounded-none border-0 bg-transparent shadow-none"
                contentClassName="px-8 pb-8"
              />
            ) : (
              <>
                <AuthenticationDialogHeader title="Sign in or sign up"
                  description={isInvitationLogin ? 'To accept this invite, login below' : 'Continue with your preferred sign-in method.'}
                  onClose={cancelLoginDialog} />
                <div className="space-y-3 bg-white px-8 pb-8 text-black">
                  {loginOptions.loading ? <p role="status">Loading sign-in options…</p> : null}
                  {loginOptions.error ? <p role="alert">{loginOptions.error} <button type="button" onClick={loginOptions.reload}>Retry</button></p> : null}
                  {loginOptions.providers.map(provider => <Fragment key={provider.id}>
                  {provider.protocol === 'oidc' ? <button type="button" onClick={() => window.location.assign(loginOrigin + '/auth/providers/' + encodeURIComponent(provider.id) + '/start')} className="home-signin-provider flex w-full items-center justify-center gap-2 rounded-lg border border-black/15 bg-white px-4 py-2.5 text-sm font-medium text-black transition hover:bg-neutral-50">{provider.id === 'tailscale' ? <TailscaleIcon/> : provider.iconUrl ? <img src={provider.iconUrl} alt="" referrerPolicy="no-referrer" className="h-4 w-4"/> : null}Continue with {provider.displayName}</button> : null}
                  {provider.protocol === 'native' && provider.id === 'email' ? (
                  <button
                    type="button"
                    onClick={openLoginEmailDialog}
                    className="home-signin-provider flex w-full items-center justify-center gap-2 rounded-lg border border-black/15 bg-white px-4 py-2.5 text-sm font-medium text-black transition hover:bg-neutral-50"
                  >
                    <span>Email</span>
                  </button>
                  ) : null}
                    {provider.protocol === 'native' && provider.id === 'google' ? (
                    <button
                      type="button"
                      onClick={() => {
                        void startLoginSignIn('google');
                      }}
                      disabled={loginAuthProvider !== null}
                      aria-busy={loginAuthProvider === 'google'}
                      className="home-signin-provider flex w-full items-center justify-center gap-2 rounded-lg border border-black/15 bg-white px-4 py-2.5 text-sm font-medium text-black transition hover:bg-neutral-50 disabled:opacity-60"
                    >
                      {loginAuthProvider === 'google' ? (
                        <div className="home-signin-spinner h-4 w-4 animate-spin rounded-lg" />
                      ) : (
                        <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                          <path
                            fill="#4285F4"
                            d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                          />
                          <path
                            fill="#34A853"
                            d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                          />
                          <path
                            fill="#FBBC05"
                            d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                          />
                          <path
                            fill="#EA4335"
                            d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                          />
                        </svg>
                      )}
                      <span>Continue with Google</span>
                    </button>
                    ) : null}
                    {provider.protocol === 'native' && provider.id === 'apple' ? (
                    <button
                      type="button"
                      onClick={() => {
                        void startLoginSignIn('apple');
                      }}
                      disabled={loginAuthProvider !== null}
                      aria-busy={loginAuthProvider === 'apple'}
                      className="home-signin-provider flex w-full items-center justify-center gap-2 rounded-lg border border-black bg-black px-4 py-2.5 text-sm font-medium text-white transition hover:bg-neutral-800 disabled:opacity-60"
                    >
                      {loginAuthProvider === 'apple' ? (
                        <div className="home-signin-spinner h-4 w-4 animate-spin rounded-lg" />
                      ) : (
                        <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                          <path
                            fill="white"
                            d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"
                          />
                        </svg>
                      )}
                      <span>Continue with Apple</span>
                    </button>
                    ) : null}
                  </Fragment>)}
                  <p className="text-xs leading-relaxed text-black/60">By continuing, you agree to the <a className="underline" href="https://aglit.ai/terms/" target="_blank" rel="noopener noreferrer">Terms of Service</a> and acknowledge the <a className="underline" href="https://aglit.ai/privacy/" target="_blank" rel="noopener noreferrer">Privacy Policy</a>, including product usage analytics. You must be 13 or older.</p>
                  {loginAuthError && <p role="alert" className="text-sm text-rose-300">{loginAuthError}</p>}
                </div>
              </>
            )}
          </div>
        </dialog>
      )}

      {isDemoModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm">
          <div className="home-demo-request-surface w-full max-w-md rounded-2xl border border-black/10 bg-white p-5 text-black shadow-[0_28px_84px_-38px_rgba(0,0,0,0.52)]">
            {demoModalMode !== 'login' ? (
              <div className="mb-3 flex items-start justify-between gap-3">
                <div>
                  {demoModalMode === 'ineligible' && (
                    <>
                      <h2 className="text-lg font-semibold text-black">
                        Your company is not whitelisted yet.
                      </h2>
                      <p className="mt-1 text-sm text-black/62">
                        Register your email and we will follow up about Console access.
                      </p>
                    </>
                  )}
                  {demoModalMode === 'demo' && (
                    <>
                      <h2 className="text-lg font-semibold text-black">Request a private demo</h2>
                      <p className="mt-1 text-sm text-black/62">
                        We’ll use your work email to arrange a walkthrough. You won’t need to share files or give us access to your systems.
                      </p>
                    </>
                  )}
                  {demoModalMode === 'request' && (
                    <>
                      <h2 className="text-lg font-semibold text-black">Request Console Access</h2>
                      <p className="mt-1 text-sm text-black/62">
                        Share your email and we will follow up to get your company approved.
                      </p>
                    </>
                  )}

                </div>
                <button
                  type="button"
                  onClick={closeDemoModal}
                  disabled={isDemoRequestSubmitting}
                  className="rounded-md border border-black/15 px-2 py-1 text-xs font-medium text-black/70 transition-colors hover:border-black/30 hover:text-black disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Close
                </button>
              </div>
            ) : null}

            {demoModalMode === 'login' && (
              <CompanyEmailLoginDialog
                isOpen
                title="Login"
                emailPromptText={
                  ('Use your company email to access the app.')
                }
                emailPlaceholder={
                  ('you@example.com')
                }
                companyLogoSrc={loginDialogBrandLogo}
                companyName={loginDialogCompanyName}
                onRequestCode={handleDemoEmailRequest}
                onGoogleSignIn={loginHint => startLoginSignIn('google', loginHint)}
                onVerifyCode={handleDemoEmailVerify}
                onSuccess={closeDemoModal}
                onClose={closeDemoModal}
                onDialogShown={() => {
                  trackEvent('try_demo_login_modal_shown', {
                    surface: 'marketing_try_demo_modal',
                  });
                }}
                showCloseButton
                showHeader
                className="w-full bg-transparent border-0 shadow-none"
                contentClassName=""
              />
            )}

            {demoModalMode === 'ineligible' && (
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={() => openRequestDemoFlow('request')}
                  className="inline-flex h-10 w-full items-center justify-center rounded-full border border-black bg-black px-4 text-sm font-semibold text-white transition hover:bg-neutral-800"
                >
                  Register email
                </button>
              </div>
            )}

            {(demoModalMode === 'request' || demoModalMode === 'demo') && (
              <form onSubmit={handleDemoRequestSubmit} className="space-y-3">
                <label
                  htmlFor="demo-request-email"
                  className="block text-xs font-medium text-black/62"
                >
                  Work email
                </label>
                <input
                  id="demo-request-email"
                  type="email"
                  autoComplete="email"
                  value={demoEmail}
                  onChange={event => {
                    setDemoEmail(event.target.value);
                    setDemoRequestSuccess(null);
                    setDemoRequestError(null);
                  }}
                  disabled={isDemoRequestSubmitting}
                  className="w-full rounded-lg border border-black/15 bg-white px-3 py-2 text-base text-black outline-none transition-colors focus:border-black sm:text-sm"
                  placeholder="you@example.com"
                  required
                />
                {demoRequestError && <p role="alert" className="text-sm text-rose-700">{demoRequestError}</p>}
                {demoRequestSuccess && (
                  <p role="status" className="text-sm text-emerald-800">{demoRequestSuccess}</p>
                )}

                <button
                  type="submit"
                  disabled={isDemoRequestSubmitting || Boolean(demoRequestSuccess)}
                  className="inline-flex h-10 w-full items-center justify-center rounded-full border border-black bg-black px-4 text-sm font-semibold text-white transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-70"
                >
                  {isDemoRequestSubmitting ? 'Submitting...' : demoRequestSuccess ? 'Request sent' : 'Submit request'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {!isSignInPage && <><div className="home-footer-spacer" aria-hidden="true" /><Footer fixed homepage /></>}
    </div>
  );
}

export function HomePage() {
  return <MarketingHomePage />;
}
