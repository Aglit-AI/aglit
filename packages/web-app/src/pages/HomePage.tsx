import { type FormEvent, Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import aglitSplashScreenVideo from '../assets/aglit-splash-screen.mp4';
import productAppUsageScreenshot from '../assets/product-app-usage.png';
import productBrowserUsageScreenshot from '../assets/product-browser-usage.png';
import productMemoryAgentCreationScreenshot from '../assets/product-memory-agent-creation.png';
import productMobileUsageScreenshot from '../assets/product-mobile-usage.png';
import productSecurityScreenshot from '../assets/product-security.png';
import productTerminalUsageScreenshot from '../assets/product-terminal-usage.png';
import productToolsScreenshot from '../assets/product-tools.png';
import productWebhooksTasksScreenshot from '../assets/product-webhooks-tasks.png';
import { Footer } from '../components/Footer';
import { LogoBadge } from '../components/LogoBadge';
import { Apple, Sparkles, Windows } from '../components/icons';
import { API_BASE_URL, APP_CHAT_BASE_URL } from '../config';
import {
  consumeOAuthState,
  consumeXRequestTokenSecret,
  ensureHostSessionCookies,
  getAppProtocolPrefix,
  getAppleOAuthRedirectUri,
  getOAuthRedirectUri,
  useAuth,
} from '../hooks/useAuth';
import { useStartupSplash } from '../hooks/useStartupSplash';
import { type TranslationKey, useTypedTranslation } from '../i18n';
import { buildTrackedExternalUrl, trackEvent, trackLinkClick } from '../utils/analytics';
import {
  type DesktopPlatform,
  findReleaseAsset,
  getDesktopReleaseTarget,
  getDesktopReleaseTargetFor,
} from '../utils/desktopRelease';

const AppPortalHomePage = lazy(() =>
  import('./AppPortalHomePage').then(module => ({ default: module.AppPortalHomePage }))
);

const USER_SESSION_SYNC_PATH = '/remote-access/user/api/session/sync';
const APP_PROTOCOL_PREFIX = getAppProtocolPrefix();
const FACEBOOK_DESKTOP_STATE_MARKER = '::facebook-desktop::';
const TRY_DEMO_INTENT_STORAGE_KEY = 'aglit_try_demo_intent';
const HERO_BENEFIT_KEYS = [
  'webApp.marketing.heroBenefits.explicitApprovals',
  'webApp.marketing.heroBenefits.scopedAccess',
  'webApp.marketing.heroBenefits.dataControl',
] as const;
const HERO_PROOF_POINT_KEYS = [
  'webApp.marketing.heroProofPoints.freeForPersonalUse',
  'webApp.marketing.heroProofPoints.noCreditCardRequired',
  'webApp.marketing.heroProofPoints.localFirstControl',
] as const;
const HERO_DESKTOP_PLATFORMS = ['mac', 'win'] as const;
type HeroDesktopPlatform = (typeof HERO_DESKTOP_PLATFORMS)[number];
type DemoModalMode = 'login' | 'ineligible' | 'request';
type TryDemoEligibilityState = 'idle' | 'checking' | 'eligible' | 'ineligible';

const BACKGROUND_SPARKLES = [
  { left: '8%', top: '12%', size: 2.2, opacity: 0.78, delay: '0s', duration: '6.2s' },
  { left: '16%', top: '28%', size: 2.6, opacity: 0.74, delay: '0.7s', duration: '6.8s' },
  { left: '24%', top: '16%', size: 1.9, opacity: 0.72, delay: '1.2s', duration: '5.9s' },
  { left: '33%', top: '24%', size: 2.4, opacity: 0.8, delay: '0.4s', duration: '6.6s' },
  { left: '42%', top: '11%', size: 1.8, opacity: 0.68, delay: '1.6s', duration: '6.1s' },
  { left: '52%', top: '19%', size: 2.5, opacity: 0.76, delay: '1s', duration: '6.4s' },
  { left: '61%', top: '9%', size: 1.9, opacity: 0.7, delay: '1.9s', duration: '5.7s' },
  { left: '70%', top: '22%', size: 2.3, opacity: 0.76, delay: '0.6s', duration: '6.9s' },
  { left: '80%', top: '15%', size: 2.1, opacity: 0.82, delay: '1.3s', duration: '5.8s' },
  { left: '89%', top: '26%', size: 1.8, opacity: 0.7, delay: '2.1s', duration: '6.5s' },
  { left: '11%', top: '54%', size: 2.2, opacity: 0.66, delay: '2.5s', duration: '6.7s' },
  { left: '25%', top: '62%', size: 1.9, opacity: 0.7, delay: '1.8s', duration: '6s' },
  { left: '38%', top: '70%', size: 2.4, opacity: 0.74, delay: '2.2s', duration: '7s' },
  { left: '54%', top: '63%', size: 2.1, opacity: 0.72, delay: '1.5s', duration: '5.8s' },
  { left: '67%', top: '72%', size: 2.5, opacity: 0.76, delay: '2.7s', duration: '6.2s' },
  { left: '79%', top: '60%', size: 2.2, opacity: 0.74, delay: '2s', duration: '6.4s' },
  { left: '87%', top: '76%', size: 1.9, opacity: 0.68, delay: '2.4s', duration: '6.9s' },
] as const;

const getFacebookDesktopCallbackPort = (state: string): string => {
  const markerIndex = state.indexOf(FACEBOOK_DESKTOP_STATE_MARKER);
  if (markerIndex === -1) {
    return '49217';
  }
  const encodedConfig = state.slice(markerIndex + FACEBOOK_DESKTOP_STATE_MARKER.length).trim();
  const port = encodedConfig.split('::')[1]?.trim() ?? '';
  return /^\d+$/.test(port) ? port : '49217';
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

type ShowcaseImageSlide = {
  id: string;
  titleKey: TranslationKey;
  shortTitleKey: TranslationKey;
  image: string;
  imageAltKey: TranslationKey;
  imageFit: 'cover' | 'contain';
  imagePosition: string;
};

type ShowcaseVideoSlide = {
  id: string;
  titleKey: TranslationKey;
  shortTitleKey: TranslationKey;
  video: string;
  videoAltKey: TranslationKey;
  videoFit: 'cover' | 'contain';
  videoPosition: string;
};

type ShowcaseTextSlide = {
  id: string;
  titleKey: TranslationKey;
  shortTitleKey: TranslationKey;
  textKey: TranslationKey;
  kind: 'text';
};

type ShowcaseSlide = ShowcaseImageSlide | ShowcaseVideoSlide | ShowcaseTextSlide;

const isImageSlide = (slide: ShowcaseSlide): slide is ShowcaseImageSlide => {
  return 'image' in slide;
};

const isVideoSlide = (slide: ShowcaseSlide): slide is ShowcaseVideoSlide => {
  return 'video' in slide;
};

const SHOWCASE_SLIDES: ShowcaseSlide[] = [
  {
    id: 'voice-mode',
    titleKey: 'webApp.marketing.showcase.voiceMode.title',
    shortTitleKey: 'webApp.marketing.showcase.voiceMode.shortTitle',
    video: aglitSplashScreenVideo,
    videoAltKey: 'webApp.marketing.showcase.voiceMode.imageAlt',
    videoFit: 'cover',
    videoPosition: 'center center',
  },
  {
    id: 'control-terminal',
    titleKey: 'webApp.marketing.showcase.controlTerminal.title',
    shortTitleKey: 'webApp.marketing.showcase.controlTerminal.shortTitle',
    image: productTerminalUsageScreenshot,
    imageAltKey: 'webApp.marketing.showcase.controlTerminal.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'control-browser',
    titleKey: 'webApp.marketing.showcase.controlBrowser.title',
    shortTitleKey: 'webApp.marketing.showcase.controlBrowser.shortTitle',
    image: productBrowserUsageScreenshot,
    imageAltKey: 'webApp.marketing.showcase.controlBrowser.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'control-apps',
    titleKey: 'webApp.marketing.showcase.controlApps.title',
    shortTitleKey: 'webApp.marketing.showcase.controlApps.shortTitle',
    image: productAppUsageScreenshot,
    imageAltKey: 'webApp.marketing.showcase.controlApps.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'secure-approvals',
    titleKey: 'webApp.marketing.showcase.secureApprovals.title',
    shortTitleKey: 'webApp.marketing.showcase.secureApprovals.shortTitle',
    image: productSecurityScreenshot,
    imageAltKey: 'webApp.marketing.showcase.secureApprovals.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'scheduled-tasks-webhooks',
    titleKey: 'webApp.marketing.showcase.scheduledTasks.title',
    shortTitleKey: 'webApp.marketing.showcase.scheduledTasks.shortTitle',
    image: productWebhooksTasksScreenshot,
    imageAltKey: 'webApp.marketing.showcase.scheduledTasks.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'smart-wake-word-summon',
    titleKey: 'webApp.marketing.showcase.smartWakeWord.title',
    shortTitleKey: 'webApp.marketing.showcase.smartWakeWord.shortTitle',
    textKey: 'webApp.marketing.showcase.smartWakeWord.text',
    kind: 'text',
  },
  {
    id: 'anywhere-access-phone',
    titleKey: 'webApp.marketing.showcase.anywhereAccessPhone.title',
    shortTitleKey: 'webApp.marketing.showcase.anywhereAccessPhone.shortTitle',
    image: productMobileUsageScreenshot,
    imageAltKey: 'webApp.marketing.showcase.anywhereAccessPhone.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'memory-learning-custom-agents',
    titleKey: 'webApp.marketing.showcase.memoryLearning.title',
    shortTitleKey: 'webApp.marketing.showcase.memoryLearning.shortTitle',
    image: productMemoryAgentCreationScreenshot,
    imageAltKey: 'webApp.marketing.showcase.memoryLearning.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'integrate-existing-tools-actions',
    titleKey: 'webApp.marketing.showcase.integrateTools.title',
    shortTitleKey: 'webApp.marketing.showcase.integrateTools.shortTitle',
    image: productToolsScreenshot,
    imageAltKey: 'webApp.marketing.showcase.integrateTools.imageAlt',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
];

function MarketingHomePage() {
  const { t } = useTypedTranslation();
  const {
    user,
    isLoading: authLoading,
    signIn,
    signInWithX,
    signInWithApple,
    checkAuth,
  } = useAuth();
  useStartupSplash(!authLoading);
  const navigate = useNavigate();
  const [isMobileApp, setIsMobileApp] = useState(false);
  const [activeSlideIndex, setActiveSlideIndex] = useState(0);
  const [isShowcasePaused, setIsShowcasePaused] = useState(false);
  const [isDemoModalOpen, setIsDemoModalOpen] = useState(false);
  const [demoModalMode, setDemoModalMode] = useState<DemoModalMode>('login');
  const [demoEmail, setDemoEmail] = useState('');
  const [isDemoRequestSubmitting, setIsDemoRequestSubmitting] = useState(false);
  const [demoRequestError, setDemoRequestError] = useState<string | null>(null);
  const [demoRequestSuccess, setDemoRequestSuccess] = useState<string | null>(null);
  const [tryDemoAuthError, setTryDemoAuthError] = useState<string | null>(null);
  const [tryDemoAuthProvider, setTryDemoAuthProvider] = useState<'google' | 'apple' | 'x' | null>(
    null
  );
  const [tryDemoEligibilityState, setTryDemoEligibilityState] =
    useState<TryDemoEligibilityState>('idle');
  const [oauthAppRedirectUrl, setOauthAppRedirectUrl] = useState<string | null>(null);

  useEffect(() => {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
    setIsMobileApp(ua.includes('aglit-mobile'));
  }, []);

  useEffect(() => {
    if (isShowcasePaused) {
      return;
    }

    const intervalId = window.setInterval(() => {
      setActiveSlideIndex(prevIndex => (prevIndex + 1) % SHOWCASE_SLIDES.length);
    }, 5000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [isShowcasePaused]);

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
    if (authLoading || !user || typeof window === 'undefined') {
      return;
    }

    const hasTryDemoIntent = window.sessionStorage.getItem(TRY_DEMO_INTENT_STORAGE_KEY) === '1';
    if (!hasTryDemoIntent) {
      return;
    }

    let cancelled = false;
    setTryDemoEligibilityState('checking');

    void (async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/users/me/demo-eligibility`, {
          method: 'GET',
          credentials: 'include',
        });
        if (!response.ok) {
          throw new Error(`Eligibility check failed (${response.status})`);
        }

        const payload = (await response.json()) as { eligible?: boolean };
        if (cancelled) {
          return;
        }

        window.sessionStorage.removeItem(TRY_DEMO_INTENT_STORAGE_KEY);
        if (payload.eligible === true) {
          setTryDemoEligibilityState('eligible');
          setIsDemoModalOpen(false);
          setDemoModalMode('login');
          setTryDemoAuthError(null);
          return;
        }

        setTryDemoEligibilityState('ineligible');
        setIsDemoModalOpen(true);
        setDemoModalMode('ineligible');
        setTryDemoAuthError(null);
      } catch (error) {
        if (cancelled) {
          return;
        }

        console.error('Try demo eligibility check failed:', error);
        window.sessionStorage.removeItem(TRY_DEMO_INTENT_STORAGE_KEY);
        setTryDemoEligibilityState('ineligible');
        setIsDemoModalOpen(true);
        setDemoModalMode('ineligible');
        setTryDemoAuthError(
          'Sorry, your company is not eligible for a free demo. You can still request one below.'
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authLoading, user]);

  useEffect(() => {
    if (authLoading || !user) {
      return;
    }
    if (typeof window === 'undefined') {
      return;
    }
    if (tryDemoEligibilityState === 'checking' || tryDemoEligibilityState === 'ineligible') {
      return;
    }
    if (window.sessionStorage.getItem(TRY_DEMO_INTENT_STORAGE_KEY) === '1') {
      return;
    }
    try {
      const targetOrigin = new URL(APP_CHAT_BASE_URL).origin;
      if (window.location.origin !== targetOrigin) {
        window.location.replace(APP_CHAT_BASE_URL);
      }
    } catch {
      // ignore malformed URL
    }
  }, [authLoading, tryDemoEligibilityState, user]);

  // Handle OAuth callback (Google and Apple)
  useEffect(() => {
    const handleOAuthCallback = async () => {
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
          typeof state === 'string' ? getFacebookDesktopCallbackPort(state) : '49217';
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
      const isGoogleNativeFlow = typeof state === 'string' && state.includes('::native::');
      const isFacebookNativeFlow =
        typeof state === 'string' && state.includes('::facebook-native::');
      const isFacebookDesktopFlow =
        typeof state === 'string' && state.includes(FACEBOOK_DESKTOP_STATE_MARKER);

      // Handle Apple error
      if (appleError) {
        console.error('Apple Sign In error:', appleError);
        navigate('/', { replace: true });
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
            console.error('Invalid Apple OAuth state');
            navigate('/', { replace: true });
            return;
          }

          // Call create-with-oauth with Apple provider
          const redirectUri = getAppleOAuthRedirectUri();
          const response = await fetch(`${API_BASE_URL}/users/create-with-oauth`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({
              provider: 'apple',
              identityToken: appleIdToken,
              authorizationCode: appleCode || undefined,
              redirectUri,
              firstName: appleFirstName || undefined,
              lastName: appleLastName || undefined,
            }),
          });

          if (response.ok) {
            const data = await response.json();
            if (typeof data.seatWarning === 'string' && data.seatWarning.trim().length > 0) {
              alert(data.seatWarning);
            }

            if (data.sessionId && typeof window !== 'undefined') {
              const isAppHost = window.location.hostname === 'app.aglit.ai';
              try {
                const syncPayload = {
                  sessionId: data.sessionId,
                  csrfToken: data.csrfToken,
                  accessToken: typeof data.accessToken === 'string' ? data.accessToken : null,
                  refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
                  accessTokenExpiresAt:
                    typeof data.accessTokenExpiresAt === 'string'
                      ? data.accessTokenExpiresAt
                      : null,
                };

                if (isAppHost) {
                  ensureHostSessionCookies({
                    sessionId: data.sessionId,
                    csrfToken: data.csrfToken,
                    accessToken: typeof data.accessToken === 'string' ? data.accessToken : null,
                    refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
                    accessTokenExpiresAt:
                      typeof data.accessTokenExpiresAt === 'string'
                        ? data.accessTokenExpiresAt
                        : null,
                  });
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
            }
            navigate('/', { replace: true });
            await checkAuth();
          } else {
            console.error('Apple OAuth failed:', await response.text());
            navigate('/', { replace: true });
          }
        } catch (error) {
          console.error('Apple OAuth callback error:', error);
          navigate('/', { replace: true });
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

          const response = await fetch(`${API_BASE_URL}/users/create-with-oauth`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({
              provider: 'x',
              oauthToken,
              oauthVerifier,
              oauthTokenSecret,
            }),
          });

          if (response.ok) {
            const data = await response.json();
            if (typeof data.seatWarning === 'string' && data.seatWarning.trim().length > 0) {
              alert(data.seatWarning);
            }

            if (data.sessionId && typeof window !== 'undefined') {
              const isAppHost = window.location.hostname === 'app.aglit.ai';
              try {
                const syncPayload = {
                  sessionId: data.sessionId,
                  csrfToken: data.csrfToken,
                  accessToken: typeof data.accessToken === 'string' ? data.accessToken : null,
                  refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
                  accessTokenExpiresAt:
                    typeof data.accessTokenExpiresAt === 'string'
                      ? data.accessTokenExpiresAt
                      : null,
                };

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
            }
            navigate('/', { replace: true });
            await checkAuth();
          } else {
            console.error('X OAuth failed:', await response.text());
          }
        } catch (error) {
          console.error('X OAuth callback error:', error);
        }
        return;
      }

      if (code && state) {
        try {
          // Verify state
          const isManagedExternallyFlow =
            isGoogleNativeFlow || isFacebookNativeFlow || isFacebookDesktopFlow;
          const savedState = consumeOAuthState();
          if (!isManagedExternallyFlow && savedState && savedState !== state) {
            console.error('Invalid OAuth state');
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

          // Exchange code for tokens (Google flow)
          const redirectUri = getOAuthRedirectUri();
          const response = await fetch(`${API_BASE_URL}/users/create-with-oauth`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ provider: 'google', authorizationCode: code, redirectUri }),
          });

          if (response.ok) {
            const data = await response.json();
            if (typeof data.seatWarning === 'string' && data.seatWarning.trim().length > 0) {
              alert(data.seatWarning);
            }

            if (data.sessionId && typeof window !== 'undefined') {
              const isAppHost = window.location.hostname === 'app.aglit.ai';
              try {
                const syncPayload = {
                  sessionId: data.sessionId,
                  csrfToken: data.csrfToken,
                  accessToken: typeof data.accessToken === 'string' ? data.accessToken : null,
                  refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
                  accessTokenExpiresAt:
                    typeof data.accessTokenExpiresAt === 'string'
                      ? data.accessTokenExpiresAt
                      : null,
                };

                if (isAppHost) {
                  ensureHostSessionCookies({
                    sessionId: data.sessionId,
                    csrfToken: data.csrfToken,
                    accessToken: typeof data.accessToken === 'string' ? data.accessToken : null,
                    refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
                    accessTokenExpiresAt:
                      typeof data.accessTokenExpiresAt === 'string'
                        ? data.accessTokenExpiresAt
                        : null,
                  });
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
            }
            navigate('/', { replace: true });

            // Trigger auth check
            await checkAuth();
          }
        } catch (error) {
          console.error('OAuth callback error:', error);
        }
      }
    };

    handleOAuthCallback();
  }, [checkAuth, navigate]);

  const startOAuthFlow = useCallback(() => {
    trackEvent('login_click', {
      provider: 'google',
      surface: 'marketing_hero',
    });
    signIn();
  }, [signIn]);

  const handleDownloadFor = useCallback(async (platform: DesktopPlatform) => {
    trackEvent('download_click', {
      platform,
      surface: 'marketing_hero',
      asset_type: 'desktop_app',
    });

    const { releaseApiUrl, releasePageUrl, assetExtensions } = getDesktopReleaseTargetFor(platform);
    try {
      const response = await fetch(releaseApiUrl);
      const release = await response.json();
      const asset = findReleaseAsset(release, assetExtensions);

      if (asset?.browser_download_url) {
        const trackedUrl = buildTrackedExternalUrl(asset.browser_download_url, {
          campaign: 'desktop_download',
          content: `marketing_hero_${platform}`,
        });
        trackLinkClick('download_navigate', trackedUrl, {
          platform,
          source: 'github_release_asset',
        });
        window.location.href = trackedUrl;
      } else {
        const trackedUrl = buildTrackedExternalUrl(releasePageUrl, {
          campaign: 'desktop_download',
          content: `marketing_fallback_${platform}`,
        });
        trackLinkClick('download_navigate', trackedUrl, {
          platform,
          source: 'release_page_fallback',
        });
        window.open(trackedUrl, '_blank', 'noopener');
      }
    } catch (error) {
      console.error('Error fetching desktop release:', error);
      const trackedUrl = buildTrackedExternalUrl(releasePageUrl, {
        campaign: 'desktop_download',
        content: `marketing_error_fallback_${platform}`,
      });
      trackLinkClick('download_navigate', trackedUrl, {
        platform,
        source: 'release_page_error_fallback',
      });
      window.open(trackedUrl, '_blank', 'noopener');
    }
  }, []);

  const closeDemoModal = useCallback(() => {
    if (isDemoRequestSubmitting) {
      return;
    }
    setIsDemoModalOpen(false);
    setDemoModalMode('login');
    setDemoEmail('');
    setDemoRequestError(null);
    setDemoRequestSuccess(null);
    setTryDemoAuthError(null);
    setTryDemoAuthProvider(null);
  }, [isDemoRequestSubmitting]);

  const openTryDemoModal = useCallback(() => {
    trackEvent('try_demo_click', {
      surface: 'marketing_nav',
    });
    setIsDemoModalOpen(true);
    setDemoModalMode('login');
    setDemoRequestError(null);
    setDemoRequestSuccess(null);
    setTryDemoAuthError(null);
    setTryDemoAuthProvider(null);
  }, []);

  const openRequestDemoFlow = useCallback(() => {
    trackEvent('request_demo_click', {
      surface: 'marketing_try_demo_ineligible',
    });
    setDemoModalMode('request');
    setDemoRequestError(null);
    setDemoRequestSuccess(null);
    setTryDemoAuthError(null);
    setTryDemoAuthProvider(null);
  }, []);

  const startTryDemoSignIn = useCallback(
    async (provider: 'google' | 'apple' | 'x') => {
      if (typeof window !== 'undefined') {
        window.sessionStorage.setItem(TRY_DEMO_INTENT_STORAGE_KEY, '1');
      }

      setTryDemoAuthError(null);
      setTryDemoAuthProvider(provider);
      setTryDemoEligibilityState('idle');

      trackEvent('try_demo_login_click', {
        provider,
        surface: 'marketing_try_demo_modal',
      });

      try {
        if (provider === 'google') {
          signIn();
          return;
        }
        if (provider === 'apple') {
          signInWithApple();
          return;
        }
        await signInWithX();
      } catch (error) {
        if (typeof window !== 'undefined') {
          window.sessionStorage.removeItem(TRY_DEMO_INTENT_STORAGE_KEY);
        }
        console.error('Try demo sign-in failed:', error);
        setTryDemoAuthError('Failed to start sign-in. Please try again.');
        setTryDemoAuthProvider(null);
      }
    },
    [signIn, signInWithApple, signInWithX]
  );

  const handleDemoRequestSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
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
        const response = await fetch(`${API_BASE_URL}/demo-requests`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: normalizedEmail }),
        });

        if (!response.ok) {
          throw new Error(`Request failed (${response.status})`);
        }

        trackEvent('request_demo_submit', {
          surface: 'marketing_nav',
          status: 'success',
        });
        setDemoRequestSuccess('Thanks - we received your demo request and will reach out soon.');
      } catch (error) {
        console.error('Demo request failed:', error);
        trackEvent('request_demo_submit', {
          surface: 'marketing_nav',
          status: 'error',
        });
        setDemoRequestError('Failed to submit your request. Please try again.');
      } finally {
        setIsDemoRequestSubmitting(false);
      }
    },
    [demoEmail]
  );

  const activeSlide = SHOWCASE_SLIDES[activeSlideIndex];
  const detectedDesktopPlatform = getDesktopReleaseTarget().platform;
  const primaryDesktopPlatform: HeroDesktopPlatform =
    detectedDesktopPlatform === 'win' ? 'win' : 'mac';
  const orderedDesktopPlatforms: HeroDesktopPlatform[] =
    primaryDesktopPlatform === 'win' ? ['win', 'mac'] : ['mac', 'win'];

  return (
    <div className="home-page safe-area-container relative flex min-h-screen flex-col overflow-x-hidden bg-slate-950 text-white">
      {/* ── Background ── */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_14%_12%,rgba(59,130,246,0.24),transparent_40%),radial-gradient(circle_at_86%_18%,rgba(56,189,248,0.18),transparent_38%),linear-gradient(to_bottom,rgba(15,23,42,0.52),rgba(2,6,23,0.9))]" />
        <div className="absolute inset-0 opacity-70 bg-[radial-gradient(circle_at_24%_76%,rgba(56,189,248,0.14),transparent_42%),radial-gradient(circle_at_78%_66%,rgba(37,99,235,0.16),transparent_46%),radial-gradient(circle_at_50%_18%,rgba(14,165,233,0.09),transparent_34%)] bg-[length:220%_220%] animate-gradient" />
        <div className="absolute left-[10%] top-[9%] h-[22rem] w-[22rem] rounded-full bg-blue-500/22 blur-[115px] animate-pulse" />
        <div
          className="absolute right-[10%] top-[20%] h-[21rem] w-[21rem] rounded-full bg-cyan-500/18 blur-[110px] animate-pulse"
          style={{ animationDelay: '0.9s' }}
        />
        <div
          className="absolute bottom-[8%] left-[38%] h-[23rem] w-[23rem] rounded-full bg-sky-500/14 blur-[120px] animate-pulse"
          style={{ animationDelay: '1.8s' }}
        />
        <div className="absolute inset-0">
          {BACKGROUND_SPARKLES.map((sparkle, index) => (
            <span
              key={`sparkle-${index}`}
              className="absolute rounded-full bg-cyan-100 shadow-[0_0_14px_rgba(125,211,252,0.86)] animate-float"
              style={{
                left: sparkle.left,
                top: sparkle.top,
                width: `${sparkle.size}px`,
                height: `${sparkle.size}px`,
                opacity: sparkle.opacity,
                animationDelay: sparkle.delay,
                animationDuration: sparkle.duration,
              }}
            />
          ))}
        </div>
        <div className="absolute inset-0 opacity-45 bg-[linear-gradient(rgba(56,189,248,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(56,189,248,0.02)_1px,transparent_1px)] bg-[size:96px_96px] [mask-image:radial-gradient(ellipse_82%_60%_at_50%_40%,#000_65%,transparent_100%)]" />
        <div className="absolute inset-0 bg-[linear-gradient(to_bottom,rgba(15,23,42,0.2),rgba(2,6,23,0.75))]" />
      </div>

      {/* ── Sticky Nav ── */}
      <header className="fixed inset-x-0 top-0 z-50 border-b border-cyan-300/[0.07] bg-slate-950/80 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
          <LogoBadge className="origin-left scale-90" />
          {!isMobileApp && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={openTryDemoModal}
                data-analytics-skip="true"
                className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/50 bg-gradient-to-r from-blue-600 to-cyan-500 px-3.5 py-2 text-xs font-semibold text-white shadow-[0_0_20px_rgba(6,182,212,0.25)] transition-all hover:shadow-[0_0_28px_rgba(6,182,212,0.45)]"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Try a Demo
              </button>
            </div>
          )}
        </div>
      </header>

      {/* ── Main ── */}
      <main className="relative z-10 flex flex-1 flex-col items-center px-4 pb-28 pt-28 sm:px-6 sm:pt-32">
        {oauthAppRedirectUrl ? (
          <section className="mb-6 w-full max-w-2xl rounded-2xl border border-cyan-300/20 bg-slate-900/75 p-4 text-center shadow-[0_20px_70px_rgba(8,47,73,0.35)] backdrop-blur">
            <p className="text-sm text-slate-200">Completing sign-in in the app.</p>
            <p className="mt-1 text-sm text-slate-400">
              If nothing opened automatically, use the button below.
            </p>
            <a
              href={oauthAppRedirectUrl}
              className="mt-4 inline-flex items-center justify-center rounded-xl border border-cyan-300/35 bg-cyan-500/15 px-4 py-2 text-sm font-semibold text-cyan-100 transition-all hover:border-cyan-200/60 hover:bg-cyan-500/25 hover:text-white"
            >
              Open app
            </a>
          </section>
        ) : null}
        {/* ── Hero ── */}
        <section
          className="animate-fade-in-up w-full max-w-4xl text-center"
          data-analytics-section="hero"
        >
          {/* Headline */}
          <h1 className="mb-5 text-5xl font-black leading-none tracking-[-0.04em] text-white sm:text-6xl lg:text-[5.5rem]">
            {t('webApp.marketing.hero.titlePrefix')} <br className="hidden sm:block" />
            <span className="bg-gradient-to-r from-cyan-200 via-sky-200 to-blue-100 bg-clip-text text-transparent drop-shadow-[0_0_40px_rgba(56,189,248,0.5)]">
              {t('webApp.marketing.hero.titleHighlight')}
            </span>
          </h1>

          {/* Tagline */}
          <p className="mx-auto mb-10 max-w-lg text-base leading-relaxed text-slate-400 sm:text-lg">
            {t('webApp.marketing.hero.tagline')}
          </p>

          {/* CTAs */}
          {isMobileApp ? (
            <button
              type="button"
              onClick={startOAuthFlow}
              data-analytics-skip="true"
              className="inline-flex w-full max-w-[280px] items-center justify-center gap-2 rounded-xl border border-cyan-300/35 bg-cyan-500/15 px-6 py-3 text-sm font-semibold text-cyan-100 transition-all hover:border-cyan-200/60 hover:bg-cyan-500/25 hover:text-white"
            >
              <Sparkles className="h-4 w-4" />
              <span>{t('webApp.loginToContinue')}</span>
            </button>
          ) : (
            <div className="flex flex-col items-center gap-4">
              <div className="flex flex-wrap items-center justify-center gap-3">
                {orderedDesktopPlatforms.map(platform => {
                  const isPrimary = platform === primaryDesktopPlatform;
                  const Icon = platform === 'mac' ? Apple : Windows;
                  const label =
                    platform === 'mac'
                      ? t('webApp.marketing.hero.downloadMac')
                      : t('webApp.marketing.hero.downloadWindows');

                  return (
                    <button
                      key={platform}
                      type="button"
                      onClick={() => handleDownloadFor(platform)}
                      data-analytics-skip="true"
                      className={
                        isPrimary
                          ? 'shine-button animate-glow-pulse inline-flex h-12 items-center gap-2 rounded-xl border border-cyan-200/80 bg-gradient-to-r from-blue-600 via-blue-500 to-cyan-400 px-7 text-sm font-semibold text-white shadow-[0_0_40px_rgba(6,182,212,0.4)] transition-all hover:-translate-y-0.5 hover:shadow-[0_0_60px_rgba(6,182,212,0.6)]'
                          : 'inline-flex h-12 items-center gap-2 rounded-xl border border-slate-600/70 bg-slate-800/60 px-7 text-sm font-semibold text-slate-200 backdrop-blur-sm transition-all hover:-translate-y-0.5 hover:border-slate-400/70 hover:bg-slate-700/70 hover:text-white'
                      }
                    >
                      <Icon className="h-4 w-4" />
                      {label}
                    </button>
                  );
                })}
              </div>

              {/* Proof points */}
              <div className="flex flex-wrap items-center justify-center gap-2 text-xs font-medium text-slate-500">
                {HERO_PROOF_POINT_KEYS.map((proofPointKey, index) => (
                  <span key={proofPointKey} className="inline-flex items-center gap-2">
                    {index > 0 && <span className="text-slate-700">•</span>}
                    {t(proofPointKey)}
                  </span>
                ))}
              </div>

              {/* Legal */}
              <p className="text-xs text-slate-600">
                {t('webApp.marketing.legal.prefix')}{' '}
                <Link
                  to="/terms"
                  data-analytics-event="terms_link_click"
                  data-analytics-label="hero_terms_link"
                  className="text-slate-500 underline transition-colors hover:text-slate-400"
                >
                  {t('webApp.marketing.legal.terms')}
                </Link>
                ,{' '}
                <Link
                  to="/privacy"
                  data-analytics-event="privacy_link_click"
                  data-analytics-label="hero_privacy_link"
                  className="text-slate-500 underline transition-colors hover:text-slate-400"
                >
                  {t('webApp.marketing.legal.privacy')}
                </Link>
                , {t('webApp.marketing.legal.suffix')}
              </p>
            </div>
          )}
        </section>

        {/* ── Product Showcase ── */}
        <section
          className="mt-20 w-full max-w-6xl"
          data-analytics-section="product_showcase"
          onMouseEnter={() => setIsShowcasePaused(true)}
          onMouseLeave={() => setIsShowcasePaused(false)}
        >
          <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:gap-8">
            {/* Left: feature list */}
            <div className="flex shrink-0 flex-col lg:w-64 xl:w-72">
              {SHOWCASE_SLIDES.map((slide, index) => {
                const isActive = index === activeSlideIndex;
                return (
                  <button
                    key={slide.id}
                    type="button"
                    onClick={() => setActiveSlideIndex(index)}
                    className={`group w-full rounded-xl border px-4 py-3 text-left transition-all duration-200 ${
                      isActive
                        ? 'border-cyan-400/20 bg-cyan-500/[0.07]'
                        : 'border-transparent hover:bg-white/[0.03]'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <span
                        className={`mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full transition-all duration-300 ${
                          isActive
                            ? 'bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.9)]'
                            : 'bg-slate-700 group-hover:bg-slate-500'
                        }`}
                      />
                      <p
                        className={`text-sm leading-snug transition-colors duration-200 ${
                          isActive
                            ? 'font-semibold text-white'
                            : 'font-medium text-slate-500 group-hover:text-slate-400'
                        }`}
                      >
                        {isActive ? t(slide.titleKey) : t(slide.shortTitleKey)}
                      </p>
                    </div>
                    {isActive && (
                      <div className="ml-[18px] mt-2.5 h-[2px] overflow-hidden rounded-full bg-white/[0.07]">
                        <div
                          key={`progress-${activeSlideIndex}`}
                          className="h-full rounded-full bg-gradient-to-r from-blue-500 to-cyan-400"
                          style={{
                            animation: 'progress-fill 5s linear forwards',
                            animationPlayState: isShowcasePaused ? 'paused' : 'running',
                          }}
                        />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Right: screenshot */}
            <div className="min-w-0 flex-1 overflow-hidden rounded-2xl border border-white/[0.08] shadow-[0_0_0_1px_rgba(56,189,248,0.04),0_30px_80px_-20px_rgba(6,182,212,0.15),0_40px_80px_-20px_rgba(0,0,0,0.6)]">
              <div className="relative aspect-[16/10] bg-slate-900/80">
                {isImageSlide(activeSlide) ? (
                  <img
                    key={activeSlide.id}
                    src={activeSlide.image}
                    alt={t(activeSlide.imageAltKey)}
                    className="h-full w-full transition-opacity duration-500"
                    style={{
                      objectFit: activeSlide.imageFit,
                      objectPosition: activeSlide.imagePosition,
                    }}
                    decoding="async"
                    fetchPriority={activeSlideIndex === 0 ? 'high' : 'auto'}
                    width={1600}
                    height={1000}
                    loading="eager"
                  />
                ) : isVideoSlide(activeSlide) ? (
                  <video
                    key={activeSlide.id}
                    className="h-full w-full transition-opacity duration-500"
                    style={{
                      objectFit: activeSlide.videoFit,
                      objectPosition: activeSlide.videoPosition,
                    }}
                    aria-label={t(activeSlide.videoAltKey)}
                    autoPlay
                    loop
                    muted
                    playsInline
                    preload={activeSlideIndex === 0 ? 'auto' : 'metadata'}
                  >
                    <source src={activeSlide.video} type="video/mp4" />
                  </video>
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-[radial-gradient(circle_at_30%_20%,rgba(56,189,248,0.15),transparent_50%),radial-gradient(circle_at_80%_80%,rgba(14,165,233,0.12),transparent_50%),linear-gradient(135deg,rgba(15,23,42,0.98),rgba(2,6,23,0.99))] p-8 text-center">
                    <p className="text-2xl font-bold text-cyan-100">{t(activeSlide.textKey)}</p>
                  </div>
                )}
                <div className="pointer-events-none absolute inset-0 rounded-2xl ring-1 ring-inset ring-white/[0.05]" />
              </div>
            </div>
          </div>
        </section>

        {/* ── Features ── */}
        <section className="mt-28 w-full max-w-5xl" data-analytics-section="trust_features">
          <div className="mb-12 text-center">
            <h2 className="mb-3 text-2xl font-bold tracking-tight text-white sm:text-3xl">
              {t('webApp.marketing.features.title')}
            </h2>
            <p className="text-sm text-slate-500 sm:text-base">
              {t('webApp.marketing.features.subtitle')}
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            {HERO_BENEFIT_KEYS.map((benefitKey, index) => (
              <div
                key={benefitKey}
                className="group rounded-2xl border border-white/[0.06] bg-white/[0.02] p-6 transition-all duration-200 hover:border-cyan-500/20 hover:bg-cyan-500/[0.03]"
              >
                <div className="mb-4 inline-flex h-9 w-9 items-center justify-center rounded-xl bg-cyan-500/12 text-cyan-400 ring-1 ring-cyan-400/20">
                  {index === 0 && (
                    <svg
                      viewBox="0 0 20 20"
                      fill="currentColor"
                      className="h-4.5 w-4.5 h-[18px] w-[18px]"
                    >
                      <path
                        fillRule="evenodd"
                        d="M10 1.944A11.954 11.954 0 0 1 2.166 5C2.056 5.649 2 6.319 2 7c0 5.225 3.34 9.67 8 11.317C14.66 16.67 18 12.225 18 7c0-.682-.057-1.35-.166-2.001A11.954 11.954 0 0 1 10 1.944ZM11 14a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm0-7a1 1 0 1 0-2 0v3a1 1 0 1 0 2 0V7Z"
                        clipRule="evenodd"
                      />
                    </svg>
                  )}
                  {index === 1 && (
                    <svg viewBox="0 0 20 20" fill="currentColor" className="h-[18px] w-[18px]">
                      <path
                        fillRule="evenodd"
                        d="M10 1a4.5 4.5 0 0 0-4.5 4.5V9H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-.5V5.5A4.5 4.5 0 0 0 10 1Zm3 8V5.5a3 3 0 1 0-6 0V9h6Z"
                        clipRule="evenodd"
                      />
                    </svg>
                  )}
                  {index === 2 && (
                    <svg viewBox="0 0 20 20" fill="currentColor" className="h-[18px] w-[18px]">
                      <path d="M10 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3.465 14.493a1.23 1.23 0 0 0 .41 1.412A9.957 9.957 0 0 0 10 18c2.31 0 4.438-.784 6.131-2.1.43-.333.604-.903.408-1.41a7.002 7.002 0 0 0-13.074.003Z" />
                    </svg>
                  )}
                </div>
                <p className="text-sm leading-relaxed text-slate-300">{t(benefitKey)}</p>
              </div>
            ))}
          </div>
        </section>

        <section
          className="mt-16 w-full max-w-5xl rounded-2xl border border-blue-400/20 bg-slate-900/45 p-6 sm:p-8"
          data-analytics-section="security_resources"
        >
          <h2 className="text-2xl font-semibold text-white">
            {t('webApp.marketing.securityResources.title')}
          </h2>
          <p className="mt-3 max-w-3xl text-blue-200/80">
            {t('webApp.marketing.securityResources.description')}
          </p>
          <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Link
              to="/security"
              data-analytics-event="security_overview_click"
              data-analytics-label="security_resources_overview_card"
              className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
            >
              <h3 className="text-sm font-semibold text-cyan-200">
                {t('webApp.marketing.securityResources.cards.overview.title')}
              </h3>
              <p className="mt-2 text-sm text-blue-200/80">
                {t('webApp.marketing.securityResources.cards.overview.description')}
              </p>
            </Link>
            <Link
              to="/blog/topic/secure-computer-agent"
              data-analytics-event="security_topic_click"
              data-analytics-label="security_resources_secure_agent_card"
              className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
            >
              <h3 className="text-sm font-semibold text-cyan-200">
                {t('webApp.marketing.securityResources.cards.secureAgent.title')}
              </h3>
              <p className="mt-2 text-sm text-blue-200/80">
                {t('webApp.marketing.securityResources.cards.secureAgent.description')}
              </p>
            </Link>
            <Link
              to="/blog/topic/browser-automation-security"
              data-analytics-event="security_topic_click"
              data-analytics-label="security_resources_browser_terminal_card"
              className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
            >
              <h3 className="text-sm font-semibold text-cyan-200">
                {t('webApp.marketing.securityResources.cards.browserTerminal.title')}
              </h3>
              <p className="mt-2 text-sm text-blue-200/80">
                {t('webApp.marketing.securityResources.cards.browserTerminal.description')}
              </p>
            </Link>
            <Link
              to="/blog/topic/enterprise-agent-governance"
              data-analytics-event="security_topic_click"
              data-analytics-label="security_resources_governance_card"
              className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
            >
              <h3 className="text-sm font-semibold text-cyan-200">
                {t('webApp.marketing.securityResources.cards.enterpriseGovernance.title')}
              </h3>
              <p className="mt-2 text-sm text-blue-200/80">
                {t('webApp.marketing.securityResources.cards.enterpriseGovernance.description')}
              </p>
            </Link>
          </div>
        </section>
      </main>

      {isDemoModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-cyan-400/30 bg-slate-900/95 p-5 shadow-[0_0_40px_rgba(6,182,212,0.2)]">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                {demoModalMode === 'login' && (
                  <>
                    <h2 className="text-lg font-semibold text-white">Try a Demo</h2>
                    <p className="mt-1 text-sm text-slate-300">
                      Use your company email or account to try a demo.
                    </p>
                  </>
                )}
                {demoModalMode === 'ineligible' && (
                  <>
                    <h2 className="text-lg font-semibold text-white">
                      Sorry, your company is not eligible for a free demo.
                    </h2>
                    <p className="mt-1 text-sm text-slate-300">
                      You can still request a demo and we will follow up.
                    </p>
                  </>
                )}
                {demoModalMode === 'request' && (
                  <>
                    <h2 className="text-lg font-semibold text-white">Request a Demo</h2>
                    <p className="mt-1 text-sm text-slate-300">
                      Share your email and we will follow up to schedule a call.
                    </p>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={closeDemoModal}
                disabled={isDemoRequestSubmitting}
                className="rounded-md border border-slate-600/70 px-2 py-1 text-xs font-medium text-slate-300 transition-colors hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
              >
                Close
              </button>
            </div>

            {demoModalMode === 'login' && (
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={() => {
                    void startTryDemoSignIn('google');
                  }}
                  disabled={tryDemoAuthProvider !== null}
                  className="flex w-full items-center justify-center gap-3 rounded-xl border border-slate-600/40 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {tryDemoAuthProvider === 'google' ? (
                    <div className="h-5 w-5 animate-spin rounded-full border-2 border-slate-400 border-t-transparent" />
                  ) : (
                    <svg className="h-5 w-5" viewBox="0 0 24 24">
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
                  Continue with Google
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void startTryDemoSignIn('apple');
                  }}
                  disabled={tryDemoAuthProvider !== null}
                  className="flex w-full items-center justify-center gap-3 rounded-xl border border-slate-600/40 bg-black px-5 py-3 text-sm font-semibold text-white transition hover:bg-slate-900 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {tryDemoAuthProvider === 'apple' ? (
                    <div className="h-5 w-5 animate-spin rounded-full border-2 border-white border-t-transparent" />
                  ) : (
                    <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z" />
                    </svg>
                  )}
                  Continue with Apple
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void startTryDemoSignIn('x');
                  }}
                  disabled={tryDemoAuthProvider !== null}
                  className="flex w-full items-center justify-center gap-3 rounded-xl border border-zinc-700 bg-black px-5 py-3 text-sm font-semibold text-white transition hover:bg-zinc-900 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {tryDemoAuthProvider === 'x' ? (
                    <div className="h-5 w-5 animate-spin rounded-full border-2 border-white border-t-transparent" />
                  ) : (
                    <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="currentColor"
                        d="M18.244 2H21l-6.56 7.497L22.157 22h-6.042l-4.73-6.18L5.98 22H3.22l7.016-8.017L2 2h6.195l4.276 5.593L18.244 2zm-2.12 18h1.527L7.37 3.895H5.73L16.124 20z"
                      />
                    </svg>
                  )}
                  Continue with X
                </button>
                {tryDemoEligibilityState === 'checking' && (
                  <p className="text-sm text-cyan-200">Checking company eligibility...</p>
                )}
                {tryDemoAuthError && <p className="text-sm text-rose-300">{tryDemoAuthError}</p>}
              </div>
            )}

            {demoModalMode === 'ineligible' && (
              <div className="space-y-3">
                {tryDemoAuthError && <p className="text-sm text-rose-300">{tryDemoAuthError}</p>}
                <button
                  type="button"
                  onClick={openRequestDemoFlow}
                  className="inline-flex h-10 w-full items-center justify-center rounded-lg border border-cyan-300/60 bg-gradient-to-r from-blue-600 to-cyan-500 px-4 text-sm font-semibold text-white transition-opacity hover:opacity-95"
                >
                  Request a Demo
                </button>
              </div>
            )}

            {demoModalMode === 'request' && (
              <form onSubmit={handleDemoRequestSubmit} className="space-y-3">
                <label
                  htmlFor="demo-request-email"
                  className="block text-xs font-medium text-slate-300"
                >
                  Work email
                </label>
                <input
                  id="demo-request-email"
                  type="email"
                  autoComplete="email"
                  value={demoEmail}
                  onChange={event => setDemoEmail(event.target.value)}
                  disabled={isDemoRequestSubmitting}
                  className="w-full rounded-lg border border-slate-600/80 bg-slate-950/70 px-3 py-2 text-sm text-white outline-none transition-colors focus:border-cyan-400"
                  placeholder="allen@aglit.ai"
                  required
                />

                {demoRequestError && <p className="text-sm text-rose-300">{demoRequestError}</p>}
                {demoRequestSuccess && (
                  <p className="text-sm text-emerald-300">{demoRequestSuccess}</p>
                )}

                <button
                  type="submit"
                  disabled={isDemoRequestSubmitting}
                  className="inline-flex h-10 w-full items-center justify-center rounded-lg border border-cyan-300/60 bg-gradient-to-r from-blue-600 to-cyan-500 px-4 text-sm font-semibold text-white transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-70"
                >
                  {isDemoRequestSubmitting ? 'Submitting...' : 'Submit request'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      <Footer />
    </div>
  );
}

const computeIsAppHost = () => {
  if (typeof window === 'undefined') {
    return false;
  }

  const { hostname, port } = window.location;
  if (hostname === 'app.aglit.ai' || hostname.startsWith('app.')) {
    return true;
  }

  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    return port === '6173';
  }

  return false;
};

export function HomePage() {
  const [isAppHost, setIsAppHost] = useState<boolean>(() => computeIsAppHost());

  useEffect(() => {
    setIsAppHost(computeIsAppHost());
  }, []);

  return isAppHost ? (
    <Suspense fallback={<div className="min-h-screen app-background" aria-hidden="true" />}>
      <AppPortalHomePage />
    </Suspense>
  ) : (
    <MarketingHomePage />
  );
}
