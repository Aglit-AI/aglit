import { useEffect, useMemo } from 'react';
import { Route, BrowserRouter as Router, Routes, useLocation } from 'react-router-dom';

import { CookieConsentBanner } from './components/CookieConsentBanner';
import { SeoHead } from './components/SeoHead';
import { useTypedTranslation } from './i18n';
import { AgentPage } from './pages/AgentPage';
import { initAnalytics, trackPageView } from './utils/analytics';
import {
  buildAlternateLanguageLinks,
  buildOgAlternateLocales,
  resolveSeoLocale,
  withLanguageQueryParam,
} from './utils/seoLocalization';

const STORE_CANONICAL_URL = 'https://store.aglit.ai/';
const STORE_OG_IMAGE = 'https://aglit.ai/logo.png';

function StoreSeoListener() {
  const { t, i18n } = useTypedTranslation();
  const location = useLocation();
  const path = location.pathname || '/';
  const canonicalUrl = path === '/' ? STORE_CANONICAL_URL : `https://store.aglit.ai${path}`;
  const seoLocale = useMemo(
    () => resolveSeoLocale(i18n.resolvedLanguage ?? i18n.language),
    [i18n.language, i18n.resolvedLanguage]
  );
  const localizedCanonicalUrl = withLanguageQueryParam(canonicalUrl, seoLocale.languageCode);
  const alternateLinks = buildAlternateLanguageLinks(canonicalUrl);
  const ogAlternateLocales = buildOgAlternateLocales(seoLocale.languageCode);
  const storeTitle = t('webApp.store.seo.title');
  const storeDescription = t('webApp.store.seo.description');
  const storeKeywords = t('webApp.store.seo.keywords');
  const structuredData = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        name: t('webApp.store.seo.siteName'),
        url: STORE_CANONICAL_URL,
        description: storeDescription,
      },
      {
        '@type': 'CollectionPage',
        name: t('webApp.store.seo.siteName'),
        url: STORE_CANONICAL_URL,
        description: storeDescription,
        isPartOf: {
          '@type': 'WebSite',
          name: t('webApp.brandName'),
          url: 'https://aglit.ai',
        },
      },
    ],
  };

  if (path.startsWith('/agents/')) {
    return (
      <SeoHead
        title={t('webApp.store.seo.agentDetailsTitle')}
        description={t('webApp.store.seo.agentDetailsDescription')}
        canonicalUrl={localizedCanonicalUrl}
        alternateLinks={alternateLinks}
        locale={seoLocale.htmlLang}
        ogLocale={seoLocale.ogLocale}
        ogAlternateLocales={ogAlternateLocales}
        keywords={storeKeywords}
        robots="index, follow"
        ogImage={STORE_OG_IMAGE}
        ogImageAlt={t('webApp.store.seo.ogImageAlt')}
      />
    );
  }

  return (
    <SeoHead
      title={storeTitle}
      description={storeDescription}
      canonicalUrl={localizedCanonicalUrl}
      alternateLinks={alternateLinks}
      locale={seoLocale.htmlLang}
      ogLocale={seoLocale.ogLocale}
      ogAlternateLocales={ogAlternateLocales}
      keywords={storeKeywords}
      robots="index, follow, max-image-preview:large"
      ogImage={STORE_OG_IMAGE}
      ogImageAlt={t('webApp.store.seo.ogImageAlt')}
      structuredData={structuredData}
    />
  );
}

function StoreAnalyticsListener() {
  const location = useLocation();

  useEffect(() => {
    if (!initAnalytics()) {
      return;
    }
    trackPageView(`${location.pathname}${location.search}`);
  }, [location]);

  return null;
}

/**
 * Store App - Agent Store (store.aglit.ai)
 *
 * Minimal app for browsing and downloading published agents.
 * Uses simplified routes without user ID prefix.
 */
function StoreApp() {
  return (
    <Router>
      <StoreSeoListener />
      <StoreAnalyticsListener />
      <div className="h-screen flex flex-col app-background">
        <Routes>
          {/* Agent display page: /agents/:agentId */}
          <Route path="/agents/:agentId" element={<AgentPage />} />
          {/* Fallback to agent page for root with agentId */}
          <Route path="/:agentId" element={<AgentPage />} />
          {/* Home - could be a store listing page in the future */}
          <Route path="/" element={<StoreLandingPage />} />
        </Routes>
      </div>
      <CookieConsentBanner />
    </Router>
  );
}

/**
 * Simple landing page for the store
 */
function StoreLandingPage() {
  const { t } = useTypedTranslation();

  return (
    <div
      className="bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950 flex items-center justify-center px-4 flex-grow"
      data-analytics-section="store_landing"
    >
      <div className="text-center max-w-md">
        <div className="w-20 h-20 bg-gradient-to-br from-blue-500/20 to-cyan-500/20 rounded-2xl flex items-center justify-center mx-auto mb-6 border border-blue-400/20">
          <svg
            className="h-10 w-10 text-cyan-400"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.5}
              d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4"
            />
          </svg>
        </div>
        <h1 className="text-2xl font-bold text-white mb-3">{t('webApp.store.landing.title')}</h1>
        <p className="text-blue-200/70 text-sm mb-6">{t('webApp.store.landing.subtitle')}</p>
        <a
          href="https://aglit.ai"
          data-analytics-event="store_learn_more_click"
          data-analytics-label="store_landing_learn_more"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-500/10 border border-blue-400/20 text-blue-300 text-sm font-medium hover:bg-blue-500/20 hover:border-blue-400/40 transition-colors"
        >
          {t('webApp.store.landing.learnMore')}
        </a>
      </div>
    </div>
  );
}

export default StoreApp;
