import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import productAppUsageScreenshot from '../assets/product-app-usage.png';
import productBrowserUsageScreenshot from '../assets/product-browser-usage.png';
import productDashboardScreenshot from '../assets/product-dashboard.png';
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
  ensureHostSessionCookies,
  getAppleOAuthRedirectUri,
  getOAuthRedirectUri,
  useAuth,
} from '../hooks/useAuth';
import { useStartupSplash } from '../hooks/useStartupSplash';
import { useTypedTranslation } from '../i18n';
import { buildTrackedExternalUrl, trackEvent, trackLinkClick } from '../utils/analytics';
import {
  type DesktopPlatform,
  findReleaseAsset,
  getDesktopReleaseTargetFor,
} from '../utils/desktopRelease';
import { AppPortalHomePage } from './AppPortalHomePage';

const USER_SESSION_SYNC_PATH = '/remote-access/user/api/session/sync';
const HERO_BENEFITS = [
  'Explicit approvals before sensitive actions.',
  'Scoped browser, app, and shell access.',
  'Your accounts and data stay under your control.',
];
const HERO_PROOF_POINTS = ['Free Trial', 'No credit card required', 'Local-first control'];

type ShowcaseImageSlide = {
  id: string;
  title: string;
  image: string;
  imageAlt: string;
  imageFit: 'cover' | 'contain';
  imagePosition: string;
};

type ShowcaseTextSlide = {
  id: string;
  title: string;
  text: string;
  kind: 'text';
};

type ShowcaseSlide = ShowcaseImageSlide | ShowcaseTextSlide;

const isImageSlide = (slide: ShowcaseSlide): slide is ShowcaseImageSlide => {
  return !('kind' in slide);
};

const SHOWCASE_SLIDES: ShowcaseSlide[] = [
  {
    id: 'control-terminal',
    title: 'Implement features and control your terminal',
    image: productTerminalUsageScreenshot,
    imageAlt: 'Aglit AI terminal usage',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'control-browser',
    title: 'Control your browser',
    image: productBrowserUsageScreenshot,
    imageAlt: 'Aglit AI browser usage',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'control-apps',
    title: 'Control your apps',
    image: productAppUsageScreenshot,
    imageAlt: 'Aglit AI app usage',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'secure-approvals',
    title: 'Secure Approvals for sensitive actions',
    image: productSecurityScreenshot,
    imageAlt: 'Aglit AI approval workflow',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'voice-mode',
    title: 'Voice mode',
    image: productDashboardScreenshot,
    imageAlt: 'Aglit AI voice mode interface',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'scheduled-tasks-webhooks',
    title: 'Scheduled tasks and webhooks',
    image: productWebhooksTasksScreenshot,
    imageAlt: 'Aglit AI scheduled tasks and webhooks',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'smart-wake-word-summon',
    title: 'Smart wake word summon',
    text: 'Just say "hey Lucas..."',
    kind: 'text',
  },
  {
    id: 'anywhere-access-phone',
    title: 'Anywhere access from your phone',
    image: productMobileUsageScreenshot,
    imageAlt: 'Aglit AI mobile app interface',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'memory-learning-custom-agents',
    title: 'Memory, learning, and custom agent creation',
    image: productMemoryAgentCreationScreenshot,
    imageAlt: 'Aglit AI dashboard with custom agents',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'integrate-existing-tools-actions',
    title: 'Integrate with any of your existing tools and actions',
    image: productToolsScreenshot,
    imageAlt: 'Aglit browser extension setup',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
];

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

function MarketingHomePage() {
  const { t } = useTypedTranslation();
  const { user, isLoading: authLoading, signIn, checkAuth } = useAuth();
  useStartupSplash(!authLoading);
  const navigate = useNavigate();
  const [isMobileApp, setIsMobileApp] = useState(false);
  const [activeSlideIndex, setActiveSlideIndex] = useState(0);
  const [isShowcasePaused, setIsShowcasePaused] = useState(false);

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
    if (authLoading || !user) {
      return;
    }
    if (typeof window === 'undefined') {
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
  }, [authLoading, user]);

  // Handle OAuth callback (Google and Apple)
  useEffect(() => {
    const handleOAuthCallback = async () => {
      const params = new URLSearchParams(window.location.search);

      // Check for Apple OAuth callback (Apple uses form_post, so tokens come via query params from our server redirect)
      const appleIdToken = params.get('apple_id_token');
      const appleCode = params.get('apple_code');
      const appleFirstName = params.get('apple_first_name');
      const appleLastName = params.get('apple_last_name');
      const appleError = params.get('apple_error');

      // Check for Google OAuth callback
      const code = params.get('code');
      const state = params.get('state');
      const googleError = params.get('error');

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
      if (googleError && typeof state === 'string' && state.includes('::native::')) {
        const deepLinkParams = new URLSearchParams({
          error: googleError,
          state,
        });
        window.location.replace(`aglit-ai://oauth/google/callback?${deepLinkParams.toString()}`);
        return;
      }

      if (code && state) {
        try {
          // Verify state
          const isNativeFlow = typeof state === 'string' && state.includes('::native::');
          const savedState = consumeOAuthState();
          if (!isNativeFlow && savedState && savedState !== state) {
            console.error('Invalid OAuth state');
            return;
          }

          if (isNativeFlow) {
            const deepLinkParams = new URLSearchParams({
              code,
              state,
            });
            window.location.replace(
              `aglit-ai://oauth/google/callback?${deepLinkParams.toString()}`
            );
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

  const activeSlide = SHOWCASE_SLIDES[activeSlideIndex];

  return (
    <div className="home-page safe-area-container relative flex min-h-screen flex-col overflow-x-hidden bg-slate-950 text-slate-100">
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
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

      <main
        id="home"
        className="relative z-10 flex flex-1 items-start justify-center px-4 pb-24 pt-4 sm:px-6 sm:pb-24 sm:pt-6"
      >
        <div className="w-full max-w-6xl space-y-5 sm:space-y-6">
          <section className="animate-fade-in-up relative overflow-hidden py-2 sm:py-4">
            <div className="grid items-start gap-8 lg:grid-cols-[1.02fr_0.98fr] lg:gap-10">
              <div className="space-y-5 sm:space-y-6">
                <div className="flex items-center">
                  <LogoBadge className="origin-left scale-90" />
                </div>
                <div className="space-y-3.5">
                  <h1 className="max-w-xl text-4xl font-bold leading-[0.98] tracking-[-0.03em] text-white sm:text-6xl lg:text-[4rem]">
                    Let your computer{' '}
                    <span className="bg-gradient-to-r from-cyan-200 via-sky-200 to-blue-100 bg-clip-text text-transparent drop-shadow-[0_0_32px_rgba(56,189,248,0.55)]">
                      work for you.
                    </span>
                  </h1>
                  <p className="max-w-xl text-base leading-relaxed text-slate-200/95 sm:text-lg">
                    With Lucas, you can do anything on your computer while staying in control.
                  </p>
                </div>

                <ul className="grid gap-2">
                  {HERO_BENEFITS.map(benefit => (
                    <li
                      key={benefit}
                      className="flex items-start gap-3 rounded-lg border border-slate-800/70 bg-slate-950/45 px-3 py-2 text-sm text-slate-200 sm:text-[0.95rem]"
                    >
                      <span className="mt-1.5 inline-flex h-2 w-2 shrink-0 rounded-full bg-cyan-300/90 shadow-[0_0_14px_rgba(125,211,252,0.8)]" />
                      <span>{benefit}</span>
                    </li>
                  ))}
                </ul>

                {isMobileApp ? (
                  <button
                    type="button"
                    onClick={startOAuthFlow}
                    className="inline-flex w-full max-w-[280px] items-center justify-center gap-2 rounded-lg border border-cyan-300/35 bg-cyan-500/15 px-4 py-2.5 text-sm font-semibold text-cyan-100 transition-colors duration-200 hover:border-cyan-200/60 hover:bg-cyan-500/25 hover:text-white"
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>{t('webApp.loginToContinue')}</span>
                  </button>
                ) : (
                  <div className="space-y-3">
                    <div className="inline-flex flex-wrap items-center gap-2 rounded-2xl border border-cyan-300/35 bg-slate-950/60 p-2 shadow-[0_20px_46px_-32px_rgba(6,182,212,0.75)] backdrop-blur-sm">
                      <button
                        type="button"
                        onClick={() => handleDownloadFor('mac')}
                        className="shine-button animate-glow-pulse inline-flex h-12 items-center gap-2 rounded-xl border border-cyan-200/80 bg-gradient-to-r from-blue-600 via-blue-500 to-cyan-400 px-5 text-sm font-semibold text-white shadow-[0_20px_38px_-24px_rgba(56,189,248,0.9)] transition-all duration-200 hover:-translate-y-0.5 hover:border-cyan-100"
                      >
                        <Apple className="h-4 w-4" />
                        <span>Download macOS</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadFor('win')}
                        className="shine-button inline-flex h-12 items-center gap-2 rounded-xl border border-slate-400/75 bg-gradient-to-r from-slate-900/90 to-slate-800/85 px-5 text-sm font-semibold text-slate-100 shadow-[0_16px_30px_-24px_rgba(71,85,105,0.9)] transition-all duration-200 hover:-translate-y-0.5 hover:border-slate-200/70 hover:from-slate-800/90 hover:to-slate-700/85"
                      >
                        <Windows className="h-4 w-4" />
                        <span>Download Windows</span>
                      </button>
                    </div>
                    <p className="text-xs font-semibold text-cyan-100/95">
                      Free Trial. Full desktop control with explicit approvals.
                    </p>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 text-[0.74rem] font-medium text-slate-300/90 sm:text-[0.78rem]">
                  {HERO_PROOF_POINTS.map((point, index) => (
                    <span key={point} className="inline-flex items-center gap-2">
                      {index > 0 ? (
                        <span className="text-slate-500/80" aria-hidden>
                          •
                        </span>
                      ) : null}
                      <span>{point}</span>
                    </span>
                  ))}
                </div>

                {!isMobileApp && (
                  <p className="text-xs text-slate-400 sm:text-sm">
                    By downloading, you agree to our{' '}
                    <a
                      href="https://aglit.ai/terms"
                      className="text-sky-300 underline transition-colors duration-200 hover:text-sky-200"
                    >
                      Terms of Service
                    </a>
                    ,{' '}
                    <a
                      href="https://aglit.ai/privacy"
                      className="text-sky-300 underline transition-colors duration-200 hover:text-sky-200"
                    >
                      Privacy Policy
                    </a>
                    , and consent to analytics tracking.
                  </p>
                )}
              </div>

              <div
                className="relative mx-auto w-full max-w-[620px]"
                onMouseEnter={() => setIsShowcasePaused(true)}
                onMouseLeave={() => setIsShowcasePaused(false)}
              >
                <article className="p-1 sm:p-2">
                  <div className="relative overflow-hidden rounded-2xl border border-cyan-300/32 bg-slate-950/46 shadow-[0_32px_70px_-40px_rgba(6,182,212,0.55)]">
                    <div className="relative aspect-[16/10]">
                      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-16 bg-gradient-to-b from-slate-950/45 to-transparent" />
                      <span className="absolute left-3 top-3 z-20 rounded-full border border-cyan-300/40 bg-slate-950/78 px-2 py-0.5 text-[0.62rem] font-semibold uppercase tracking-[0.1em] text-cyan-100">
                        Live Product
                      </span>
                      {isImageSlide(activeSlide) ? (
                        <img
                          key={activeSlide.id}
                          src={activeSlide.image}
                          alt={activeSlide.imageAlt}
                          className="h-full w-full transition-all duration-500"
                          style={{
                            objectFit: activeSlide.imageFit,
                            objectPosition: activeSlide.imagePosition,
                          }}
                          loading="eager"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center bg-[radial-gradient(circle_at_30%_20%,rgba(56,189,248,0.2),transparent_45%),radial-gradient(circle_at_80%_80%,rgba(14,165,233,0.2),transparent_45%),linear-gradient(135deg,rgba(15,23,42,0.96),rgba(2,6,23,0.98))] p-8 text-center">
                          <p className="text-lg font-semibold leading-relaxed text-cyan-100 sm:text-2xl">
                            {activeSlide.text}
                          </p>
                        </div>
                      )}
                      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-slate-950/35 via-transparent to-transparent" />
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-white">{activeSlide.title}</p>
                      <p className="text-xs text-slate-400">
                        {activeSlideIndex + 1} of {SHOWCASE_SLIDES.length}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {SHOWCASE_SLIDES.map((slide, index) => {
                        const isActive = index === activeSlideIndex;
                        return (
                          <button
                            key={slide.id}
                            type="button"
                            onClick={() => setActiveSlideIndex(index)}
                            className={`h-2.5 rounded-full transition-all duration-200 ${
                              isActive ? 'w-6 bg-cyan-300' : 'w-2.5 bg-slate-600 hover:bg-slate-400'
                            }`}
                            aria-label={`Show ${slide.title}`}
                          />
                        );
                      })}
                    </div>
                  </div>

                  <div className="mt-3 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
                    {SHOWCASE_SLIDES.map((slide, index) => {
                      const isActive = index === activeSlideIndex;
                      return (
                        <button
                          key={`preview-${slide.id}`}
                          type="button"
                          onClick={() => setActiveSlideIndex(index)}
                          className={`relative w-24 shrink-0 overflow-hidden rounded-lg transition-all duration-200 sm:w-[6.6rem] ${
                            isActive
                              ? 'scale-[1.02] ring-1 ring-cyan-300/55 opacity-100'
                              : 'opacity-70 hover:scale-[1.01] hover:opacity-100'
                          }`}
                          aria-label={`Preview ${slide.title}`}
                        >
                          <div className="aspect-[16/10] bg-slate-900/35">
                            {isImageSlide(slide) ? (
                              <img
                                src={slide.image}
                                alt={slide.imageAlt}
                                className="h-full w-full"
                                style={{
                                  objectFit: slide.imageFit,
                                  objectPosition: slide.imagePosition,
                                }}
                                loading="lazy"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center bg-[linear-gradient(135deg,rgba(30,41,59,0.95),rgba(2,6,23,0.98))] px-2 text-center">
                                <span className="text-[0.62rem] font-semibold leading-tight text-cyan-100">
                                  {slide.text}
                                </span>
                              </div>
                            )}
                          </div>
                          <span className="pointer-events-none absolute inset-x-1 bottom-1 truncate rounded bg-slate-950/62 px-1 py-0.5 text-[0.55rem] font-medium text-slate-200">
                            {slide.title}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </article>
              </div>
            </div>
          </section>
        </div>
      </main>

      <Footer fixed />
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

  return isAppHost ? <AppPortalHomePage /> : <MarketingHomePage />;
}
