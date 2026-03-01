import { Suspense, lazy, useEffect } from 'react';
import { Route, BrowserRouter as Router, Routes, useLocation } from 'react-router-dom';

import { CookieConsentBanner } from './components/CookieConsentBanner';
import { SeoHead } from './components/SeoHead';
import { BLOG_POSTS, BLOG_POSTS_BY_SLUG, BLOG_TOPICS_BY_SLUG } from './content/blogPosts';
import { HomePage } from './pages/HomePage';
import { initAnalytics, trackPageView } from './utils/analytics';

const BlogIndexPage = lazy(() =>
  import('./pages/BlogIndexPage').then(module => ({ default: module.BlogIndexPage }))
);
const BlogPostPage = lazy(() =>
  import('./pages/BlogPostPage').then(module => ({ default: module.BlogPostPage }))
);
const BlogTopicPage = lazy(() =>
  import('./pages/BlogTopicPage').then(module => ({ default: module.BlogTopicPage }))
);
const PrivacyPolicyPage = lazy(() =>
  import('./pages/PrivacyPolicyPage').then(module => ({ default: module.PrivacyPolicyPage }))
);
const SecurityOverviewPage = lazy(() =>
  import('./pages/SecurityOverviewPage').then(module => ({
    default: module.SecurityOverviewPage,
  }))
);
const TermsOfServicePage = lazy(() =>
  import('./pages/TermsOfServicePage').then(module => ({ default: module.TermsOfServicePage }))
);
const SubscriptionCancelledPage = lazy(() => import('./pages/SubscriptionCancelledPage'));
const SubscriptionSuccessPage = lazy(() => import('./pages/SubscriptionSuccessPage'));

const HOME_TITLE = 'Aglit AI | Let your computer work for you';
const HOME_DESCRIPTION =
  'Let your computer work for you with Aglit AI, a secure computer agent that automates browser, app, and terminal workflows with explicit approvals, scoped permissions, and local-first control.';
const HOME_KEYWORDS =
  'secure computer agent, OpenClaw alternative, AI computer use, browser automation AI, terminal automation AI, desktop AI agent, AI agent security, agent approvals, scoped permissions, MCP agent';
const HOME_CANONICAL_URL = 'https://aglit.ai/';
const HOME_OG_IMAGE = 'https://aglit.ai/logo.png';
const APP_CANONICAL_BASE_URL = 'https://app.aglit.ai';
const BLOG_CANONICAL_BASE_URL = 'https://aglit.ai/blog';
const INDEX_ROBOTS = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
const APP_NOINDEX_ROBOTS =
  'noindex, nofollow, noarchive, nosnippet, noimageindex, max-image-preview:none, max-snippet:0, max-video-preview:0';

const HOME_STRUCTURED_DATA = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      name: 'Aglit AI Inc.',
      url: 'https://aglit.ai',
      logo: 'https://aglit.ai/logo.png',
      sameAs: ['https://github.com/Aglit-AI', 'https://x.com/aglitai'],
    },
    {
      '@type': 'WebSite',
      name: 'Aglit AI',
      url: 'https://aglit.ai/',
      description: HOME_DESCRIPTION,
    },
    {
      '@type': 'SoftwareApplication',
      name: 'Aglit AI',
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'macOS, Windows, Linux',
      description: HOME_DESCRIPTION,
      url: 'https://aglit.ai/',
      downloadUrl: 'https://aglit.ai/',
      publisher: {
        '@type': 'Organization',
        name: 'Aglit AI Inc.',
      },
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
    },
    {
      '@type': 'FAQPage',
      mainEntity: [
        {
          '@type': 'Question',
          name: 'What is Aglit AI?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Aglit AI is a secure computer agent that can operate your browser, apps, and terminal with explicit approvals.',
          },
        },
        {
          '@type': 'Question',
          name: 'How does Aglit AI keep agent actions secure?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Aglit AI uses approval gates for sensitive actions, scoped access boundaries, and local-first controls so users stay in command.',
          },
        },
      ],
    },
  ],
};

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
    'Practical guides on secure computer agents, automation guardrails, and operating AI systems safely.',
  blogPost: BLOG_POSTS.map(post => ({
    '@type': 'BlogPosting',
    headline: post.title,
    datePublished: post.publishedAt,
    dateModified: post.updatedAt,
    url: `${BLOG_CANONICAL_BASE_URL}/${post.slug}`,
  })),
};

const APP_ROUTE_FALLBACK = <div className="min-h-screen app-background" aria-hidden="true" />;

const isAppHost = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const { hostname, port } = window.location;
  if (hostname === 'app.aglit.ai' || hostname.startsWith('app.')) {
    return true;
  }
  return (hostname === 'localhost' || hostname === '127.0.0.1') && port === '6173';
};

function AnalyticsListener() {
  const location = useLocation();

  useEffect(() => {
    if (!initAnalytics()) {
      return;
    }
    trackPageView(`${location.pathname}${location.search}`);
  }, [location]);

  return null;
}

function SeoListener() {
  const location = useLocation();
  const path = location.pathname || '/';

  if (isAppHost()) {
    return (
      <SeoHead
        title="Aglit AI App | Secure Computer Agent Workspace"
        description="Use the Aglit AI app to run secure computer agents with controlled access and approval workflows."
        canonicalUrl={resolveAppCanonicalUrl(path)}
        robots={APP_NOINDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt="Aglit AI secure computer agent"
      />
    );
  }

  if (path === '/privacy') {
    return (
      <SeoHead
        title="Privacy Policy | Aglit AI"
        description="Read how Aglit AI handles data, analytics, retention, and security for its secure computer agent platform."
        canonicalUrl="https://aglit.ai/privacy"
        robots={INDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt="Aglit AI privacy policy"
      />
    );
  }

  if (path === '/terms') {
    return (
      <SeoHead
        title="Terms of Service | Aglit AI"
        description="Review the Aglit AI terms of service, including security warnings and responsibilities for computer agent usage."
        canonicalUrl="https://aglit.ai/terms"
        robots={INDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt="Aglit AI terms of service"
      />
    );
  }

  if (path === '/security') {
    return (
      <SeoHead
        title="Security | Aglit AI"
        description="Learn how Aglit AI secures computer agent automation with approval gates, scoped permissions, and auditable actions."
        canonicalUrl="https://aglit.ai/security"
        robots={INDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt="Aglit AI security overview"
        structuredData={{
          '@context': 'https://schema.org',
          '@type': 'WebPage',
          name: 'Aglit AI Security',
          description:
            'Security overview for Aglit AI computer agents, including approvals, scoped access, and observability.',
          url: 'https://aglit.ai/security',
        }}
      />
    );
  }

  if (path === '/blog') {
    return (
      <SeoHead
        title="Aglit AI Blog | Secure Computer Agent Insights"
        description="Read practical guides on secure computer agents, automation safety, and operating AI workflows with control."
        canonicalUrl={BLOG_CANONICAL_BASE_URL}
        robots={INDEX_ROBOTS}
        ogImage={HOME_OG_IMAGE}
        ogImageAlt="Aglit AI blog"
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
        <SeoHead
          title="Topic Not Found | Aglit AI Blog"
          description="Browse the Aglit AI blog for secure computer agent guides."
          canonicalUrl={BLOG_CANONICAL_BASE_URL}
          robots={APP_NOINDEX_ROBOTS}
          ogImage={HOME_OG_IMAGE}
        />
      );
    }

    const topicCanonicalUrl = `${BLOG_CANONICAL_BASE_URL}/topic/${topic.slug}`;
    const topicPosts = BLOG_POSTS.filter(post => post.topic === topic.slug);
    return (
      <SeoHead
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
                  url: `${BLOG_CANONICAL_BASE_URL}/${post.slug}`,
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
        <SeoHead
          title="Article Not Found | Aglit AI Blog"
          description="Browse the Aglit AI blog for secure computer agent guides."
          canonicalUrl={BLOG_CANONICAL_BASE_URL}
          robots="noindex, nofollow"
          ogImage={HOME_OG_IMAGE}
        />
      );
    }

    const canonicalUrl = `${BLOG_CANONICAL_BASE_URL}/${post.slug}`;
    return (
      <SeoHead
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
      <SeoHead
        title="Subscription Activated | Aglit AI"
        description="Aglit AI subscription activation status."
        canonicalUrl="https://aglit.ai/subscription-success"
        robots="noindex, nofollow"
        ogImage={HOME_OG_IMAGE}
      />
    );
  }

  if (path === '/subscription-cancelled') {
    return (
      <SeoHead
        title="Subscription Cancelled | Aglit AI"
        description="Aglit AI subscription cancellation status."
        canonicalUrl="https://aglit.ai/subscription-cancelled"
        robots="noindex, nofollow"
        ogImage={HOME_OG_IMAGE}
      />
    );
  }

  if (path.startsWith('/oauth/callback') || path === '/auth/apple/callback') {
    return (
      <SeoHead
        title="Aglit AI | Let your computer work for you"
        description={HOME_DESCRIPTION}
        canonicalUrl={HOME_CANONICAL_URL}
        robots="noindex, nofollow"
        ogImage={HOME_OG_IMAGE}
      />
    );
  }

  return (
    <SeoHead
      title={HOME_TITLE}
      description={HOME_DESCRIPTION}
      canonicalUrl={HOME_CANONICAL_URL}
      keywords={HOME_KEYWORDS}
      robots={INDEX_ROBOTS}
      ogImage={HOME_OG_IMAGE}
      ogImageAlt="Aglit AI secure computer agent platform"
      structuredData={HOME_STRUCTURED_DATA}
    />
  );
}

// Main application component
// Serves both aglit.ai (landing) and app.aglit.ai (authenticated app)
// Domain separation is for OAuth cookie security only
function App() {
  return (
    <Router>
      <AnalyticsListener />
      <SeoListener />
      <div className="min-h-screen app-background">
        <Suspense fallback={APP_ROUTE_FALLBACK}>
          <Routes>
            {/* Landing page routes (aglit.ai) */}
            <Route path="/" element={<HomePage />} />
            <Route path="/security" element={<SecurityOverviewPage />} />
            <Route path="/blog" element={<BlogIndexPage />} />
            <Route path="/blog/topic/:topicSlug" element={<BlogTopicPage />} />
            <Route path="/blog/:slug" element={<BlogPostPage />} />
            <Route path="/oauth/callback/*" element={<HomePage />} />
            <Route path="/auth/apple/callback" element={<HomePage />} />
            <Route path="/subscription-success" element={<SubscriptionSuccessPage />} />
            <Route path="/subscription-cancelled" element={<SubscriptionCancelledPage />} />
            {/* /agents/* and /remote-access/* routes are proxied to worker in dev, served by worker in prod */}
            <Route path="/privacy" element={<PrivacyPolicyPage />} />
            <Route path="/terms" element={<TermsOfServicePage />} />
          </Routes>
        </Suspense>
        <CookieConsentBanner />
      </div>
    </Router>
  );
}

export default App;
