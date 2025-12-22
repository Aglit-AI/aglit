import { describe, expect, it } from '@jest/globals';
import app from '../public-api-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

const createEnv = () => ({
  USER_REGISTRY: createInMemoryKV(),
  SUBDOMAIN_REGISTRY: createInMemoryKV(),
  SUBSCRIPTION_REGISTRY: createInMemoryKV(),
  ENVIRONMENT: 'test',
  GOOGLE_CLIENT_ID: 'client',
  GOOGLE_CLIENT_SECRET: 'secret',
  CLOUDFLARE_ACCOUNT_ID: 'account',
  CLOUDFLARE_API_TOKEN: 'token',
  STRIPE_SECRET_KEY: 'sk_test',
  STRIPE_PRO_PRICE_ID: 'price_pro',
  STRIPE_BUSINESS_PRICE_ID: 'price_business',
  STRIPE_ENTERPRISE_PRICE_ID: 'price_enterprise',
  STRIPE_WEBHOOK_SECRET: 'whsec_test',
  DOMAIN_NAME: 'example.aglit.ai',
});

describe('Public API worker security and CORS', () => {
  it('adds security headers on health responses', async () => {
    const response = await app.request('/health', { method: 'GET' }, createEnv());

    expect(response.status).toBe(200);
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Strict-Transport-Security')).toBe(
      'max-age=31536000; includeSubDomains; preload'
    );
  });

  it('returns CORS headers for allowed preflight origins', async () => {
    const origin = 'http://localhost:5173';
    const response = await app.request(
      '/health',
      {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'GET',
        },
      },
      createEnv()
    );

    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(response.headers.get('Access-Control-Allow-Methods')).toContain('GET');
    expect(response.headers.get('Access-Control-Allow-Credentials')).toBe('true');
  });

  it('omits CORS headers for disallowed origins', async () => {
    const response = await app.request(
      '/health',
      {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://evil.example.com',
          'Access-Control-Request-Method': 'GET',
        },
      },
      createEnv()
    );

    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('keeps security headers on 404 responses', async () => {
    const response = await app.request('/missing', { method: 'GET' }, createEnv());

    expect(response.status).toBe(404);
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'self'");
  });
});
