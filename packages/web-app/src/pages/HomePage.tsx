import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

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

const AppPortalHomePage = lazy(() =>
  import('./AppPortalHomePage').then(module => ({ default: module.AppPortalHomePage }))
);

const USER_SESSION_SYNC_PATH = '/remote-access/user/api/session/sync';
const HERO_BENEFITS = [
  'Explicit approvals before sensitive actions.',
  'Scoped browser, app, and shell access.',
  'Your accounts and data stay under your control.',
];
const HERO_PROOF_POINTS = ['Free Trial', 'No credit card required', 'Local-first control'];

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

type ShowcaseImageSlide = {
  id: string;
  title: string;
  shortTitle: string;
  image: string;
  imageAlt: string;
  imageFit: 'cover' | 'contain';
  imagePosition: string;
};

type ShowcaseTextSlide = {
  id: string;
  title: string;
  shortTitle: string;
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
    shortTitle: 'Terminal',
    image: productTerminalUsageScreenshot,
    imageAlt: 'Aglit AI terminal usage',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'control-browser',
    title: 'Control your browser',
    shortTitle: 'Browser',
    image: productBrowserUsageScreenshot,
    imageAlt: 'Aglit AI browser usage',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'control-apps',
    title: 'Control your apps',
    shortTitle: 'Apps',
    image: productAppUsageScreenshot,
    imageAlt: 'Aglit AI app usage',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'secure-approvals',
    title: 'Secure Approvals for sensitive actions',
    shortTitle: 'Approvals',
    image: productSecurityScreenshot,
    imageAlt: 'Aglit AI approval workflow',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'voice-mode',
    title: 'Voice mode',
    shortTitle: 'Voice',
    image: productDashboardScreenshot,
    imageAlt: 'Aglit AI voice mode interface',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'scheduled-tasks-webhooks',
    title: 'Scheduled tasks and webhooks',
    shortTitle: 'Tasks',
    image: productWebhooksTasksScreenshot,
    imageAlt: 'Aglit AI scheduled tasks and webhooks',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'smart-wake-word-summon',
    title: 'Smart wake word summon',
    shortTitle: 'Wake Word',
    text: 'Just say "hey Lucas..."',
    kind: 'text',
  },
  {
    id: 'anywhere-access-phone',
    title: 'Anywhere access from your phone',
    shortTitle: 'Mobile',
    image: productMobileUsageScreenshot,
    imageAlt: 'Aglit AI mobile app interface',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'memory-learning-custom-agents',
    title: 'Memory, learning, and custom agent creation',
    shortTitle: 'Memory',
    image: productMemoryAgentCreationScreenshot,
    imageAlt: 'Aglit AI dashboard with custom agents',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
  {
    id: 'integrate-existing-tools-actions',
    title: 'Integrate with any of your existing tools and actions',
    shortTitle: 'Tools',
    image: productToolsScreenshot,
    imageAlt: 'Aglit browser extension setup',
    imageFit: 'contain',
    imagePosition: 'center center',
  },
];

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
                onClick={() => handleDownloadFor('win')}
                data-analytics-skip="true"
                className="hidden items-center gap-1.5 rounded-lg border border-slate-600/60 bg-slate-800/60 px-3.5 py-2 text-xs font-medium text-slate-300 transition-all hover:border-slate-400/60 hover:bg-slate-700/60 hover:text-white sm:inline-flex"
              >
                <Windows className="h-3.5 w-3.5" />
                Windows
              </button>
              <button
                type="button"
                onClick={() => handleDownloadFor('mac')}
                data-analytics-skip="true"
                className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/50 bg-gradient-to-r from-blue-600 to-cyan-500 px-3.5 py-2 text-xs font-semibold text-white shadow-[0_0_20px_rgba(6,182,212,0.25)] transition-all hover:shadow-[0_0_28px_rgba(6,182,212,0.45)]"
              >
                <Apple className="h-3.5 w-3.5" />
                Mac
              </button>
            </div>
          )}
        </div>
      </header>

      {/* ── Main ── */}
      <main className="relative z-10 flex flex-1 flex-col items-center px-4 pb-28 pt-28 sm:px-6 sm:pt-32">
        {/* ── Hero ── */}
        <section
          className="animate-fade-in-up w-full max-w-4xl text-center"
          data-analytics-section="hero"
        >
          {/* Headline */}
          <h1 className="mb-5 text-5xl font-black leading-none tracking-[-0.04em] text-white sm:text-6xl lg:text-[5.5rem]">
            Let your computer <br className="hidden sm:block" />
            <span className="bg-gradient-to-r from-cyan-200 via-sky-200 to-blue-100 bg-clip-text text-transparent drop-shadow-[0_0_40px_rgba(56,189,248,0.5)]">
              work for you.
            </span>
          </h1>

          {/* Tagline */}
          <p className="mx-auto mb-10 max-w-lg text-base leading-relaxed text-slate-400 sm:text-lg">
            With Lucas, your computer can do anything, anytime, anywhere.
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
                <button
                  type="button"
                  onClick={() => handleDownloadFor('mac')}
                  data-analytics-skip="true"
                  className="shine-button animate-glow-pulse inline-flex h-12 items-center gap-2 rounded-xl border border-cyan-200/80 bg-gradient-to-r from-blue-600 via-blue-500 to-cyan-400 px-7 text-sm font-semibold text-white shadow-[0_0_40px_rgba(6,182,212,0.4)] transition-all hover:-translate-y-0.5 hover:shadow-[0_0_60px_rgba(6,182,212,0.6)]"
                >
                  <Apple className="h-4 w-4" />
                  Download for Mac
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadFor('win')}
                  data-analytics-skip="true"
                  className="inline-flex h-12 items-center gap-2 rounded-xl border border-slate-600/70 bg-slate-800/60 px-7 text-sm font-semibold text-slate-200 backdrop-blur-sm transition-all hover:-translate-y-0.5 hover:border-slate-400/70 hover:bg-slate-700/70 hover:text-white"
                >
                  <Windows className="h-4 w-4" />
                  Download for Windows
                </button>
              </div>

              {/* Proof points */}
              <div className="flex flex-wrap items-center justify-center gap-2 text-xs font-medium text-slate-500">
                {HERO_PROOF_POINTS.map((point, index) => (
                  <span key={point} className="inline-flex items-center gap-2">
                    {index > 0 && <span className="text-slate-700">•</span>}
                    {point}
                  </span>
                ))}
              </div>

              {/* Legal */}
              <p className="text-xs text-slate-600">
                By downloading, you agree to our{' '}
                <Link
                  to="/terms"
                  data-analytics-event="terms_link_click"
                  data-analytics-label="hero_terms_link"
                  className="text-slate-500 underline transition-colors hover:text-slate-400"
                >
                  Terms of Service
                </Link>
                ,{' '}
                <Link
                  to="/privacy"
                  data-analytics-event="privacy_link_click"
                  data-analytics-label="hero_privacy_link"
                  className="text-slate-500 underline transition-colors hover:text-slate-400"
                >
                  Privacy Policy
                </Link>
                , and consent to analytics tracking.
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
                        {isActive ? slide.title : slide.shortTitle}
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
                    alt={activeSlide.imageAlt}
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
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-[radial-gradient(circle_at_30%_20%,rgba(56,189,248,0.15),transparent_50%),radial-gradient(circle_at_80%_80%,rgba(14,165,233,0.12),transparent_50%),linear-gradient(135deg,rgba(15,23,42,0.98),rgba(2,6,23,0.99))] p-8 text-center">
                    <p className="text-2xl font-bold text-cyan-100">{activeSlide.text}</p>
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
              Full control. Full trust.
            </h2>
            <p className="text-sm text-slate-500 sm:text-base">
              Lucas does the work — you stay in command.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            {HERO_BENEFITS.map((benefit, index) => (
              <div
                key={benefit}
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
                <p className="text-sm leading-relaxed text-slate-300">{benefit}</p>
              </div>
            ))}
          </div>
        </section>

        <section
          className="mt-16 w-full max-w-5xl rounded-2xl border border-blue-400/20 bg-slate-900/45 p-6 sm:p-8"
          data-analytics-section="security_resources"
        >
          <h2 className="text-2xl font-semibold text-white">Explore Security Resources</h2>
          <p className="mt-3 max-w-3xl text-blue-200/80">
            Follow structured topic clusters to evaluate secure computer agents, browser and
            terminal guardrails, and governance best practices.
          </p>
          <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Link
              to="/security"
              data-analytics-event="security_overview_click"
              data-analytics-label="security_resources_overview_card"
              className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
            >
              <h3 className="text-sm font-semibold text-cyan-200">Security Overview</h3>
              <p className="mt-2 text-sm text-blue-200/80">
                Approval-first controls and scoped permissions.
              </p>
            </Link>
            <Link
              to="/blog/topic/secure-computer-agent"
              data-analytics-event="security_topic_click"
              data-analytics-label="security_resources_secure_agent_card"
              className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
            >
              <h3 className="text-sm font-semibold text-cyan-200">Secure Computer Agent</h3>
              <p className="mt-2 text-sm text-blue-200/80">
                Foundation guides and evaluation checklists.
              </p>
            </Link>
            <Link
              to="/blog/topic/browser-automation-security"
              data-analytics-event="security_topic_click"
              data-analytics-label="security_resources_browser_terminal_card"
              className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
            >
              <h3 className="text-sm font-semibold text-cyan-200">Browser and Terminal Security</h3>
              <p className="mt-2 text-sm text-blue-200/80">
                Production guardrails for high-impact automation.
              </p>
            </Link>
            <Link
              to="/blog/topic/enterprise-agent-governance"
              data-analytics-event="security_topic_click"
              data-analytics-label="security_resources_governance_card"
              className="rounded-xl border border-blue-300/20 bg-slate-900/70 p-4 transition-colors hover:border-cyan-300/40 hover:bg-slate-800/70"
            >
              <h3 className="text-sm font-semibold text-cyan-200">Enterprise Governance</h3>
              <p className="mt-2 text-sm text-blue-200/80">
                Ownership, policy tiers, and auditable change controls.
              </p>
            </Link>
          </div>
        </section>
      </main>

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
