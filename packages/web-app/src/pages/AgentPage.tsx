import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';

import {
  AgentPreviewTabs,
  PLATFORM_NAMES,
  sanitizeDisplayText,
  type DailyEvaluationAggregate,
  type ScenarioManifest,
} from '@aglit-ai/shared-ui';
import type { PublishableAgentInfo } from '@aglit-ai/types';

import { Footer } from '../components/Footer';
import { LogoBadge } from '../components/LogoBadge';
import { SeoHead } from '../components/SeoHead';
import { ArrowLeft, Bot } from '../components/icons';
import { STORE_BASE_URL } from '../config';
import { useStartupSplash } from '../hooks/useStartupSplash';
import { useTypedTranslation } from '../i18n';
import {
  buildAlternateLanguageLinks,
  buildOgAlternateLocales,
  resolveSeoLocale,
  withLanguageQueryParam,
} from '../utils/seoLocalization';

// App URI scheme - defaults to aglit-ai, use aglit-ai-dev for local dev testing
const APP_SCHEME = import.meta.env.VITE_APP_SCHEME || 'aglit-ai';
const STORE_CANONICAL_URL = 'https://store.aglit.ai/';
const STORE_OG_IMAGE = 'https://aglit.ai/logo.png';

const getAgentCanonicalUrl = (agentId?: string): string => {
  if (!agentId) {
    return STORE_CANONICAL_URL;
  }
  return `https://store.aglit.ai/agents/${encodeURIComponent(agentId)}`;
};

interface AgentPageState {
  loading: boolean;
  error: string | null;
  agent: PublishableAgentInfo | null;
  evaluations: DailyEvaluationAggregate[];
  scenarios: ScenarioManifest[];
}

const asArray = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

/**
 * Public page for displaying published agent information.
 * URL pattern: /agents/:agentId (store.aglit.ai)
 */
export function AgentPage() {
  const { t, i18n } = useTypedTranslation();
  const { agentId } = useParams<{ agentId: string }>();
  const seoLocale = useMemo(
    () => resolveSeoLocale(i18n.resolvedLanguage ?? i18n.language),
    [i18n.language, i18n.resolvedLanguage]
  );

  // Hide startup splash immediately - this page doesn't need auth
  useStartupSplash(true);

  const [state, setState] = useState<AgentPageState>({
    loading: true,
    error: null,
    agent: null,
    evaluations: [],
    scenarios: [],
  });

  useEffect(() => {
    if (!agentId) {
      setState({
        loading: false,
        error: t('webApp.agentPage.errors.invalidUrl'),
        agent: null,
        evaluations: [],
        scenarios: [],
      });
      return;
    }

    const fetchAgentInfo = async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000); // 10s timeout

      try {
        // Fetch from store API - uses /agents/:agentId/info endpoint
        const response = await fetch(`${STORE_BASE_URL}/agents/${agentId}/info`, {
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

        if (!response.ok) {
          if (response.status === 404) {
            setState({
              loading: false,
              error: t('webApp.agentPage.errors.notFound'),
              agent: null,
              evaluations: [],
              scenarios: [],
            });
            return;
          }
          throw new Error(`Failed to fetch agent info: ${response.statusText}`);
        }

        const agentInfo: PublishableAgentInfo = await response.json();

        // Fetch scenarios + evaluations in parallel
        const [scenariosRes, evalsRes] = await Promise.allSettled([
          fetch(`${STORE_BASE_URL}/agents/${agentId}/scenarios`),
          fetch(`${STORE_BASE_URL}/agents/${agentId}/evaluations/daily`),
        ]);

        let scenarios: ScenarioManifest[] = [];
        if (scenariosRes.status === 'fulfilled' && scenariosRes.value.ok) {
          scenarios = asArray<ScenarioManifest>(await scenariosRes.value.json());
        }

        let evaluations: DailyEvaluationAggregate[] = [];
        if (evalsRes.status === 'fulfilled' && evalsRes.value.ok) {
          evaluations = asArray<DailyEvaluationAggregate>(await evalsRes.value.json());
        }

        setState({
          loading: false,
          error: null,
          agent: agentInfo,
          evaluations,
          scenarios,
        });
      } catch (err) {
        clearTimeout(timeoutId);
        const isTimeout = err instanceof Error && err.name === 'AbortError';
        setState({
          loading: false,
          error: isTimeout
            ? t('webApp.agentPage.errors.timeout')
            : err instanceof Error
              ? err.message
              : t('webApp.agentPage.errors.loadFailed'),
          agent: null,
          evaluations: [],
          scenarios: [],
        });
      }
    };

    fetchAgentInfo();
  }, [agentId, t]);

  const getLocalizedSeoProps = (canonicalUrl: string) => ({
    canonicalUrl: withLanguageQueryParam(canonicalUrl, seoLocale.languageCode),
    alternateLinks: buildAlternateLanguageLinks(canonicalUrl),
    locale: seoLocale.htmlLang,
    ogLocale: seoLocale.ogLocale,
    ogAlternateLocales: buildOgAlternateLocales(seoLocale.languageCode),
  });

  if (state.loading) {
    return (
      <>
        <SeoHead
          title={t('webApp.agentPage.seo.loadingTitle')}
          description={t('webApp.agentPage.seo.loadingDescription')}
          {...getLocalizedSeoProps(getAgentCanonicalUrl(agentId))}
          robots="index, follow"
          ogImage={STORE_OG_IMAGE}
          ogImageAlt={t('webApp.agentPage.seo.ogImageAlt')}
        />
        <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950 flex items-center justify-center">
          <div className="text-center">
            <div className="animate-spin h-8 w-8 border-2 border-cyan-400 border-t-transparent rounded-full mx-auto mb-4" />
            <p className="text-blue-200/70 text-sm">{t('webApp.agentPage.loading')}</p>
          </div>
        </div>
      </>
    );
  }

  if (state.error || !state.agent) {
    return (
      <>
        <SeoHead
          title={t('webApp.agentPage.seo.notFoundTitle')}
          description={t('webApp.agentPage.seo.notFoundDescription')}
          {...getLocalizedSeoProps(STORE_CANONICAL_URL)}
          robots="noindex, nofollow"
          ogImage={STORE_OG_IMAGE}
          ogImageAlt={t('webApp.agentPage.seo.ogImageAlt')}
        />
        <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950 flex items-center justify-center px-4">
          <div className="text-center max-w-md">
            <div className="w-16 h-16 bg-blue-500/10 rounded-full flex items-center justify-center mx-auto mb-4">
              <Bot className="h-8 w-8 text-blue-400" />
            </div>
            <h1 className="text-xl font-bold text-white mb-2">
              {t('webApp.agentPage.notFoundTitle')}
            </h1>
            <p className="text-blue-200/70 text-sm mb-6">{state.error}</p>
            <a
              href="/"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-500/10 border border-blue-400/20 text-blue-300 text-sm font-medium hover:bg-blue-500/20 hover:border-blue-400/40 transition-colors"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>{t('webApp.agentPage.goHome')}</span>
            </a>
          </div>
        </div>
      </>
    );
  }

  const { agent } = state;

  // Get platform info
  const platformInfo = agent.platform ? PLATFORM_NAMES[agent.platform] : null;

  // Sanitize user-controlled content for XSS prevention
  // Note: React auto-escapes text in JSX, but we sanitize for defense-in-depth
  const safeName = sanitizeDisplayText(agent.name, 256);
  const safeShortDescription = sanitizeDisplayText(agent.shortDescription, 500);
  const safeCategories = agent.categories?.map(c => sanitizeDisplayText(c, 64)) ?? [];
  const agentCanonicalUrl = getAgentCanonicalUrl(agentId);
  const agentDescription =
    safeShortDescription || t('webApp.agentPage.defaultDescription', { name: safeName });
  const agentKeywords = ['secure AI agent', 'computer agent', 'agent store', ...safeCategories]
    .filter(Boolean)
    .join(', ');

  const isRootAgent = agentId === 'root-agent';
  const agentStructuredData = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: safeName,
    description: agentDescription,
    url: agentCanonicalUrl,
    applicationCategory: safeCategories[0] || 'BusinessApplication',
    operatingSystem: platformInfo?.name || 'macOS, Windows, Linux',
    publisher: {
      '@type': 'Organization',
      name: 'Aglit AI Inc.',
      url: 'https://aglit.ai',
    },
    isPartOf: {
      '@type': 'WebSite',
      name: 'Aglit AI Agent Store',
      url: STORE_CANONICAL_URL,
    },
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'USD',
    },
  };

  return (
    <>
      <SeoHead
        title={t('webApp.agentPage.seo.agentTitle', { name: safeName })}
        description={agentDescription}
        {...getLocalizedSeoProps(agentCanonicalUrl)}
        keywords={agentKeywords}
        robots="index, follow"
        ogImage={STORE_OG_IMAGE}
        ogImageAlt={t('webApp.agentPage.seo.agentOgAlt', { name: safeName })}
        structuredData={agentStructuredData}
      />
      <div className="h-screen flex flex-col bg-gradient-to-br from-slate-950 via-slate-900 to-neutral-950">
        {/* Background effects */}
        <div className="fixed inset-0 overflow-hidden pointer-events-none">
          <div className="absolute top-0 left-1/4 h-[600px] w-[600px] rounded-full bg-blue-500/15 blur-[150px]" />
          <div className="absolute bottom-0 right-1/4 h-[500px] w-[500px] rounded-full bg-slate-700/15 blur-[150px]" />
        </div>

        {/* Fixed Header */}
        <header className="flex-shrink-0 z-20 border-b border-blue-400/10 bg-slate-950/80 backdrop-blur-md">
          <div className="mx-auto max-w-4xl px-4 py-4 flex items-center justify-between">
            <a
              href="/"
              className="flex items-center gap-3 text-blue-200/80 hover:text-cyan-300 transition-colors"
            >
              <LogoBadge variant="default" />
            </a>
            {/* Download Agent Button */}
            {!isRootAgent && (
              <a
                href={`${APP_SCHEME}://agents/${agentId}`}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-gradient-to-r from-cyan-500 to-blue-500 text-white text-sm font-medium hover:from-cyan-400 hover:to-blue-400 transition-all shadow-lg shadow-cyan-500/25"
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
                  />
                </svg>
                <span>{t('webApp.agentPage.downloadAgent')}</span>
              </a>
            )}
          </div>
        </header>

        {/* Fixed Security Warning */}
        <div className="flex-shrink-0 z-30 border-t border-yellow-500/30 bg-yellow-900 p-3 sm:p-4">
          <div className="mx-auto max-w-4xl flex items-center gap-3">
            <svg
              className="h-5 w-5 text-yellow-400 flex-shrink-0"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
              />
            </svg>
            <p className="text-xs sm:text-sm text-yellow-200/90">
              <span className="font-medium text-yellow-300">
                {t('webApp.agentPage.securityNoticeLabel')}
              </span>{' '}
              {t('webApp.agentPage.securityNoticeBody')}
            </p>
          </div>
        </div>

        {/* Main Scrollable Content Area */}
        <div className="flex-grow overflow-y-auto relative">
          <main className="relative z-10 mx-auto max-w-4xl w-full px-4 py-6 sm:py-8">
            {/* Agent header */}
            <div className="text-center mb-6">
              <div className="flex items-center justify-center gap-3 sm:gap-4 mb-3">
                <div className="w-10 h-10 sm:w-14 sm:h-14 bg-gradient-to-br from-blue-500/20 to-cyan-500/20 rounded-lg sm:rounded-xl flex items-center justify-center border border-blue-400/20 flex-shrink-0">
                  <Bot className="h-5 w-5 sm:h-7 sm:w-7 text-cyan-400" />
                </div>
                <h1 className="text-xl sm:text-2xl md:text-3xl font-bold text-white">{safeName}</h1>
              </div>
              {safeShortDescription && (
                <p className="text-blue-200/70 text-sm sm:text-base max-w-2xl mx-auto">
                  {safeShortDescription}
                </p>
              )}
              {/* Platform & Categories */}
              <div className="flex flex-wrap justify-center gap-2 mt-4">
                {platformInfo && (
                  <span className="px-2.5 py-1 rounded-full bg-green-500/10 border border-green-400/20 text-green-300 text-xs font-medium">
                    {platformInfo.icon}{' '}
                    {t('webApp.agentPage.availableFor', { platform: platformInfo.name })}
                  </span>
                )}
                {safeCategories.length > 0 &&
                  safeCategories.map((category, idx) => (
                    <span
                      key={idx}
                      className="px-2.5 py-1 rounded-full bg-blue-500/10 border border-blue-400/20 text-blue-300 text-xs font-medium"
                    >
                      {category}
                    </span>
                  ))}
              </div>
            </div>

            {/* Agent Preview Tabs - Uses shared component */}
            <AgentPreviewTabs
              systemPrompt={agent.systemPrompt}
              examplePhrases={agent.examplePhrases}
              provider={agent.provider}
              model={agent.providerSettings?.chatModel}
              visionProvider={agent.providerSettings?.visionProvider}
              visionModel={agent.providerSettings?.visionModel}
              categories={agent.categories}
              memories={agent.memories}
              assets={agent.assets}
              toolIds={agent.toolIds}
              browserProfile={agent.browserProfile}
              terminalProfile={agent.terminalProfile}
              desktopAppProfile={agent.desktopAppProfile}
              evaluations={state.evaluations}
              scenarios={state.scenarios}
              scenariosDownloadUrl={
                isRootAgent ? undefined : `${STORE_BASE_URL}/agents/${agentId}/scenarios.zip`
              }
            />
          </main>
        </div>

        <Footer />
      </div>
    </>
  );
}

export default AgentPage;
