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

// Import Cloudflare Workers types
import type { KVNamespace } from '@cloudflare/workers-types';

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
}

// Create main Hono app
const app = new Hono<{ Bindings: Env }>();

// Global CORS middleware
app.use('*', cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization', 'stripe-signature'],
}));

// Mount service-specific workers with their path prefixes
app.route('/api/users', userManagementApp);
app.route('/api/subscriptions', subscriptionManagementApp);
app.route('/api/subdomains', subdomainManagementApp);

// Health check endpoint
app.get('/health', (c) => {
  return c.json({
    status: 'healthy',
    environment: c.env.ENVIRONMENT,
    timestamp: new Date().toISOString()
  });
});

// 404 handler
app.notFound((c) => {
  return c.json({
    error: 'Not Found',
    message: `Route ${c.req.method} ${c.req.path} not found`
  }, 404);
});

// Global error handler
app.onError((err, c) => {
  console.error('Public API error:', err);
  return c.json({
    error: 'Internal Server Error',
    message: err.message
  }, 500);
});

export default app;