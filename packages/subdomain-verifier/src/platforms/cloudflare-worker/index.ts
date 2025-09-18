/**
 * Cloudflare Worker Implementation
 *
 * Main entry point for the subdomain verification service
 * running on Cloudflare Workers with KV storage
 */

import { VerificationService } from '../../core/services/verification.service';
import { createCloudflareKVStorage } from '../../storage/cloudflare-kv.storage';
import {
  SubdomainRegistrationRequest,
  ChallengeRequest,
  SignatureVerificationRequest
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
  SUBDOMAIN_VERIFIER_KV: KVNamespace;

  // Optional environment variables
  DEBUG?: string;
  CHALLENGE_EXPIRY_MINUTES?: string;
  RATE_LIMIT_WINDOW_MINUTES?: string;
  MAX_REQUESTS_PER_WINDOW?: string;
}

/**
 * CORS headers for API responses
 */
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};

/**
 * Handle CORS preflight requests
 */
function handleCORS(request: Request): Response | null {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: CORS_HEADERS
    });
  }
  return null;
}

/**
 * Create JSON response with CORS headers
 */
function jsonResponse(data: any, status: number = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...CORS_HEADERS
    }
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
 * Main Cloudflare Worker fetch handler
 */
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      // Handle CORS preflight
      const corsResponse = handleCORS(request);
      if (corsResponse) {
        return corsResponse;
      }

      // Initialize storage and service
      const storage = createCloudflareKVStorage(env, 'SUBDOMAIN_VERIFIER_KV');
      const verificationService = new VerificationService(storage, {
        challengeExpiryMinutes: env.CHALLENGE_EXPIRY_MINUTES ? parseInt(env.CHALLENGE_EXPIRY_MINUTES) : 5,
        rateLimitWindowMinutes: env.RATE_LIMIT_WINDOW_MINUTES ? parseInt(env.RATE_LIMIT_WINDOW_MINUTES) : 15,
        maxRequestsPerWindow: env.MAX_REQUESTS_PER_WINDOW ? parseInt(env.MAX_REQUESTS_PER_WINDOW) : 100,
        debug: env.DEBUG === 'true'
      });

      const url = new URL(request.url);
      const path = url.pathname;
      const method = request.method;

      // Health check endpoint
      if (path === '/health' && method === 'GET') {
        const isHealthy = await storage.health();
        return jsonResponse({
          status: 'ok',
          healthy: isHealthy,
          timestamp: new Date().toISOString(),
          version: '1.0.0'
        });
      }

      // API v1 routes
      if (path.startsWith('/api/v1/subdomain')) {
        const subPath = path.replace('/api/v1/subdomain', '');

        switch (subPath) {
          case '/register':
            if (method === 'POST') {
              const request_data = await parseJSON(request) as SubdomainRegistrationRequest;
              const result = await verificationService.register(request_data);
              return jsonResponse(result, result.success ? 200 : 400);
            }
            break;

          case '/verify':
            if (method === 'POST') {
              const request_data = await parseJSON(request) as SignatureVerificationRequest;
              const result = await verificationService.verifySignature(request_data);
              return jsonResponse(result, result.verified ? 200 : 400);
            }
            break;

          case '/challenge':
            if (method === 'POST') {
              const request_data = await parseJSON(request) as ChallengeRequest;
              const result = await verificationService.createChallenge(request_data);
              return jsonResponse(result, result.success ? 200 : 400);
            }
            break;

          case '/revoke':
            if (method === 'POST') {
              const { subdomainHash, userId } = await parseJSON(request);
              if (!subdomainHash || !userId) {
                return jsonResponse({ success: false, error: 'Missing subdomainHash or userId' }, 400);
              }
              const result = await verificationService.revoke(subdomainHash, userId);
              return jsonResponse(result, result.success ? 200 : 400);
            }
            break;

          default:
            // Handle status requests: /status/:subdomainHash
            if (subPath.startsWith('/status/') && method === 'GET') {
              const subdomainHash = subPath.replace('/status/', '');
              if (!subdomainHash) {
                return jsonResponse({ error: 'Missing subdomain hash' }, 400);
              }
              const result = await verificationService.getStatus(subdomainHash);
              return jsonResponse(result);
            }
        }
      }

      // API documentation endpoint
      if (path === '/api/v1' || path === '/api/v1/' && method === 'GET') {
        return jsonResponse({
          name: 'Subdomain Verifier API',
          version: '1.0.0',
          description: 'Cryptographic subdomain verification service',
          endpoints: {
            'POST /api/v1/subdomain/register': 'Register a new subdomain',
            'POST /api/v1/subdomain/challenge': 'Create verification challenge',
            'POST /api/v1/subdomain/verify': 'Verify cryptographic signature',
            'POST /api/v1/subdomain/revoke': 'Revoke a subdomain',
            'GET /api/v1/subdomain/status/:hash': 'Get subdomain status',
            'GET /health': 'Service health check'
          }
        });
      }

      // 404 for unknown routes
      return jsonResponse({
        error: 'Not found',
        path,
        method
      }, 404);

    } catch (error) {
      console.error('Worker error:', error);
      return jsonResponse({
        error: 'Internal server error',
        message: error instanceof Error ? error.message : 'Unknown error'
      }, 500);
    }
  }
};