import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { SubdomainRegistration } from '@aglit-ai/types';
import app from '../subdomain-proxy-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

const createEnv = () => ({
  SUBDOMAIN_REGISTRY: createInMemoryKV(),
  ENVIRONMENT: 'test',
  CLOUDFLARE_API_TOKEN: 'token',
  CLOUDFLARE_ACCOUNT_ID: 'account',
  SUBDOMAIN_ANALYTICS: { writeDataPoint: jest.fn() },
});

const createRegistration = (overrides: Partial<SubdomainRegistration> = {}): SubdomainRegistration => ({
  subdomainHash: 'agent123',
  publicKey: '-----BEGIN PUBLIC KEY-----\nKEY\n-----END PUBLIC KEY-----',
  publicKeyFingerprint: 'fingerprint',
  allowedAgents: [],
  registeredAt: new Date().toISOString(),
  lastVerified: new Date().toISOString(),
  accessCount: 0,
  status: 'active',
  verificationMethod: 'rsa-sha256',
  mcpServerInfo: {
    localPort: 8081,
    tunnelUrl: 'https://tunnel.example',
    tunnelStartedAt: new Date().toISOString(),
    lastHeartbeat: new Date().toISOString(),
    tunnelStatus: 'active',
  },
  ...overrides,
});

describe('Subdomain proxy worker', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('rejects invalid domains', async () => {
    const response = await app.request('https://example.com/', { method: 'GET' }, createEnv());

    expect(response.status).toBe(400);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('Invalid domain');
  });

  it('returns 404 when subdomain registration is missing', async () => {
    const response = await app.request('https://missing.aglit.ai/', { method: 'GET' }, createEnv());

    expect(response.status).toBe(404);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('Subdomain not found');
  });

  it('returns 404 when subdomain is not active', async () => {
    const env = createEnv();
    await env.SUBDOMAIN_REGISTRY.put(
      'agent123',
      JSON.stringify(createRegistration({ status: 'pending' }))
    );

    const response = await app.request('https://agent123.aglit.ai/', { method: 'GET' }, env);

    expect(response.status).toBe(404);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('Subdomain not active');
  });

  it('returns 503 when no tunnel URL is registered', async () => {
    const env = createEnv();
    await env.SUBDOMAIN_REGISTRY.put(
      'agent123',
      JSON.stringify(createRegistration({ mcpServerInfo: undefined }))
    );

    const response = await app.request('https://agent123.aglit.ai/', { method: 'GET' }, env);

    expect(response.status).toBe(503);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('No tunnel URL available');
  });

  it('proxies requests to the registered tunnel and preserves headers', async () => {
    const env = createEnv();
    await env.SUBDOMAIN_REGISTRY.put('agent123', JSON.stringify(createRegistration()));

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      })
    );

    const response = await app.request(
      'https://agent123.aglit.ai/api/ping?foo=1',
      {
        method: 'GET',
        headers: {
          'x-custom': 'value',
          'cf-ray': 'skip',
          'user-agent': 'jest-test',
        },
      },
      env
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [proxyUrl, init] = fetchSpy.mock.calls[0] ?? [];
    expect(proxyUrl).toBe('https://tunnel.example/api/ping?foo=1');
    const headers = init?.headers as Headers;
    expect(headers.get('x-custom')).toBe('value');
    expect(headers.get('cf-ray')).toBeNull();
    expect(headers.get('host')).toBe('tunnel.example');
    expect(headers.get('x-forwarded-host')).toBe('agent123.aglit.ai');
    expect(headers.get('x-forwarded-proto')).toBe('https');

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
  });

  it('rewrites internal redirects to the subdomain hostname', async () => {
    const env = createEnv();
    await env.SUBDOMAIN_REGISTRY.put('agent123', JSON.stringify(createRegistration()));

    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: 'https://tunnel.example/login' },
      })
    );

    const response = await app.request('https://agent123.aglit.ai/login', { method: 'GET' }, env);

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://agent123.aglit.ai/login');
  });

  it('keeps external redirects unchanged', async () => {
    const env = createEnv();
    await env.SUBDOMAIN_REGISTRY.put('agent123', JSON.stringify(createRegistration()));

    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: 'https://accounts.example.com/continue' },
      })
    );

    const response = await app.request('https://agent123.aglit.ai/auth', { method: 'GET' }, env);

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://accounts.example.com/continue');
  });
});
