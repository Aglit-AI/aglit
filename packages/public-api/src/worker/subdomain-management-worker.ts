/**
 * Public API - Cloudflare Worker for Subdomain Management Service
 *
 * This worker handles RSA cryptographic verification for subdomain creation.
 * Uses the comprehensive SubdomainManagementService with Hono for clean routing.
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import {
  SubdomainRegistration,
  SubdomainRegistrationRequest,
  SubdomainUnregistrationRequest
} from '@aglit-ai/types';
import { SubdomainManagementService } from '../core/services/subdomain-management-service';
import { CloudflareKVStorage } from '../core/cloudflare-kv-storage';
// import { UserInformationService } from '../user-information-service'; // Temporarily disabled

// Import Cloudflare Workers types
import type { KVNamespace, ExecutionContext } from '@cloudflare/workers-types';

interface Env {
  SUBDOMAIN_REGISTRY: KVNamespace;
  USER_REGISTRY: KVNamespace;
  ENVIRONMENT: string;
  CLOUDFLARE_API_TOKEN: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  DEBUG?: string;
  RATE_LIMIT_WINDOW_MINUTES?: string;
  MAX_REQUESTS_PER_WINDOW?: string;
}

type Variables = {
  managementService: SubdomainManagementService;
  // userService: UserInformationService; // Temporarily disabled
};

// Create Hono app with type safety
const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// CORS middleware
app.use('*', cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
}));

// Initialize services middleware
app.use('*', async (c, next) => {
  const storage = new CloudflareKVStorage({
    namespace: 'SUBDOMAIN_REGISTRY',
    accountId: c.env.CLOUDFLARE_ACCOUNT_ID,
    apiToken: c.env.CLOUDFLARE_API_TOKEN || '',
    kv: c.env.SUBDOMAIN_REGISTRY
  });
  const managementService = new SubdomainManagementService(storage);
  // const userService = new UserInformationService(c.env.USER_REGISTRY); // Temporarily disabled

  c.set('managementService', managementService);
  // c.set('userService', userService); // Temporarily disabled

  await next();
});

// Routes

// POST /api/subdomains/register - Register a new subdomain
app.post('/api/subdomains/register', async (c) => {
  try {
    const managementService = c.get('managementService');
    const requestData = await c.req.json() as SubdomainRegistrationRequest;
    const result = await managementService.register(requestData);
    return c.json(result, result.success ? 200 : 400);
  } catch (error) {
    console.error('Register subdomain error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// POST /api/subdomains/revoke - Revoke a subdomain
app.post('/api/subdomains/revoke', async (c) => {
  try {
    const managementService = c.get('managementService');
    const { subdomainHash } = await c.req.json();

    if (!subdomainHash) {
      return c.json({ success: false, error: 'Missing subdomainHash' }, 400);
    }

    const result = await managementService.revoke(subdomainHash);
    return c.json(result, result.success ? 200 : 400);
  } catch (error) {
    console.error('Revoke subdomain error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// DELETE /api/subdomains/unregister - Unregister a subdomain
app.delete('/api/subdomains/unregister', async (c) => {
  try {
    const managementService = c.get('managementService');
    const requestData = await c.req.json() as SubdomainUnregistrationRequest;
    const result = await managementService.unregister(requestData);
    return c.json(result, result.success ? 200 : 400);
  } catch (error) {
    console.error('Unregister subdomain error:', error);
    return c.json({
      error: 'Internal Server Error',
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// GET /health - Health check
app.get('/health', async (c) => {
  return c.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    service: 'subdomain-management',
    version: '1.0.0'
  });
});

// Subdomain proxy handler - catch all other routes for subdomain access
app.get('*', async (c) => {
  const hostname = new URL(c.req.url).hostname;

  // Skip main worker domain
  if (hostname === 'subdomain-manager.aglit-ai.workers.dev' ||
      hostname === 'localhost' ||
      hostname === '127.0.0.1') {
    return c.json({ error: 'Not found' }, 404);
  }

  // Extract subdomain hash from hostname
  let subdomainHash: string;
  if (hostname.endsWith('.aglit.ai')) {
    subdomainHash = hostname.replace('.aglit.ai', '');
  } else if (hostname.endsWith('.aglit-ai.workers.dev')) {
    // Handle preview URLs like abc123.subdomain-manager.aglit-ai.workers.dev
    const parts = hostname.split('.');
    if (parts.length >= 4 && parts[1] === 'subdomain-manager') {
      subdomainHash = parts[0];
    } else {
      return c.json({
        error: 'Invalid subdomain format',
        hostname,
        expected: 'hash.subdomain-manager.aglit-ai.workers.dev or hash.aglit.ai'
      }, 400);
    }
  } else {
    return c.json({
      error: 'Invalid domain',
      hostname,
      allowedDomains: ['*.aglit.ai', '*.aglit-ai.workers.dev']
    }, 400);
  }

  // Check if subdomain exists and is active
  try {
    const managementService = c.get('managementService');
    const storage = new CloudflareKVStorage({
      namespace: 'SUBDOMAIN_REGISTRY',
      accountId: c.env.CLOUDFLARE_ACCOUNT_ID,
      apiToken: c.env.CLOUDFLARE_API_TOKEN || '',
      kv: c.env.SUBDOMAIN_REGISTRY
    });
    const registration = await storage.get<SubdomainRegistration>('subdomain-registry', `subdomain:${subdomainHash}`);

    if (!registration || registration.status !== 'active') {
      return c.json({
        error: 'Subdomain not found or inactive',
        subdomainHash,
        status: registration?.status || 'not_found',
        message: registration ?
          `Subdomain status: ${registration.status}` :
          'Subdomain not registered'
      }, 404);
    }

    // Return agent access portal page
    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <title>Agent Access - ${subdomainHash}.aglit.ai</title>
          <meta charset="utf-8">
          <style>
            body { font-family: system-ui, -apple-system, sans-serif; margin: 40px; line-height: 1.6; }
            .container { max-width: 600px; margin: 0 auto; }
            .status { color: #10b981; font-weight: bold; }
            .subdomain { color: #6366f1; font-family: monospace; }
          </style>
        </head>
        <body>
          <div class="container">
            <h1>🤖 Agent Access Portal</h1>
            <p>Subdomain: <span class="subdomain">${subdomainHash}.aglit.ai</span></p>
            <p>Status: <span class="status">Active</span></p>
            <p>This subdomain is registered and active. Agent access is available through this endpoint.</p>
            <p><em>Registered on: ${new Date(registration.registeredAt).toLocaleDateString()}</em></p>
          </div>
        </body>
      </html>
    `;

    return c.html(html);

  } catch (error) {
    console.error('Subdomain lookup error:', error);
    return c.json({
      error: 'Failed to verify subdomain',
      subdomainHash,
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// 404 handler
app.notFound((c) => {
  return c.json({
    error: 'Not found',
    path: c.req.path,
    method: c.req.method
  }, 404);
});

// Error handler
app.onError((err, c) => {
  console.error('Hono error:', err);
  return c.json({
    error: 'Internal Server Error',
    message: err.message
  }, 500);
});

export default app;