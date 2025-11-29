/**
 * Main Public API Worker - Cloudflare Worker Entry Point
 *
 * This is the main entry point that mounts all service-specific workers.
 * Each service handles its own path prefix for clean separation of concerns.
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import userManagementApp from './user-management-worker';
import subscriptionManagementApp from './subscription-management-worker';
import subdomainManagementApp from './subdomain-management-worker';
import pushNotificationApp from './push-notification-worker';

// Import Cloudflare Workers types
import type { AnalyticsEngineDataset, KVNamespace } from '@cloudflare/workers-types';
import { applyRemoteChatRoutes, type RemoteChatVariables } from './remote-chat-proxy-worker';

interface Env {
  USER_REGISTRY: KVNamespace;
  SUBDOMAIN_REGISTRY: KVNamespace;
  SUBSCRIPTION_REGISTRY: KVNamespace;
  ENVIRONMENT: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  CLOUDFLARE_API_TOKEN?: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_PRO_PRICE_ID: string;
  STRIPE_BUSINESS_PRICE_ID: string;
  STRIPE_ENTERPRISE_PRICE_ID: string;
  STRIPE_WEBHOOK_SECRET: string;
  DOMAIN_NAME: string;
  REMOTE_CHAT_ANALYTICS?: AnalyticsEngineDataset;
  // APNs Push Notification secrets
  APNS_KEY?: string;
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  APNS_BUNDLE_ID?: string;
  APNS_USE_SANDBOX?: string;
}

// Create main Hono app
const app = new Hono<{ Bindings: Env; Variables: RemoteChatVariables }>();

const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' https://accounts.google.com https://apis.google.com; connect-src 'self' https://app.aglit.ai https://api.github.com https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com https://*.aglit.ai https://*.trycloudflare.com wss://*.aglit.ai wss://*.trycloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://lh3.googleusercontent.com https://lh4.googleusercontent.com https://lh5.googleusercontent.com https://lh6.googleusercontent.com; frame-src 'self' https://accounts.google.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://accounts.google.com; object-src 'none'; upgrade-insecure-requests",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

// Global CORS middleware - allow specific origins with credentials
app.use(
  '*',
  cors({
    origin: origin => {
      // Allow localhost for development and app.aglit.ai for production
      const allowedOrigins = [
        'http://localhost:6173',
        'http://localhost:5173',
        'https://app.aglit.ai',
        'https://aglit.ai',
      ];

      // Allow if origin is in allowed list, or if no origin (same-origin requests)
      if (!origin || allowedOrigins.includes(origin)) {
        return origin || allowedOrigins[0];
      }

      // Reject other origins - return first allowed origin as fallback
      return allowedOrigins[0];
    },
    credentials: true,
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'X-AGLIT-CSRF', 'stripe-signature'],
    exposeHeaders: ['Content-Type', 'Set-Cookie'],
    maxAge: 86400, // 24 hours
  })
);

app.use('*', async (c, next) => {
  await next();
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => {
    if (!c.res.headers.has(key)) {
      c.res.headers.set(key, value);
    }
  });
});

// Mount service-specific workers with their path prefixes
app.route('/api/users', userManagementApp);
app.route('/api/subscriptions', subscriptionManagementApp);
app.route('/api/subdomains', subdomainManagementApp);
app.route('/api/push', pushNotificationApp);

applyRemoteChatRoutes(app);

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
