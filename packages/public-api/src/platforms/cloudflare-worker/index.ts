/**
 * Cloudflare Worker Implementation
 *
 * Main entry point for the subdomain verification service
 * running on Cloudflare Workers with KV storage
 */

import { SubdomainManagementService } from '../../core/services/subdomain-management-service';
import { createCloudflareKVStorage } from '../../storage/cloudflare-kv.storage';
import {
  SubdomainRegistrationRequest,
  SubdomainUnregistrationRequest,
  SubdomainRegistration
} from '../../core/models';

// Cloudflare Workers types
declare global {
  interface KVNamespace {
    get(key: string, type?: 'text' | 'json' | 'arrayBuffer' | 'stream'): Promise<any>;
    put(key: string, value: any, options?: { expirationTtl?: number }): Promise<void>;
    delete(key: string): Promise<void>;
    list(options?: any): Promise<any>;
  }

  interface ExecutionContext {
    waitUntil(promise: Promise<any>): void;
    passThroughOnException(): void;
  }
}

export interface Env {
  // KV namespace binding (configured in wrangler.toml)
  SUBDOMAIN_REGISTRY: KVNamespace;

  // Optional environment variables
  DEBUG?: string;
  RATE_LIMIT_WINDOW_MINUTES?: string;
  MAX_REQUESTS_PER_WINDOW?: string;
}

/**
 * Get CORS headers for API responses based on request origin
 */
function getCORSHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin');
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, mcp-protocol-version, Mcp-Session-Id',
    'Access-Control-Max-Age': '86400',
  };
}

/**
 * Handle CORS preflight requests
 */
function handleCORS(request: Request): Response | null {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: getCORSHeaders(request)
    });
  }
  return null;
}

/**
 * Create JSON response with CORS headers
 */
function jsonResponse(data: any, status: number = 200, request?: Request): Response {
  const corsHeaders = request ? getCORSHeaders(request) : { 'Access-Control-Allow-Origin': '*' };
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...corsHeaders
  };

  // Add no-cache headers for error responses to prevent caching of failures
  if (status >= 400) {
    headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
    headers['Pragma'] = 'no-cache';
    headers['Expires'] = '0';
  }

  return new Response(JSON.stringify(data), {
    status,
    headers
  });
}

/**
 * Parse JSON from request body safely
 */
async function parseJSON(request: Request): Promise<any> {
  try {
    return await request.json();
  } catch (error) {
    throw new Error('Invalid JSON in request body');
  }
}

/**
 * Validate TryCloudflare URL format
 */
// TryCloudflare URL validation function removed - accepting any *.trycloudflare.com format

/**
 * Main Cloudflare Worker fetch handler
 */
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      // Initialize storage and service
      const storage = createCloudflareKVStorage(env, 'SUBDOMAIN_REGISTRY');
      const managementService = new SubdomainManagementService(storage, {
        rateLimitWindowMinutes: env.RATE_LIMIT_WINDOW_MINUTES ? parseInt(env.RATE_LIMIT_WINDOW_MINUTES) : 15,
        maxRequestsPerWindow: env.MAX_REQUESTS_PER_WINDOW ? parseInt(env.MAX_REQUESTS_PER_WINDOW) : 100,
        debug: env.DEBUG === 'true'
      });

      const url = new URL(request.url);
      const path = url.pathname;
      const method = request.method;
      const hostname = url.hostname.toLowerCase();

      // Attempt to proxy hashed aglit.ai subdomains to their registered TryCloudflare tunnels
      if (hostname.endsWith('.aglit.ai')) {
        const subdomain = hostname.substring(0, hostname.length - '.aglit.ai'.length);
        const isLikelyRegistration = /^[a-z0-9-]{8,}$/i.test(subdomain);

        if (isLikelyRegistration) {
          const registration = await storage.get<SubdomainRegistration>(`subdomain:${subdomain}`);

          if (registration?.mcpServerInfo?.trycloudflareUrl) {
            const targetHost = registration.mcpServerInfo.trycloudflareUrl.replace(/^https?:\/\//i, '');

            if (targetHost) {
              // Retry logic for trycloudflare.com proxy failures
              const maxRetries = 3;
              const retryDelays = [500, 1000, 2000]; // Progressive backoff in ms

              for (let attempt = 0; attempt < maxRetries; attempt++) {
                try {
                  const upstreamUrl = new URL(request.url);
                  upstreamUrl.hostname = targetHost;
                  upstreamUrl.protocol = 'https:';
                  upstreamUrl.port = '';

                  // Create headers preserving the original stable subdomain
                  const headers = new Headers(request.headers);
                  headers.set('X-Forwarded-Host', hostname);
                  headers.set('X-Original-Host', hostname);
                  headers.set('X-Forwarded-Proto', upstreamUrl.protocol.slice(0, -1));
                  headers.set('Referer', request.url);

                  const proxiedRequest = new Request(upstreamUrl.toString(), {
                    method: request.method,
                    headers: headers,
                    body: request.body
                  });
                  const upstreamResponse = await fetch(proxiedRequest, {
                    redirect: 'manual',
                    signal: AbortSignal.timeout(10000) // 10 second timeout
                  });

                  // Check if response indicates tunnel is not ready
                  if (upstreamResponse.status === 530 ||
                      upstreamResponse.status === 502 ||
                      upstreamResponse.status === 503) {
                    throw new Error(`Upstream returned ${upstreamResponse.status}: tunnel not ready`);
                  }

                  const responseHeaders = new Headers(upstreamResponse.headers);
                  const corsHeaders = getCORSHeaders(request);
                  Object.entries(corsHeaders).forEach(([key, value]) => {
                    responseHeaders.set(key, value);
                  });

                  return new Response(upstreamResponse.body, {
                    status: upstreamResponse.status,
                    statusText: upstreamResponse.statusText,
                    headers: responseHeaders
                  });
                } catch (error) {
                  const isLastAttempt = attempt === maxRetries - 1;
                  console.error(`Proxy attempt ${attempt + 1}/${maxRetries} failed for subdomain:`, subdomain, error);

                  if (isLastAttempt) {
                    // Final attempt failed, return error
                    return jsonResponse({
                      error: 'ProxyFailure',
                      message: error instanceof Error ? error.message : 'Unknown proxy error',
                      attempts: maxRetries,
                      suggestion: 'Tunnel may be starting up, please retry in a few seconds'
                    }, 502, request);
                  }

                  // Wait before retrying
                  await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
                }
              }
            }
          }
        }
      }


      // Health check endpoint
      if (path === '/health' && method === 'GET') {
        const isHealthy = await storage.health();
        return jsonResponse({
          status: 'ok',
          healthy: isHealthy,
          timestamp: new Date().toISOString(),
          version: '1.0.0'
        }, 200, request);
      }

      // API routes
      if (path.startsWith('/api/subdomains')) {
        const subPath = path.replace('/api/subdomains', '');

        switch (subPath) {
          case '/register':
            if (method === 'POST') {
              const request_data = await parseJSON(request) as SubdomainRegistrationRequest;

              // Note: TryCloudflare URL validation removed - accepting any format
              // TryCloudflare generates various formats (e.g., pit-communication-rider-peterson.trycloudflare.com)

              const result = await managementService.register(request_data);
              return jsonResponse(result, result.success ? 200 : 400, request);
            }
            break;


          case '/revoke':
            if (method === 'POST') {
              const { subdomainHash } = await parseJSON(request);
              if (!subdomainHash) {
                return jsonResponse({ success: false, error: 'Missing subdomainHash' }, 400, request);
              }
              const result = await managementService.revoke(subdomainHash);
              return jsonResponse(result, result.success ? 200 : 400, request);
            }
            break;

          case '/unregister':
            if (method === 'POST') {
              const request_data = await parseJSON(request) as SubdomainUnregistrationRequest;
              const result = await managementService.unregister(request_data);
              return jsonResponse(result, result.success ? 200 : 400, request);
            }
            break;

          default:
            // No other endpoints supported
        }
      }

      // API documentation endpoint
      if ((path === '/api/subdomains' || path === '/api/subdomains/') && method === 'GET') {
        return jsonResponse({
          name: 'Subdomain Verifier API',
          version: '1.0.0',
          description: 'Cryptographic subdomain verification service',
          endpoints: {
            'POST /api/subdomains/register': 'Register a new subdomain with immediate verification',
            'POST /api/subdomains/revoke': 'Revoke a subdomain',
            'DELETE /api/subdomains/unregister': 'Unregister a subdomain with RSA signature verification',
            'GET /health': 'Service health check'
          }
        }, 200, request);
      }

      // 404 for unknown routes
      return jsonResponse({
        error: 'Not found',
        path,
        method
      }, 404, request);

    } catch (error) {
      console.error('Worker error:', error);
      return jsonResponse({
        error: 'Internal server error',
        message: error instanceof Error ? error.message : 'Unknown error'
      }, 500, request);
    }
  }
};
