import { StartupSplash } from '../../shared-ui/src/components/StartupSplash';
import { detectMobileEmbed } from '../../runtime-ui/src/utils/mobileEmbed';
import { NativeAppLinkHandoff } from '../../runtime-ui/src/components/NativeAppLinkHandoff';
import { nativeAppRouteLink } from '../../runtime-ui/src/utils/nativeAppLinks';
import { useState } from 'react';
import {getCustomerLocalSetupBridge} from '../../host-setup-shared/src/ui/customerSetupBridge';
import { type ComponentProps, Suspense, lazy, useEffect, useMemo, useRef } from 'react';
import { Route, BrowserRouter as Router, Routes, useLocation } from 'react-router-dom';
import { matchRemoteBrowserRoute, parseTeamInvitationUrl, REMOTE_ROUTE_PATTERNS } from '@aglit-ai/types';

import { CookieConsentBanner } from './components/CookieConsentBanner';
import { SeoHead } from './components/SeoHead';
import { APP_ORIGIN, HOME_ORIGIN, isLocalWebAppHost, isLocalWebDevHost } from './config';
import { BLOG_POSTS, BLOG_POSTS_BY_SLUG, BLOG_TOPICS_BY_SLUG } from './content/blogPosts';
import { buildHomeStructuredData, docsMarketing, downloadMarketing, homeMarketing, webMarketingHeadline } from './content/marketingSeo';
import { useTypedTranslation } from './i18n';
import { DownloadPage } from './pages/DownloadPage';
import { HomePage } from './pages/HomePage';
import AppWelcomePage from './pages/AppWelcomePage';
import {
  CONSENT_CHANGE_EVENT,
  CONSENT_STORAGE_KEY_NAME,
  getConsentStatus,
  initAnalytics,
  trackPageView,
} from './utils/analytics';
import { resolveAppHostUnknownRouteRecoveryPath } from './utils/appRouteRecovery';
import {
  buildAlternateLanguageLinks,
  buildOgAlternateLocales,
  resolveSeoLocale,
  withLanguageQueryParam,
} from './utils/seoLocalization';

const CustomerHostConsolePage=lazy(()=>import('./pages/CustomerHostConsolePage'));
// Only the desktop app's browser handoff needs this page; keep it and its
// Console imports out of the website's first load.
const DesktopWebPage = lazy(() =>
  import('../../runtime-ui/src/pages/DesktopWebPage').then(module => ({ default: module.DesktopWebPage }))
);
const TeamInvitationPage = lazy(() => import('../../runtime-ui/src/edition/InvitationRoute'));

const BlogIndexPage = lazy(() =>
  import('./pages/BlogIndexPage').then(module => ({ default: module.BlogIndexPage }))
);
const BlogPostPage = lazy(() =>
  import('./pages/BlogPostPage').then(module => ({ default: module.BlogPostPage }))
);
const BlogTopicPage = lazy(() =>
  import('./pages/BlogTopicPage').then(module => ({ default: module.BlogTopicPage }))
);
const AccessibilityStatementPage = lazy(() =>
  import('./pages/AccessibilityStatementPage').then(module => ({ default: module.AccessibilityStatementPage }))
);
const PrivacyPolicyPage = lazy(() =>
  import('./pages/PrivacyPolicyPage').then(module => ({ default: module.PrivacyPolicyPage }))
);
const MobileOpenPage = lazy(() =>
  import('./pages/MobileOpenPage').then(module => ({ default: module.MobileOpenPage }))
);
const TermsOfServicePage = lazy(() =>
  import('./pages/TermsOfServicePage').then(module => ({ default: module.TermsOfServicePage }))
);
const DocsPage = lazy(() => import('./pages/DocsPage'));
const SubscriptionCancelledPage = lazy(() => import('./pages/SubscriptionCancelledPage'));
const SubscriptionSuccessPage = lazy(() => import('./pages/SubscriptionSuccessPage'));

const HOME_DESCRIPTION = homeMarketing.description;
const HOME_CANONICAL_URL = `${HOME_ORIGIN}/`;
const HOME_OG_IMAGE = `${HOME_ORIGIN}/logo.png`;
const APP_CANONICAL_BASE_URL = APP_ORIGIN;
const BLOG_CANONICAL_BASE_URL = `${HOME_ORIGIN}/blog/`;
const INDEX_ROBOTS = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
const APP_NOINDEX_ROBOTS =
  'noindex, nofollow, noarchive, nosnippet, noimageindex, max-image-preview:none, max-snippet:0, max-video-preview:0';

const HOME_STRUCTURED_DATA = buildHomeStructuredData(HOME_ORIGIN);

const resolveAppCanonicalUrl = (pathname: string): string => {
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return `${APP_CANONICAL_BASE_URL}${normalizedPath}`;
};

const BLOG_INDEX_STRUCTURED_DATA = {
  '@context': 'https://schema.org',
  '@type': 'Blog',
  name: 'Aglit AI Blog',
  url: BLOG_CANONICAL_BASE_URL,
  description:
    'Practical guides on secure computer agents, automation guardrails, and operating SI systems safely.',
  blogPost: BLOG_POSTS.map(post => ({
    '@type': 'BlogPosting',
    headline: post.title,
    datePublished: post.publishedAt,
    dateModified: post.updatedAt,
    url: `${BLOG_CANONICAL_BASE_URL}${post.slug}/`,
  })),
};

const APP_ROUTE_FALLBACK = <StartupSplash />;
const LOCAL_REMOTE_ACCESS_PORT =
  typeof import.meta !== 'undefined' &&
  typeof import.meta.env?.VITE_SUBDOMAIN_PROXY_PORT === 'string' &&
  import.meta.env.VITE_SUBDOMAIN_PROXY_PORT.trim().length > 0
    ? import.meta.env.VITE_SUBDOMAIN_PROXY_PORT.trim()
    : '8788';

const resolveRemoteDocumentRedirectUrl = (to: string): string => {
  if (typeof window === 'undefined') {
    return to;
  }
  const nextUrl = new URL(to, window.location.origin);
  if (!isLocalWebDevHost(window.location.hostname)) {
    return nextUrl.toString();
  }
  if (
    matchRemoteBrowserRoute(nextUrl.pathname) ||
    nextUrl.pathname.startsWith('/remote-access/') ||
    nextUrl.pathname.startsWith('/agents/')
  ) {
    return new URL(
      `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`,
      `http://127.0.0.1:${LOCAL_REMOTE_ACCESS_PORT}`
    ).toString();
  }
  return nextUrl.toString();
};

function HardDocumentRedirect({ to }: { to: string }) {
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const nextUrl = resolveRemoteDocumentRedirectUrl(to);
    console.log('[web-app] Hard document redirect', {
      from: window.location.href,
      to: nextUrl,
    });
    if (window.location.href !== nextUrl) {
      window.location.replace(nextUrl);
      return;
    }
    // The website host served this Console route to the website SPA (hosted
    // Dev/Staging keep the Console on its own host). Reloading it here would
    // leave a blank page, so open the same route on the Console host.
    const consoleOrigin = new URL(APP_ORIGIN).origin;
    if (consoleOrigin !== window.location.origin && /^https:$/.test(new URL(consoleOrigin).protocol)) {
      const consoleUrl = new URL(window.location.pathname + window.location.search + window.location.hash, consoleOrigin);
      window.location.replace(consoleUrl.toString());
      return;
    }
    console.warn('[web-app] Remote route is already at target URL; leaving document stable.', {
      url: nextUrl,
    });
  }, [to]);

  return APP_ROUTE_FALLBACK;
}

type LocalizedSeoHeadProps = ComponentProps<typeof SeoHead> & { canonicalUrl: string };

function LocalizedSeoHead({ canonicalUrl, ...props }: LocalizedSeoHeadProps) {
  const { i18n } = useTypedTranslation();
  const seoLocale = useMemo(
    () => resolveSeoLocale(i18n.resolvedLanguage ?? i18n.language),
    [i18n.language, i18n.resolvedLanguage]
  );

  return (
    <SeoHead
      {...props}
      canonicalUrl={withLanguageQueryParam(canonicalUrl, seoLocale.languageCode)}
      alternateLinks={buildAlternateLanguageLinks(canonicalUrl)}
      locale={seoLocale.htmlLang}
      ogLocale={seoLocale.ogLocale}
      ogAlternateLocales={buildOgAlternateLocales(seoLocale.languageCode)}
    />
  );
}

const isAppHost = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const { hostname } = window.location;
  return isLocalWebAppHost(hostname);
};

function UnknownRouteRecovery() {
  if (typeof window !== 'undefined') {
    const recoveryPath = resolveAppHostUnknownRouteRecoveryPath(
      window.location.hostname,
      window.location.pathname || '/'
    );
    if (recoveryPath) {
      return (
        <HardDocumentRedirect
          to={`${recoveryPath}${window.location.search}${window.location.hash}`}
        />
      );
    }
  }

  return <HomePage />;
}

function AnalyticsListener() {
  const location = useLocation();

  const [consent, setConsent] = useState(getConsentStatus);
  const lastView = useRef<string | null>(null);

  useEffect(() => {
    const sync = () => setConsent(getConsentStatus());
    const onStorage = (event: StorageEvent) => {
      if (event.key === CONSENT_STORAGE_KEY_NAME || event.key === null) sync();
    };
    window.addEventListener(CONSENT_CHANGE_EVENT, sync);
    window.addEventListener('storage', onStorage);
    sync();
    return () => {
      window.removeEventListener(CONSENT_CHANGE_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    // A first grant can arrive after navigation. Count only the current view,
    // once even when React replays effects or consent changes again.
    if (!initAnalytics() || lastView.current === location.key) return;
    lastView.current = location.key;
    trackPageView(location.pathname);
  }, [consent, location]);

  return null;
}

function SeoListener() {
  const { t } = useTypedTranslation();
  const location = useLocation();
  const path = location.pathname || '/';

  if (isAppHost()) {
    return (
      <LocalizedSeoHead
        title={`Aglit AI App | ${webMarketingHeadline}`}
        description={HOME_DESCRIPTION}
        canonicalUrl={resolveAppCanonicalUrl(path)}
        robots={APP_NOINDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt={t('webApp.seo.app.ogImageAlt')}
      />
    );
  }

  if (path === '/privacy') {
    return (
      <LocalizedSeoHead
        title={t('webApp.seo.privacy.title')}
        description={t('webApp.seo.privacy.description')}
        canonicalUrl={`${HOME_ORIGIN}/privacy`}
        robots={INDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt={t('webApp.seo.privacy.ogImageAlt')}
      />
    );
  }

  if (path === '/terms') {
    return (
      <LocalizedSeoHead
        title={t('webApp.seo.terms.title')}
        description={t('webApp.seo.terms.description')}
        canonicalUrl={`${HOME_ORIGIN}/terms`}
        robots={INDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt={t('webApp.seo.terms.ogImageAlt')}
      />
    );
  }

  const guide = [docsMarketing, downloadMarketing].find(page => page.path === path || page.path === path + '/');
  if (guide) {
    return (
      <LocalizedSeoHead
        title={guide.title}
        description={guide.description}
        canonicalUrl={`${HOME_ORIGIN}${guide.path}`}
        robots={INDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt="Aglit AI logo"
      />
    );
  }

  if (path === '/blog' || path === '/blog/') {
    return (
      <LocalizedSeoHead
        title={t('webApp.seo.blog.title')}
        description={t('webApp.seo.blog.description')}
        canonicalUrl={BLOG_CANONICAL_BASE_URL}
        robots={INDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt={t('webApp.seo.blog.ogImageAlt')}
        structuredData={BLOG_INDEX_STRUCTURED_DATA}
      />
    );
  }

  if (path.startsWith('/blog/topic/')) {
    const encodedTopicSlug = path.replace('/blog/topic/', '').replace(/\/+$/, '');
    let topicSlug = encodedTopicSlug;
    try {
      topicSlug = decodeURIComponent(encodedTopicSlug);
    } catch {
      // Keep raw topic slug if decoding fails.
    }

    const topic = BLOG_TOPICS_BY_SLUG[topicSlug];
    if (!topic) {
      return (
        <LocalizedSeoHead
          title={t('webApp.seo.blog.topicNotFoundTitle')}
          description={t('webApp.seo.blog.topicNotFoundDescription')}
          canonicalUrl={BLOG_CANONICAL_BASE_URL}
          robots={APP_NOINDEX_ROBOTS}
          ogImage={HOME_OG_IMAGE}
        />
      );
    }

    const topicCanonicalUrl = `${BLOG_CANONICAL_BASE_URL}topic/${topic.slug}/`;
    const topicPosts = BLOG_POSTS.filter(post => post.topic === topic.slug);
    return (
      <LocalizedSeoHead
        title={`${topic.title} | Aglit AI Blog`}
        description={topic.description}
        canonicalUrl={topicCanonicalUrl}
        keywords={topic.keywords}
        robots={INDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt={topic.title}
        structuredData={{
          '@context': 'https://schema.org',
          '@graph': [
            {
              '@type': 'CollectionPage',
              name: topic.title,
              description: topic.description,
              url: topicCanonicalUrl,
              mainEntity: {
                '@type': 'ItemList',
                itemListElement: topicPosts.map((post, index) => ({
                  '@type': 'ListItem',
                  position: index + 1,
                  url: `${BLOG_CANONICAL_BASE_URL}${post.slug}/`,
                  name: post.title,
                })),
              },
            },
          ],
        }}
      />
    );
  }

  if (path.startsWith('/blog/')) {
    const encodedSlug = path.replace('/blog/', '').replace(/\/+$/, '');
    let slug = encodedSlug;
    try {
      slug = decodeURIComponent(encodedSlug);
    } catch {
      // Keep raw slug if decoding fails.
    }
    const post = BLOG_POSTS_BY_SLUG[slug];

    if (!post) {
      return (
        <LocalizedSeoHead
          title={t('webApp.seo.blog.articleNotFoundTitle')}
          description={t('webApp.seo.blog.articleNotFoundDescription')}
          canonicalUrl={BLOG_CANONICAL_BASE_URL}
          robots="noindex, nofollow"
          ogImage={HOME_OG_IMAGE}
        />
      );
    }

    const canonicalUrl = `${BLOG_CANONICAL_BASE_URL}${post.slug}/`;
    return (
      <LocalizedSeoHead
        title={`${post.title} | Aglit AI Blog`}
        description={post.description}
        canonicalUrl={canonicalUrl}
        keywords={post.targetKeywords.join(', ')}
        robots={INDEX_ROBOTS}
        ogType="article"
        ogImage={HOME_OG_IMAGE}
        ogImageAlt={post.title}
        structuredData={{
          '@context': 'https://schema.org',
          '@type': 'BlogPosting',
          headline: post.title,
          description: post.description,
          datePublished: post.publishedAt,
          dateModified: post.updatedAt,
          author: {
            '@type': 'Organization',
            name: 'Aglit AI',
          },
          publisher: {
            '@type': 'Organization',
            name: 'Aglit AI Inc.',
            logo: {
              '@type': 'ImageObject',
              url: HOME_OG_IMAGE,
            },
          },
          mainEntityOfPage: canonicalUrl,
          url: canonicalUrl,
        }}
      />
    );
  }

  if (path === '/subscription-success') {
    return (
      <LocalizedSeoHead
        title={t('webApp.seo.subscription.successTitle')}
        description={t('webApp.seo.subscription.successDescription')}
        canonicalUrl={`${HOME_ORIGIN}/subscription-success`}
        robots="noindex, nofollow"
        ogImage={HOME_OG_IMAGE}
      />
    );
  }

  if (path === '/subscription-cancelled') {
    return (
      <LocalizedSeoHead
        title={t('webApp.seo.subscription.cancelledTitle')}
        description={t('webApp.seo.subscription.cancelledDescription')}
        canonicalUrl={`${HOME_ORIGIN}/subscription-cancelled`}
        robots="noindex, nofollow"
        ogImage={HOME_OG_IMAGE}
      />
    );
  }

  if (path.startsWith('/oauth/callback') || path === '/auth/apple/callback') {
    return (
      <LocalizedSeoHead
        title={homeMarketing.title}
        description={HOME_DESCRIPTION}
        canonicalUrl={HOME_CANONICAL_URL}
        robots="noindex, nofollow"
        ogImage={HOME_OG_IMAGE}
      />
    );
  }

  return (
    <LocalizedSeoHead
      title={homeMarketing.title}
      description={HOME_DESCRIPTION}
      canonicalUrl={HOME_CANONICAL_URL}
      robots={INDEX_ROBOTS}
      ogImage={HOME_OG_IMAGE}
      ogImageAlt="Aglit AI logo"
      twitterCard="summary"
      structuredData={HOME_STRUCTURED_DATA}
    />
  );
}

// Main application component
// Serves both aglit.ai (landing) and console.aglit.ai (authenticated app)
// Domain separation is for OAuth cookie security only
function App() {
  const [continueInBrowser, setContinueInBrowser] = useState(false);
  const params = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
  const inviteTeamId = typeof window !== 'undefined' && window.location.pathname.startsWith('/invitations/')
    ? parseTeamInvitationUrl(window.location.href)
    : null;
  if (inviteTeamId) {
    return <Suspense fallback={APP_ROUTE_FALLBACK}><TeamInvitationPage teamId={inviteTeamId} /></Suspense>;
  }
  const iosBrowser = typeof navigator !== 'undefined' && (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  let handoff: { href: string; destination: URL } | null = null;
  if (iosBrowser && !detectMobileEmbed() && !continueInBrowser && params.get('login') === '1') {
    try {
      const destination = new URL(params.get('redirectTo') || '/', APP_ORIGIN);
      if ([new URL(APP_ORIGIN).origin, window.location.origin].includes(destination.origin) &&
          destination.searchParams.get('openInBrowser') !== '1') {
        const href = nativeAppRouteLink(destination.href);
        if (href) handoff = { href, destination };
      }
    } catch { /* Invalid return locations keep normal login validation. */ }
  }
  if (handoff) {
    const target = handoff;
    return <NativeAppLinkHandoff href={target.href} onContinueInBrowser={() => {
      target.destination.searchParams.set('openInBrowser', '1');
      const url = new URL(window.location.href);
      url.searchParams.set('redirectTo', target.destination.href);
      window.history.replaceState(window.history.state, '', url.href);
      setContinueInBrowser(true);
    }} />;
  }

  if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('desktopWeb') === '1') {
    return <Suspense fallback={APP_ROUTE_FALLBACK}><DesktopWebPage /></Suspense>;
  }
  if (typeof window !== 'undefined' && window.location.pathname === '/app-welcome') return <AppWelcomePage />;
  const nativeHost=typeof window!=='undefined'&&window.location.origin===APP_ORIGIN&&
    getCustomerLocalSetupBridge()&&!new URLSearchParams(window.location.search).has('cloud')&&
    new URLSearchParams(window.location.search).get('login')!=='1'&&
    !matchRemoteBrowserRoute(window.location.pathname)&&!window.location.pathname.startsWith('/remote-access/');
  if(nativeHost&&window.location.pathname!=='/setup/local-employee')return <HardDocumentRedirect to="/setup/local-employee"/>;
  if(typeof window!=='undefined'&&window.location.pathname==='/setup/local-employee')return nativeHost
    ? <Suspense fallback={APP_ROUTE_FALLBACK}><CustomerHostConsolePage/></Suspense>
    : <HardDocumentRedirect to="/"/>;
  return (
    <Router>
      <AnalyticsListener />
      <SeoListener />
      <div className="min-h-screen bg-[var(--aglit-color-canvas)] text-[var(--aglit-color-text)]">
        <Suspense fallback={APP_ROUTE_FALLBACK}>
          <Routes>
            {/* Landing page routes (aglit.ai) */}
            <Route path="/" element={<HomePage />} />
            <Route path="/download" element={<DownloadPage />} />
            <Route path="/security" element={<HomePage />} />
            <Route path="/blog" element={<BlogIndexPage />} />
            <Route path="/blog/topic/:topicSlug" element={<BlogTopicPage />} />
            <Route path="/blog/:slug" element={<BlogPostPage />} />
            <Route path="/oauth/callback/*" element={<HomePage />} />
            <Route path="/auth/apple/callback" element={<HomePage />} />
            <Route path="/mobile/open" element={<MobileOpenPage />} />
            <Route path="/subscription-success" element={<SubscriptionSuccessPage />} />
            <Route path="/subscription-cancelled" element={<SubscriptionCancelledPage />} />
            {/* /agents/* and /remote-access/* routes are proxied to worker in dev, served by worker in prod */}
            <Route
              path="/remote-access/*"
              element={
                <HardDocumentRedirect to={location.pathname + location.search + location.hash} />
              }
            />
            {Object.values(REMOTE_ROUTE_PATTERNS).map(path => (
              <Route key={path} path={path} element={
                <HardDocumentRedirect to={location.pathname + location.search + location.hash} />
              } />
            ))}
            <Route
              path="/agents/*"
              element={
                <HardDocumentRedirect to={location.pathname + location.search + location.hash} />
              }
            />
            <Route path="/privacy" element={<PrivacyPolicyPage />} />
            <Route path="/accessibility" element={<AccessibilityStatementPage />} />
            <Route path="/docs" element={<DocsPage />} />
            <Route path="/terms" element={<TermsOfServicePage />} />
            <Route path="*" element={<UnknownRouteRecovery />} />
          </Routes>
        </Suspense>
        <CookieConsentBanner />
      </div>
    </Router>
  );
}

export default App;
