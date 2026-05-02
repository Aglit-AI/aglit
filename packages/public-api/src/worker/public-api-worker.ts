/**
 * Main Public API Worker - Cloudflare Worker Entry Point
 *
 * This is the main entry point that mounts all service-specific workers.
 * Each service handles its own path prefix for clean separation of concerns.
 */

import { REMOTE_ACCESS_CORS_ALLOWED_HEADERS } from '@aglit-ai/types';
import { Hono } from 'hono';
import userManagementApp, {
  createPushNotificationManagementWorkerDependencies,
  createRemoteComputerWorkerDependencies,
  createWorkspaceManagementWorkerDependencies,
} from './user-management-worker';
import companyManagementApp from './company-management-worker';
import subscriptionManagementApp from './subscription-management-worker';
import subdomainManagementApp from './subdomain-management-worker';
import pushNotificationApp from './push-notification-worker';
import spoofManagementApp from './spoof-management-worker';
import storeApp from './agent-store-worker';
import { createRemoteComputerWorker } from './remote-computer-worker';
import { createPushNotificationManagementWorker } from './push-notification-management-worker';
import { createWorkspaceManagementWorker } from './workspace-management-worker';
import {
  PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG,
  validatePublicApiRouteSpecCoverage,
} from './public-api-route-spec-validation';

// Import Cloudflare Workers types
import type { AnalyticsEngineDataset, KVNamespace, R2Bucket } from '@cloudflare/workers-types';
import { applyRemoteChatRoutes, type RemoteChatVariables } from './remote-chat-proxy-worker';
import type { DatadogLogsEnv } from '../core/datadog-logs';
import type { DatadogMetricsEnv } from '../core/datadog-metrics';
import { createRequestObservabilityMiddleware } from './middleware/request-observability';

interface Env extends DatadogMetricsEnv, DatadogLogsEnv {
  USER_REGISTRY: KVNamespace;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
  AGLIT_ARTIFACTS?: R2Bucket;
  SUBDOMAIN_REGISTRY: KVNamespace;
  SUBSCRIPTION_REGISTRY: KVNamespace;
  DEMO_REQUESTS: KVNamespace;
  ENVIRONMENT: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_PRO_PRICE_ID: string;
  STRIPE_BUSINESS_PRICE_ID: string;
  STRIPE_ENTERPRISE_PRICE_ID: string;
  STRIPE_WEBHOOK_SECRET: string;
  DOMAIN_NAME: string;
  GOOGLE_OAUTH_REFRESH_TOKEN?: string;
  GOOGLE_OAUTH_ACCESS_TOKEN?: string;
  GOOGLE_OAUTH_FROM_EMAIL?: string;
  REMOTE_CHAT_ANALYTICS?: AnalyticsEngineDataset;
  // APNs Push Notification secrets (APPLE_BUNDLE_ID is shared with Sign In)
  APNS_KEY?: string;
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  APNS_USE_SANDBOX?: string;
}

// Create main Hono app
const app = new Hono<{ Bindings: Env; Variables: RemoteChatVariables }>();
const remoteComputerApp = createRemoteComputerWorker(createRemoteComputerWorkerDependencies());
const pushNotificationManagementApp = createPushNotificationManagementWorker(
  createPushNotificationManagementWorkerDependencies()
);
const workspaceManagementApp = createWorkspaceManagementWorker(
  createWorkspaceManagementWorkerDependencies()
);

const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' blob: https://accounts.google.com https://apis.google.com https://appleid.cdn-apple.com; connect-src 'self' blob: https://app.aglit.ai https://api.github.com https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com https://appleid.apple.com https://*.aglit.ai https://*.trycloudflare.com wss://*.aglit.ai wss://*.trycloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://lh3.googleusercontent.com https://lh4.googleusercontent.com https://lh5.googleusercontent.com https://lh6.googleusercontent.com; frame-src 'self' https://accounts.google.com https://appleid.apple.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://accounts.google.com https://appleid.apple.com; object-src 'none'; upgrade-insecure-requests",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const ensureMutableResponse = (c: { res: Response }) => {
  try {
    c.res.headers.set('x-aglit-mutable-test', '1');
    c.res.headers.delete('x-aglit-mutable-test');
  } catch {
    c.res = new Response(c.res.body, {
      status: c.res.status,
      statusText: c.res.statusText,
      headers: new Headers(c.res.headers),
    });
  }
};

// CORS configuration
const CORS_ALLOW_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
const CORS_ALLOW_HEADERS = Array.from(
  new Set([...REMOTE_ACCESS_CORS_ALLOWED_HEADERS, 'X-AGLIT-CSRF', 'stripe-signature'])
).join(', ');
const CORS_EXPOSE_HEADERS = 'Content-Type, Set-Cookie, X-Aglit-Encrypted';
const CORS_MAX_AGE = '86400';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Allowed CORS origins
const ALLOWED_ORIGINS = [
  // Production
  'https://app.aglit.ai',
  'https://store.aglit.ai',
  'https://aglit.ai',
  // Development - all localhost ports
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:6173',
  'http://localhost:7173', // Agent store dev port
  'http://localhost:8081',
  'http://localhost:8787',
  'http://localhost:8788',
  'http://localhost:49117',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:5174',
  'http://127.0.0.1:6173',
  'http://127.0.0.1:7173',
  'http://127.0.0.1:8787',
  'http://127.0.0.1:8788',
];

// Custom CORS middleware
app.use('*', async (c, next) => {
  const origin = c.req.header('Origin');
  const isAllowed = origin && ALLOWED_ORIGINS.includes(origin);

  // Handle preflight
  if (c.req.method === 'OPTIONS') {
    if (isAllowed) {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': CORS_ALLOW_METHODS,
          'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Max-Age': CORS_MAX_AGE,
        },
      });
    }
    return new Response(null, { status: 204 });
  }

  await next();

  // Add CORS headers to response
  if (isAllowed) {
    ensureMutableResponse(c);
    c.res.headers.set('Access-Control-Allow-Origin', origin);
    c.res.headers.set('Access-Control-Allow-Credentials', 'true');
    c.res.headers.set('Access-Control-Expose-Headers', CORS_EXPOSE_HEADERS);
    c.res.headers.set('Vary', 'Origin');
  }
});

app.use(
  '*',
  createRequestObservabilityMiddleware({
    source: 'public-api-worker',
    logPrefix: '[PublicAPI]',
  })
);

app.use('*', async (c, next) => {
  await next();
  ensureMutableResponse(c);
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => {
    if (!c.res.headers.has(key)) {
      c.res.headers.set(key, value);
    }
  });
});

// Route store.aglit.ai requests to the store app
app.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  const hostname = url.hostname;
  const path = url.pathname;

  // Handle store subdomain (store.aglit.ai)
  // In local dev, wrangler rewrites URLs to match production routes, so we also
  // need to check for any hostname with /agents/* path (excludes /api/agents/*)
  const isStoreSubdomain = hostname === 'store.aglit.ai';
  // Exclude /agents/*/chats* paths - those are Anywhere Access chat routes handled by remote chat proxy
  const isAgentsChatPath = /^\/agents\/[^/]+\/chats/.test(path);
  const isAgentsPath =
    path.startsWith('/agents/') && !path.startsWith('/api/') && !isAgentsChatPath;

  if (isStoreSubdomain || isAgentsPath) {
    // Check if this is a request for agent info API (ends with /info)
    if (path.endsWith('/info')) {
      return storeApp.fetch(c.req.raw, c.env);
    }

    // Check if this is an HTML page request (browser/crawler) vs API request
    const acceptHeader = c.req.header('Accept') || '';
    const isHtmlRequest = acceptHeader.includes('text/html');

    // Extract agent ID from path: /agents/{agentId}
    const agentIdMatch = path.match(/^\/agents\/([^/]+)$/);
    const agentId = agentIdMatch?.[1];

    // For HTML requests to agent pages, inject OG meta tags
    if (isHtmlRequest && agentId) {
      try {
        // Fetch agent info for OG tags
        const infoUrl = new URL(`/agents/${agentId}/info`, c.req.url);
        const infoResponse = await storeApp.fetch(new Request(infoUrl.toString()), c.env);

        let agentName = agentId;
        let agentDescription = 'Download this AI agent from the Aglit AI Agent Store';
        let agentCategories: string[] = [];
        let examplePhrases: string[] = [];

        if (infoResponse.ok) {
          const agentInfo = (await infoResponse.json()) as {
            name?: string;
            shortDescription?: string;
            categories?: string[];
            examplePhrases?: Array<{ phrase: string }>;
          };
          if (agentInfo.name) agentName = agentInfo.name;
          if (agentInfo.shortDescription) agentDescription = agentInfo.shortDescription;
          if (agentInfo.categories) agentCategories = agentInfo.categories;
          if (agentInfo.examplePhrases) {
            examplePhrases = agentInfo.examplePhrases.map(e => e.phrase).slice(0, 3);
          }
        }

        // Determine base URL for the HTML template
        const storeBaseUrl =
          c.env.ENVIRONMENT === 'development' || hostname.includes('localhost')
            ? 'http://localhost:7173'
            : 'https://store.aglit.ai';

        // Fetch the base HTML from Cloudflare Pages (or local dev server)
        const baseHtmlResponse = await fetch(storeBaseUrl, {
          headers: { Accept: 'text/html' },
        });

        if (!baseHtmlResponse.ok) {
          // Fall back to store app
          return storeApp.fetch(c.req.raw, c.env);
        }

        const baseHtml = await baseHtmlResponse.text();

        // Build the OG meta tags
        const ogUrl = `https://store.aglit.ai/agents/${agentId}`;
        const ogTitle = `${agentName} | Aglit AI Agent Store`;
        const ogDescription = agentDescription;

        // Build comprehensive keywords from name, categories, and example phrases
        const keywordParts = [
          'AI agent',
          'download AI agent',
          agentName,
          ...agentCategories,
          // Extract key terms from example phrases (first 2-3 words of each)
          ...examplePhrases.flatMap(phrase => {
            const words = phrase.split(' ').slice(0, 4).join(' ');
            return [words];
          }),
        ].filter(Boolean);
        const ogKeywords = [...new Set(keywordParts)].join(', ');

        // Build JSON-LD structured data for the agent
        const jsonLd = {
          '@context': 'https://schema.org',
          '@type': 'SoftwareApplication',
          name: agentName,
          description: agentDescription,
          url: ogUrl,
          applicationCategory: 'AI Agent',
          operatingSystem: 'macOS, Windows, Linux',
          offers: {
            '@type': 'Offer',
            price: '0',
            priceCurrency: 'USD',
          },
          publisher: {
            '@type': 'Organization',
            name: 'Aglit AI Inc.',
            url: 'https://aglit.ai',
          },
          ...(agentCategories.length > 0 && { keywords: agentCategories.join(', ') }),
        };
        const jsonLdScript = `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>`;

        // Replace static OG tags with dynamic ones
        const modifiedHtml = baseHtml
          // Update title
          .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(ogTitle)}</title>`)
          // Update meta description
          .replace(
            /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/,
            `<meta name="description" content="${escapeHtml(ogDescription)}" />`
          )
          // Update meta keywords
          .replace(
            /<meta\s+name="keywords"\s+content="[^"]*"\s*\/?>/,
            `<meta name="keywords" content="${escapeHtml(ogKeywords)}" />`
          )
          // Update OG URL
          .replace(
            /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/,
            `<meta property="og:url" content="${escapeHtml(ogUrl)}" />`
          )
          // Update OG title
          .replace(
            /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/,
            `<meta property="og:title" content="${escapeHtml(ogTitle)}" />`
          )
          // Update OG description
          .replace(
            /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/,
            `<meta property="og:description" content="${escapeHtml(ogDescription)}" />`
          )
          // Update Twitter title
          .replace(
            /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/,
            `<meta name="twitter:title" content="${escapeHtml(ogTitle)}" />`
          )
          // Update Twitter description
          .replace(
            /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/,
            `<meta name="twitter:description" content="${escapeHtml(ogDescription)}" />`
          )
          // Update canonical URL
          .replace(
            /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/,
            `<link rel="canonical" href="${escapeHtml(ogUrl)}" />`
          )
          // Replace the store JSON-LD with agent-specific JSON-LD
          .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, jsonLdScript);

        return new Response(modifiedHtml, {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'public, max-age=300',
          },
        });
      } catch (error) {
        console.error('Failed to inject OG tags:', error);
        // Fall through to store app on error
      }
    }

    // Forward to store app for API requests
    return storeApp.fetch(c.req.raw, c.env);
  }
  return next();
});

// Helper function to escape HTML entities
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// Mount service-specific workers with their path prefixes.
// userManagementApp also owns top-level routes like /auth/email/* and /me/*.
app.route('/', userManagementApp);
app.route('/', remoteComputerApp);
app.route('/', pushNotificationManagementApp);
app.route('/', workspaceManagementApp);
app.route('/api/users', workspaceManagementApp);
app.route('/api/users', userManagementApp);
app.route('/api/users', remoteComputerApp);
app.route('/api/users', pushNotificationManagementApp);
app.route('/api/companies', companyManagementApp);
app.route('/api/spoof', spoofManagementApp);
app.route('/api/subscriptions', subscriptionManagementApp);
app.route('/api/subdomains', subdomainManagementApp);
app.route('/api/push', pushNotificationApp);

type DemoRequestRecord = {
  email: string;
  firstRequestedAt: string;
  lastRequestedAt: string;
  requestCount: number;
  source: string;
  maxAnnualCommitUsd?: number;
  computerCount?: number;
};

app.post('/api/demo-requests', async c => {
  let payload: {
    email?: string;
    maxAnnualCommitUsd?: unknown;
    computerCount?: unknown;
  } | null = null;
  try {
    payload = (await c.req.json()) as {
      email?: string;
      maxAnnualCommitUsd?: unknown;
      computerCount?: unknown;
    };
  } catch {
    return c.json(
      {
        error: 'Bad Request',
        message: 'Request body must be valid JSON.',
      },
      400
    );
  }

  const normalizedEmail = payload?.email?.trim().toLowerCase() ?? '';
  if (!EMAIL_PATTERN.test(normalizedEmail)) {
    return c.json(
      {
        error: 'Bad Request',
        message: 'A valid email address is required.',
      },
      400
    );
  }

  const normalizePositiveInteger = (value: unknown): number | null => {
    if (value === undefined || value === null || value === '') {
      return null;
    }
    if (typeof value !== 'number' && typeof value !== 'string') {
      return Number.NaN;
    }
    const parsed = typeof value === 'number' ? value : Number.parseInt(String(value).trim(), 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : Number.NaN;
  };

  const maxAnnualCommitUsd = normalizePositiveInteger(payload?.maxAnnualCommitUsd);
  if (Number.isNaN(maxAnnualCommitUsd)) {
    return c.json(
      {
        error: 'Bad Request',
        message: 'maxAnnualCommitUsd must be a positive integer when provided.',
      },
      400
    );
  }

  const computerCount = normalizePositiveInteger(payload?.computerCount);
  if (Number.isNaN(computerCount)) {
    return c.json(
      {
        error: 'Bad Request',
        message: 'computerCount must be a positive integer when provided.',
      },
      400
    );
  }

  const requestTimestamp = new Date().toISOString();
  const key = `demo-request:${normalizedEmail}`;
  const existing = await c.env.DEMO_REQUESTS.get(key, 'json');
  const existingRecord = (
    existing && typeof existing === 'object' ? existing : null
  ) as Partial<DemoRequestRecord> | null;
  const source = c.req.header('Origin') ?? 'unknown';

  const record: DemoRequestRecord = {
    email: normalizedEmail,
    firstRequestedAt:
      typeof existingRecord?.firstRequestedAt === 'string'
        ? existingRecord.firstRequestedAt
        : requestTimestamp,
    lastRequestedAt: requestTimestamp,
    requestCount:
      typeof existingRecord?.requestCount === 'number' &&
      Number.isFinite(existingRecord.requestCount)
        ? Math.max(1, existingRecord.requestCount + 1)
        : 1,
    source,
    ...(typeof maxAnnualCommitUsd === 'number' ? { maxAnnualCommitUsd } : {}),
    ...(typeof computerCount === 'number' ? { computerCount } : {}),
  };

  await c.env.DEMO_REQUESTS.put(key, JSON.stringify(record));

  return c.json(
    {
      ok: true,
      email: normalizedEmail,
      requestedAt: requestTimestamp,
    },
    201
  );
});

applyRemoteChatRoutes(app);

// Apple Sign In callback handler
// Apple uses response_mode=form_post, so this receives a POST with form data
// We need to redirect the user back to the appropriate client with the tokens
app.post('/auth/apple/callback', async c => {
  try {
    const formData = await c.req.formData();

    // Apple sends these fields:
    // - id_token: JWT identity token (always present)
    // - code: Authorization code (if requested)
    // - state: The state we sent (for CSRF protection)
    // - user: JSON string with name info (only on first sign-in!)
    const idToken = formData.get('id_token') as string | null;
    const code = formData.get('code') as string | null;
    const state = formData.get('state') as string | null;
    const userJson = formData.get('user') as string | null;

    // Error handling - Apple may send error fields
    const error = formData.get('error') as string | null;
    if (error) {
      const errorDescription = formData.get('error_description') as string | null;
      console.error('Apple Sign In error:', error, errorDescription);

      // Check if this was a desktop flow
      if (state && state.includes('::desktop::')) {
        return c.redirect(
          `aglit-ai://oauth/apple/callback?apple_error=${encodeURIComponent(error)}`
        );
      }
      return c.redirect(`https://app.aglit.ai?apple_error=${encodeURIComponent(error)}`);
    }

    if (!idToken) {
      console.error('Apple Sign In callback missing id_token');
      if (state && state.includes('::desktop::')) {
        return c.redirect('aglit-ai://oauth/apple/callback?apple_error=missing_token');
      }
      return c.redirect('https://app.aglit.ai?apple_error=missing_token');
    }

    // Parse user data if provided (only on first sign-in)
    let firstName: string | undefined;
    let lastName: string | undefined;
    if (userJson) {
      try {
        const userData = JSON.parse(userJson) as {
          name?: { firstName?: string; lastName?: string };
        };
        firstName = userData.name?.firstName;
        lastName = userData.name?.lastName;
      } catch (e) {
        console.warn('Failed to parse Apple user data:', e);
      }
    }

    // Build redirect URL with tokens
    const redirectParams = new URLSearchParams({
      apple_id_token: idToken,
      ...(code && { apple_code: code }),
      ...(state && { state }),
      ...(firstName && { apple_first_name: firstName }),
      ...(lastName && { apple_last_name: lastName }),
    });

    // Check if this is a desktop app flow (state contains "desktop" identifier)
    // Desktop flows redirect to aglit-ai:// deep link scheme
    if (state && state.includes('::desktop::')) {
      console.log('🍎 [Apple OAuth] Desktop flow detected, redirecting to aglit-ai:// scheme');
      return c.redirect(`aglit-ai://oauth/apple/callback?${redirectParams.toString()}`);
    }

    // Web app flow - redirect to the SPA
    // IMPORTANT: Redirect to root path (/), NOT /auth/apple/callback
    // The /auth/apple/callback route is handled by this Worker (for Apple's POST)
    // so we need to redirect to a path served by Cloudflare Pages (the SPA)
    const origin = c.req.header('Origin') || c.req.header('Referer') || '';
    const isLocalDev = origin.includes('localhost');
    const redirectBase = isLocalDev ? 'http://localhost:6173' : 'https://app.aglit.ai';

    return c.redirect(`${redirectBase}/?${redirectParams.toString()}`);
  } catch (error) {
    console.error('Apple Sign In callback error:', error);
    return c.redirect('https://app.aglit.ai?apple_error=callback_failed');
  }
});

validatePublicApiRouteSpecCoverage({
  topLevelRouteKeys: PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG.topLevelRouteKeys,
  topLevelExemptRouteKeys: PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG.topLevelExemptRouteKeys,
  serviceConfigs: [
    {
      ...PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG.serviceConfigs[0],
      routes: [
        ...userManagementApp.routes,
        ...remoteComputerApp.routes,
        ...pushNotificationManagementApp.routes,
        ...workspaceManagementApp.routes,
      ],
    },
    {
      ...PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG.serviceConfigs[1],
      routes: [
        ...userManagementApp.routes,
        ...remoteComputerApp.routes,
        ...pushNotificationManagementApp.routes,
        ...workspaceManagementApp.routes,
      ],
    },
    {
      ...PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG.serviceConfigs[2],
      routes: companyManagementApp.routes,
    },
    {
      ...PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG.serviceConfigs[3],
      routes: spoofManagementApp.routes,
    },
    {
      ...PUBLIC_API_ROUTE_SPEC_VALIDATION_CONFIG.serviceConfigs[4],
      routes: subscriptionManagementApp.routes,
    },
  ],
});

// Health check endpoint
app.get('/health', c => {
  return c.json({
    status: 'healthy',
    environment: c.env.ENVIRONMENT,
    timestamp: new Date().toISOString(),
  });
});

// 404 handler
app.notFound(c => {
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => c.header(key, value));
  return c.json(
    {
      error: 'Not Found',
      message: `Route ${c.req.method} ${c.req.path} not found`,
    },
    404
  );
});

// Global error handler
app.onError((err, c) => {
  console.error('Public API error:', err);
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => c.header(key, value));
  return c.json(
    {
      error: 'Internal Server Error',
      message: err.message,
    },
    500
  );
});

export default app;
