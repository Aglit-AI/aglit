/**
 * Subdomain Proxy Worker - Cloudflare Worker for *.aglit.ai subdomain proxying
 *
 * This worker handles proxying subdomain requests from *.aglit.ai to cloudflare "try it now" endpoints.
 * It looks up registered subdomains and proxies requests to their corresponding tunnel URLs.
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import {
  SubdomainRegistration
} from '@aglit-ai/types';
import { CloudflareKVStorage } from '../core/cloudflare-kv-storage';

// Import Cloudflare Workers types
import type { KVNamespace, ExecutionContext, AnalyticsEngineDataset } from '@cloudflare/workers-types';

interface Env {
  SUBDOMAIN_REGISTRY: KVNamespace;
  ENVIRONMENT: string;
  CLOUDFLARE_API_TOKEN: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  DEBUG?: string;
  SUBDOMAIN_ANALYTICS?: AnalyticsEngineDataset;
}

type Variables = {
  storage: CloudflareKVStorage;
};

// Logging utility function
function logEvent(c: any, eventType: string, data: any) {
  const timestamp = new Date().toISOString();
  const logData = {
    timestamp,
    eventType,
    ...data
  };

  // Log to console for wrangler tail
  console.log(`[SubdomainProxy:${eventType}]`, JSON.stringify(logData));

  // Log to Analytics Engine if available
  if (c.env.SUBDOMAIN_ANALYTICS) {
    try {
      c.env.SUBDOMAIN_ANALYTICS.writeDataPoint({
        blobs: [eventType, data.hostname || '', data.subdomainHash || '', data.status || ''],
        doubles: [Date.now(), data.responseTime || 0],
        indexes: [data.hostname || 'unknown']
      });
    } catch (error) {
      console.error('[SubdomainProxy] Analytics logging error:', error);
    }
  }
}

// Create Hono app with type safety
const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// Enable CORS for all requests
app.use('*', cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
}));

// Initialize storage middleware
app.use('*', async (c, next) => {
  const storage = new CloudflareKVStorage({
    namespace: 'SUBDOMAIN_REGISTRY',
    accountId: c.env.CLOUDFLARE_ACCOUNT_ID,
    apiToken: c.env.CLOUDFLARE_API_TOKEN || '',
    kv: c.env.SUBDOMAIN_REGISTRY
  });
  c.set('storage', storage);
  await next();
});

// Health check endpoint
app.get('/health', async (c) => {
  return c.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    service: 'subdomain-proxy',
    version: '1.0.0'
  });
});

// Main subdomain proxy handler - catch all routes for subdomain access
app.get('*', async (c) => {
  const startTime = Date.now();
  const url = new URL(c.req.url);
  const hostname = url.hostname;

  logEvent(c, 'REQUEST_START', {
    hostname,
    path: url.pathname,
    query: url.search,
    method: c.req.method,
    userAgent: c.req.header('user-agent'),
    referer: c.req.header('referer'),
    ip: c.req.header('cf-connecting-ip')
  });

  // Skip main worker domain and localhost
  if (hostname === 'subdomain-proxy.aglit-ai.workers.dev' ||
      hostname === 'localhost' ||
      hostname === '127.0.0.1') {
    logEvent(c, 'REQUEST_BLOCKED', {
      hostname,
      reason: 'main_worker_domain',
      responseTime: Date.now() - startTime
    });
    return c.json({ error: 'Not found' }, 404);
  }

  // Extract subdomain hash from hostname
  let subdomainHash: string;
  if (hostname.endsWith('.aglit.ai')) {
    subdomainHash = hostname.replace('.aglit.ai', '');
  } else {
    logEvent(c, 'REQUEST_BLOCKED', {
      hostname,
      reason: 'invalid_domain',
      responseTime: Date.now() - startTime
    });
    return c.json({
      error: 'Invalid domain',
      hostname,
      allowedDomains: ['*.aglit.ai']
    }, 400);
  }

  logEvent(c, 'SUBDOMAIN_EXTRACTED', {
    hostname,
    subdomainHash
  });

  // Look up subdomain registration
  try {
    const storage = c.get('storage');
    const registration = await storage.get<SubdomainRegistration>('subdomain-registry', subdomainHash);

    if (!registration) {
      logEvent(c, 'SUBDOMAIN_NOT_FOUND', {
        hostname,
        subdomainHash,
        responseTime: Date.now() - startTime
      });
      return c.json({
        error: 'Subdomain not found',
        subdomainHash,
        message: 'Subdomain not registered'
      }, 404);
    }

    logEvent(c, 'SUBDOMAIN_FOUND', {
      hostname,
      subdomainHash,
      status: registration.status,
      tunnelUrl: registration.tunnelUrl
    });

    if (registration.status !== 'active') {
      logEvent(c, 'SUBDOMAIN_NOT_ACTIVE', {
        hostname,
        subdomainHash,
        status: registration.status,
        responseTime: Date.now() - startTime
      });
      return c.json({
        error: 'Subdomain not active',
        subdomainHash,
        status: registration.status,
        message: `Subdomain status: ${registration.status}`
      }, 404);
    }

    // Check if we have a tunnel URL to proxy to
    // The tunnel URL can be in tunnelUrl or mcpServerInfo.trycloudflareUrl
    let tunnelUrl = registration.tunnelUrl || registration.mcpServerInfo?.trycloudflareUrl;

    if (!tunnelUrl) {
      logEvent(c, 'NO_TUNNEL_URL', {
        hostname,
        subdomainHash,
        registration: JSON.stringify(registration),
        responseTime: Date.now() - startTime
      });
      return c.json({
        error: 'No tunnel URL available',
        subdomainHash,
        message: 'Subdomain registered but no tunnel URL available'
      }, 503);
    }

    // Construct the proxy URL - ensure it starts with https://
    let proxyUrl = tunnelUrl;
    if (!proxyUrl.startsWith('http://') && !proxyUrl.startsWith('https://')) {
      proxyUrl = `https://${proxyUrl}`;
    }

    // Add the original path and query parameters
    if (url.pathname !== '/') {
      proxyUrl += url.pathname;
    }
    if (url.search) {
      proxyUrl += url.search;
    }

    logEvent(c, 'PROXY_START', {
      hostname,
      subdomainHash,
      originalUrl: `${hostname}${url.pathname}${url.search}`,
      proxyUrl,
      tunnelUrl: tunnelUrl
    });

    // Proxy the request
    const headers = new Headers();

    // Copy relevant headers from the original request
    // Use c.req.raw.headers which is the standard Headers object
    const requestHeaders = c.req.raw.headers;
    for (const [key, value] of requestHeaders.entries()) {
      // Skip host header and other headers that might cause issues
      if (!['host', 'cf-ray', 'cf-connecting-ip', 'cf-ipcountry', 'cf-visitor'].includes(key.toLowerCase())) {
        headers.set(key, value);
      }
    }

    // Set x-forwarded-host to preserve the original subdomain hostname
    // This allows the backend to know what URL the client originally accessed
    headers.set('x-forwarded-host', hostname);

    // Make the proxied request
    const proxyStartTime = Date.now();
    const response = await fetch(proxyUrl, {
      method: c.req.method,
      headers,
      body: c.req.method !== 'GET' && c.req.method !== 'HEAD' ? await c.req.arrayBuffer() : undefined,
    });
    const proxyEndTime = Date.now();

    logEvent(c, 'PROXY_RESPONSE', {
      hostname,
      subdomainHash,
      proxyUrl,
      status: response.status,
      statusText: response.statusText,
      proxyTime: proxyEndTime - proxyStartTime,
      contentType: response.headers.get('content-type')
    });

    // Create a new response with the proxied content
    const responseHeaders = new Headers();

    // Copy response headers, but skip some that might cause issues
    for (const [key, value] of response.headers) {
      if (!['content-encoding', 'content-length', 'transfer-encoding'].includes(key.toLowerCase())) {
        responseHeaders.set(key, value);
      }
    }

    // Add CORS headers for browser requests
    responseHeaders.set('Access-Control-Allow-Origin', '*');
    responseHeaders.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    responseHeaders.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    logEvent(c, 'REQUEST_COMPLETE', {
      hostname,
      subdomainHash,
      status: response.status,
      responseTime: Date.now() - startTime,
      proxyTime: proxyEndTime - proxyStartTime
    });

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });

  } catch (error) {
    logEvent(c, 'ERROR', {
      hostname,
      subdomainHash,
      error: error instanceof Error ? error.message : 'Unknown error',
      stack: error instanceof Error ? error.stack : undefined,
      responseTime: Date.now() - startTime
    });
    console.error('[SubdomainProxy] Lookup error:', error);
    return c.json({
      error: 'Failed to verify subdomain',
      subdomainHash,
      message: error instanceof Error ? error.message : 'Unknown error'
    }, 500);
  }
});

// Handle OPTIONS requests for CORS
app.options('*', (c) => {
  return c.text('', 204, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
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
  console.error('[SubdomainProxy] Hono error:', err);
  return c.json({
    error: 'Internal Server Error',
    message: err.message
  }, 500);
});

export default app;