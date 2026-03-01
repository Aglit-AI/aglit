import { useEffect } from 'react';
import { Route, BrowserRouter as Router, Routes, useLocation } from 'react-router-dom';

import { CookieConsentBanner } from './components/CookieConsentBanner';
import { SeoHead } from './components/SeoHead';
import { AgentPage } from './pages/AgentPage';
import { initAnalytics, trackPageView } from './utils/analytics';

const STORE_TITLE = 'Aglit AI Agent Store | Download Secure AI Agents';
const STORE_DESCRIPTION =
  'Browse and download secure AI agents from the Aglit AI Agent Store for productivity, operations, and developer workflows.';
const STORE_KEYWORDS =
  'AI agent store, secure AI agents, download AI agents, automation agents, computer agent marketplace';
const STORE_CANONICAL_URL = 'https://store.aglit.ai/';
const STORE_OG_IMAGE = 'https://aglit.ai/logo.png';

const STORE_STRUCTURED_DATA = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'WebSite',
      name: 'Aglit AI Agent Store',
      url: STORE_CANONICAL_URL,
      description: STORE_DESCRIPTION,
    },
    {
      '@type': 'CollectionPage',
      name: 'Aglit AI Agent Store',
      url: STORE_CANONICAL_URL,
      description: STORE_DESCRIPTION,
      isPartOf: {
        '@type': 'WebSite',
        name: 'Aglit AI',
        url: 'https://aglit.ai',
      },
    },
  ],
};

function StoreSeoListener() {
  const location = useLocation();
  const path = location.pathname || '/';
  const canonicalUrl = path === '/' ? STORE_CANONICAL_URL : `https://store.aglit.ai${path}`;

  if (path.startsWith('/agents/')) {
    return (
      <SeoHead
        title="Agent Details | Aglit AI Agent Store"
        description="Review agent capabilities, security notes, and install instructions from the Aglit AI Agent Store."
        canonicalUrl={canonicalUrl}
        keywords={STORE_KEYWORDS}
        robots="index, follow"
        ogImage={STORE_OG_IMAGE}
        ogImageAlt="Aglit AI Agent Store"
      />
    );
  }

  return (
    <SeoHead
      title={STORE_TITLE}
      description={STORE_DESCRIPTION}
      canonicalUrl={STORE_CANONICAL_URL}
      keywords={STORE_KEYWORDS}
      robots="index, follow, max-image-preview:large"
      ogImage={STORE_OG_IMAGE}
      ogImageAlt="Aglit AI Agent Store"
      structuredData={STORE_STRUCTURED_DATA}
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
        <h1 className="text-2xl font-bold text-white mb-3">Aglit AI Agent Store</h1>
        <p className="text-blue-200/70 text-sm mb-6">
          Browse and download AI agents to automate your workflows.
        </p>
        <a
          href="https://aglit.ai"
          data-analytics-event="store_learn_more_click"
          data-analytics-label="store_landing_learn_more"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-500/10 border border-blue-400/20 text-blue-300 text-sm font-medium hover:bg-blue-500/20 hover:border-blue-400/40 transition-colors"
        >
          Learn more about Aglit AI
        </a>
      </div>
    </div>
  );
}

export default StoreApp;
