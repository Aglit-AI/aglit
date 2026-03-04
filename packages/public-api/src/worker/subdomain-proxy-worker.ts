/**
 * Subdomain Proxy Worker - Cloudflare Worker for *.aglit.ai subdomain proxying
 *
 * This worker handles proxying subdomain requests from *.aglit.ai to cloudflare "try it now" endpoints.
 * It looks up registered subdomains and proxies requests to their corresponding tunnel URLs.
 */

import { SubdomainRegistration } from '@aglit-ai/types';
import { Hono } from 'hono';
import { CloudflareKVStorage } from '../core/cloudflare-kv-storage';
import { shouldLogInfo } from '../core/info-logging';

// Import Cloudflare Workers types
import type { AnalyticsEngineDataset, KVNamespace } from '@cloudflare/workers-types';

interface Env {
  SUBDOMAIN_REGISTRY: KVNamespace;
  ENVIRONMENT: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  DEBUG?: string;
  SUBDOMAIN_ANALYTICS?: AnalyticsEngineDataset;
}

type Variables = {
  storage: CloudflareKVStorage;
};

const ALWAYS_LOG_EVENT_TYPES = new Set([
  'ERROR',
  'REQUEST_BLOCKED',
  'SUBDOMAIN_NOT_FOUND',
  'SUBDOMAIN_NOT_ACTIVE',
  'NO_TUNNEL_URL',
]);

// Logging utility function
function logEvent(c: any, eventType: string, data: any) {
  const timestamp = new Date().toISOString();
  const logData = {
    timestamp,
    eventType,
    ...data,
  };

  const shouldEmitConsoleLog = ALWAYS_LOG_EVENT_TYPES.has(eventType) || shouldLogInfo(c.env as Env);
  if (shouldEmitConsoleLog) {
    // Log to console for wrangler tail
    console.log(`[SubdomainProxy:${eventType}]`, JSON.stringify(logData));
  }

  // Log to Analytics Engine if available
  if (c.env.SUBDOMAIN_ANALYTICS) {
    try {
      c.env.SUBDOMAIN_ANALYTICS.writeDataPoint({
        blobs: [eventType, data.hostname || '', data.subdomainHash || '', data.status || ''],
        doubles: [Date.now(), data.responseTime || 0],
        indexes: [data.hostname || 'unknown'],
      });
    } catch (error) {
      console.error('[SubdomainProxy] Analytics logging error:', error);
    }
  }
}

// Create Hono app with type safety
const app = new Hono<{ Bindings: Env; Variables: Variables }>();

// Remove global CORS middleware for exact pass-through - let proxied services handle CORS

// Initialize storage middleware
app.use('*', async (c, next) => {
  const storage = new CloudflareKVStorage({
    namespace: 'SUBDOMAIN_REGISTRY',
    accountId: c.env.CLOUDFLARE_ACCOUNT_ID,
    // Workers use KV bindings directly; no Cloudflare API token required.
    apiToken: '',
    kv: c.env.SUBDOMAIN_REGISTRY,
  });
  c.set('storage', storage);
  await next();
});

// Health check endpoint
app.get('/health', async c => {
  return c.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    service: 'subdomain-proxy',
    version: '1.0.0',
  });
});

// Main subdomain proxy handler - catch all routes for subdomain access
app.all('*', async c => {
  const startTime = Date.now();
  const url = new URL(c.req.url);
  const hostname = url.hostname;

  // Exclude app.aglit.ai - let Cloudflare Pages handle it
  if (hostname === 'app.aglit.ai') {
    return fetch(c.req.raw);
  }

  // Exclude store.aglit.ai - handled by public-api worker
  if (hostname === 'store.aglit.ai') {
    return fetch(c.req.raw);
  }

  // Redirect www.aglit.ai to aglit.ai
  if (hostname === 'www.aglit.ai') {
    const redirectUrl = `https://aglit.ai${url.pathname}${url.search}`;
    logEvent(c, 'WWW_REDIRECT', {
      hostname,
      redirectUrl,
    });
    return Response.redirect(redirectUrl, 301);
  }

  logEvent(c, 'REQUEST_START', {
    hostname,
    path: url.pathname,
    query: url.search,
    method: c.req.method,
    userAgent: c.req.header('user-agent'),
    referer: c.req.header('referer'),
    ip: c.req.header('cf-connecting-ip'),
  });

  // Extract subdomain hash from hostname
  let subdomainHash: string;
  if (hostname.endsWith('.aglit.ai')) {
    subdomainHash = hostname.replace('.aglit.ai', '');
  } else {
    logEvent(c, 'REQUEST_BLOCKED', {
      hostname,
      reason: 'invalid_domain',
      responseTime: Date.now() - startTime,
    });
    return c.json(
      {
        error: 'Invalid domain',
        hostname,
        allowedDomains: ['*.aglit.ai'],
      },
      400
    );
  }

  logEvent(c, 'SUBDOMAIN_EXTRACTED', {
    hostname,
    subdomainHash,
  });

  // Look up subdomain registration
  try {
    const storage = c.get('storage');
    const registration = await storage.get<SubdomainRegistration>(
      'subdomain-registry',
      subdomainHash
    );

    if (!registration) {
      logEvent(c, 'SUBDOMAIN_NOT_FOUND', {
        hostname,
        subdomainHash,
        responseTime: Date.now() - startTime,
      });
      return c.json(
        {
          error: 'Subdomain not found',
          subdomainHash,
          message: 'Subdomain not registered',
        },
        404
      );
    }

    logEvent(c, 'SUBDOMAIN_FOUND', {
      hostname,
      subdomainHash,
      status: registration.status,
      tunnelUrl: registration.mcpServerInfo?.tunnelUrl,
    });

    if (registration.status !== 'active') {
      logEvent(c, 'SUBDOMAIN_NOT_ACTIVE', {
        hostname,
        subdomainHash,
        status: registration.status,
        responseTime: Date.now() - startTime,
      });
      return c.json(
        {
          error: 'Subdomain not active',
          subdomainHash,
          status: registration.status,
          message: `Subdomain status: ${registration.status}`,
        },
        404
      );
    }

    // Check if we have a tunnel URL to proxy to
    // The tunnel URL is stored in mcpServerInfo.tunnelUrl
    const tunnelUrl = registration.mcpServerInfo?.tunnelUrl;

    if (!tunnelUrl) {
      logEvent(c, 'NO_TUNNEL_URL', {
        hostname,
        subdomainHash,
        registration: JSON.stringify(registration),
        responseTime: Date.now() - startTime,
      });
      return c.json(
        {
          error: 'No tunnel URL available',
          subdomainHash,
          message: 'Subdomain registered but no tunnel URL available',
        },
        503
      );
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
      tunnelUrl: tunnelUrl,
    });

    // Proxy the request with exact pass-through
    const headers = new Headers();

    // Copy ALL request headers verbatim - only skip Cloudflare internal headers
    const requestHeaders = c.req.raw.headers;
    requestHeaders.forEach((value, key) => {
      // Only skip Cloudflare internal headers that would cause proxy loops or errors
      if (
        !['cf-ray', 'cf-connecting-ip', 'cf-ipcountry', 'cf-visitor', 'cf-worker'].includes(
          key.toLowerCase()
        )
      ) {
        headers.set(key, value);
      }
    });

    // Update host header to target server
    const targetHost = new URL(proxyUrl).host;
    headers.set('host', targetHost);

    // Preserve original hostname for the backend to know the original request
    headers.set('x-forwarded-host', hostname);
    headers.set('x-forwarded-proto', 'https');

    // Make the proxied request with exact body pass-through
    const proxyStartTime = Date.now();

    // Get request body for all methods that can have a body
    let body = null;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.req.method)) {
      // Use the raw body stream for exact pass-through
      body = c.req.raw.body;
    }

    const response = await fetch(proxyUrl, {
      method: c.req.method,
      headers,
      body,
      // Don't follow redirects automatically - we want to handle them manually
      // so we can rewrite Location headers appropriately
      redirect: 'manual',
    });
    const proxyEndTime = Date.now();

    logEvent(c, 'PROXY_RESPONSE', {
      hostname,
      subdomainHash,
      proxyUrl,
      status: response.status,
      statusText: response.statusText,
      proxyTime: proxyEndTime - proxyStartTime,
      contentType: response.headers.get('content-type'),
    });

    // Create a new response with the proxied content
    const responseHeaders = new Headers();

    // Copy ALL response headers verbatim - no filtering or overrides
    response.headers.forEach((value, key) => {
      responseHeaders.set(key, value);
    });

    // Special handling for redirects (3xx status codes)
    if (response.status >= 300 && response.status < 400) {
      const locationHeader = response.headers.get('location');
      if (locationHeader) {
        logEvent(c, 'REDIRECT_DETECTED', {
          hostname,
          subdomainHash,
          originalLocation: locationHeader,
          status: response.status,
        });

        // For OAuth flows and external redirects, we want the client to be redirected
        // to the actual destination, not through our proxy

        // Check if this is an external redirect (different domain than our tunnel)
        const locationUrl = new URL(locationHeader, proxyUrl);
        const tunnelHost = new URL(proxyUrl).host;

        if (locationUrl.host !== tunnelHost) {
          // This is an external redirect (likely OAuth) - pass through as-is
          logEvent(c, 'EXTERNAL_REDIRECT_PASSTHROUGH', {
            hostname,
            subdomainHash,
            locationUrl: locationUrl.toString(),
            tunnelHost,
          });
        } else {
          // This is an internal redirect - rewrite to use subdomain
          const rewrittenLocation = locationHeader.replace(
            new URL(proxyUrl).origin,
            `https://${hostname}`
          );
          responseHeaders.set('location', rewrittenLocation);

          logEvent(c, 'INTERNAL_REDIRECT_REWRITTEN', {
            hostname,
            subdomainHash,
            originalLocation: locationHeader,
            rewrittenLocation,
          });
        }
      }
    }

    logEvent(c, 'REQUEST_COMPLETE', {
      hostname,
      subdomainHash,
      status: response.status,
      responseTime: Date.now() - startTime,
      proxyTime: proxyEndTime - proxyStartTime,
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
      responseTime: Date.now() - startTime,
    });
    console.error('[SubdomainProxy] Lookup error:', error);
    return c.json(
      {
        error: 'Failed to verify subdomain',
        subdomainHash,
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// Remove OPTIONS handler - let it be proxied like any other request for exact pass-through

// 404 handler
app.notFound(c => {
  return c.json(
    {
      error: 'Not found',
      path: c.req.path,
      method: c.req.method,
    },
    404
  );
});

// Error handler
app.onError((err, c) => {
  console.error('[SubdomainProxy] Hono error:', err);
  return c.json(
    {
      error: 'Internal Server Error',
      message: err.message,
    },
    500
  );
});

export default app;
