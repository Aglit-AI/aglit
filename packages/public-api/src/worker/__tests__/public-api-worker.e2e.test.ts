import { describe, expect, it, jest } from '@jest/globals';
import app from '../public-api-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

const createEnv = () => ({
  USER_REGISTRY: createInMemoryKV(),
  SUBDOMAIN_REGISTRY: createInMemoryKV(),
  SUBSCRIPTION_REGISTRY: createInMemoryKV(),
  DEMO_REQUESTS: createInMemoryKV(),
  ENVIRONMENT: 'test',
  GOOGLE_CLIENT_ID: 'client',
  GOOGLE_CLIENT_SECRET: 'secret',
  CLOUDFLARE_ACCOUNT_ID: 'account',
  STRIPE_SECRET_KEY: 'sk_test',
  STRIPE_PRO_PRICE_ID: 'price_pro',
  STRIPE_BUSINESS_PRICE_ID: 'price_business',
  STRIPE_ENTERPRISE_PRICE_ID: 'price_enterprise',
  STRIPE_WEBHOOK_SECRET: 'whsec_test',
  DOMAIN_NAME: 'example.aglit.ai',
});

describe('Public API worker security and CORS', () => {
  it('serves the remote access page at the production app root without a vanity login hint', async () => {
    const env = {
      ...createEnv(),
      ENVIRONMENT: 'production',
      ASSETS: {
        fetch: jest.fn(async () => {
          return new Response(
            '<!doctype html><html><head></head><body>workspace-page</body></html>',
            {
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            }
          );
        }),
      },
    };

    const response = await app.request('https://app.aglit.ai/', { method: 'GET' }, env);

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('text/html');
    const body = await response.text();
    expect(body).toContain('workspace-page');
    expect(body).toContain('window.__AGLIT_PUBLIC_LOGIN_HINT__ = null');
    expect(body).not.toContain('allen@aglit.ai');
    expect(body).not.toContain('*@aglit.ai');
    expect(env.ASSETS.fetch).toHaveBeenCalledTimes(1);
  });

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

  it('stores demo requests by normalized email', async () => {
    const env = createEnv();
    const response = await app.request(
      '/api/demo-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: ' Demo.User@Example.COM ',
          maxAnnualCommitUsd: 25000,
          computerCount: 50,
        }),
      },
      env
    );

    expect(response.status).toBe(201);
    const payload = (await response.json()) as { ok: boolean; email: string; requestedAt: string };
    expect(payload.ok).toBe(true);
    expect(payload.email).toBe('demo.user@example.com');
    expect(payload.requestedAt).toBeTruthy();

    const record = (await env.DEMO_REQUESTS.get('demo-request:demo.user@example.com', 'json')) as {
      email: string;
      requestCount: number;
      firstRequestedAt: string;
      lastRequestedAt: string;
      maxAnnualCommitUsd?: number;
      computerCount?: number;
    } | null;
    expect(record?.email).toBe('demo.user@example.com');
    expect(record?.requestCount).toBe(1);
    expect(record?.firstRequestedAt).toBeTruthy();
    expect(record?.lastRequestedAt).toBeTruthy();
    expect(record?.maxAnnualCommitUsd).toBe(25000);
    expect(record?.computerCount).toBe(50);
  });

  it('rejects invalid demo request emails', async () => {
    const response = await app.request(
      '/api/demo-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'not-an-email' }),
      },
      createEnv()
    );

    expect(response.status).toBe(400);
    const payload = (await response.json()) as { message: string };
    expect(payload.message).toContain('valid email');
  });

  it('rejects invalid demo request qualifiers', async () => {
    const response = await app.request(
      '/api/demo-requests',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'demo.user@example.com',
          maxAnnualCommitUsd: 0,
          computerCount: 'abc',
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(400);
    const payload = (await response.json()) as { message: string };
    expect(payload.message).toContain('maxAnnualCommitUsd');
  });

  it('does not expose a public email send route', async () => {
    const response = await app.request('/api/emails/send', { method: 'POST' }, createEnv());
    expect(response.status).toBe(404);
  });

  it('does not expose an internal email send route', async () => {
    const response = await app.request('/api/internal/email/send', { method: 'POST' }, createEnv());
    expect(response.status).toBe(404);
  });
});
