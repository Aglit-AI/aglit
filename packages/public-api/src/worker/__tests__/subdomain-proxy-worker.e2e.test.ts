import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { SubdomainRegistration } from '@aglit-ai/types';
import app from '../subdomain-proxy-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

const createEnv = () => ({
  SUBDOMAIN_REGISTRY: createInMemoryKV(),
  ENVIRONMENT: 'production',
  CLOUDFLARE_ACCOUNT_ID: 'account',
  SUBDOMAIN_ANALYTICS: { writeDataPoint: jest.fn() },
  PUBLIC_API: { fetch: jest.fn() },
});

const createRegistration = (
  overrides: Partial<SubdomainRegistration> = {}
): SubdomainRegistration => ({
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
    const response = await app.request(
      'https://missing.aglit.ai/demo.txt',
      { method: 'GET' },
      createEnv()
    );

    expect(response.status).toBe(404);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('Subdomain not found');
  });

  it('requires device id on aglit.ai root requests', async () => {
    const response = await app.request('https://aglit.ai/', { method: 'GET' }, createEnv());

    expect(response.status).toBe(400);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('Missing demo device id');
  });

  it('returns 404 when subdomain is not active', async () => {
    const env = createEnv();
    await env.SUBDOMAIN_REGISTRY.put(
      'agent123',
      JSON.stringify(createRegistration({ status: 'pending' }))
    );

    const response = await app.request(
      'https://agent123.aglit.ai/demo.txt',
      { method: 'GET' },
      env
    );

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

    const response = await app.request(
      'https://agent123.aglit.ai/demo.txt',
      { method: 'GET' },
      env
    );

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
      'https://agent123.aglit.ai/demo.txt?foo=1',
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
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect(typeof request === 'string' || request instanceof Request).toBe(true);
    const requestUrl = typeof request === 'string' ? request : (request as Request).url;
    expect(requestUrl).toBe('https://tunnel.example/demo.txt?foo=1');
    const headers =
      typeof request === 'string'
        ? (fetchSpy.mock.calls[0]?.[1]?.headers as Headers)
        : (request as Request).headers;
    expect(headers.get('x-custom')).toBe('value');
    expect(headers.get('cf-ray')).toBeNull();
    expect(headers.get('host')).toBe('tunnel.example');
    expect(headers.get('x-forwarded-host')).toBe('agent123.aglit.ai');
    expect(headers.get('x-forwarded-proto')).toBe('https');

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
  });

  it('proxies aglit.ai requests when deviceId query is provided', async () => {
    const env = createEnv();
    await env.SUBDOMAIN_REGISTRY.put('agent123', JSON.stringify(createRegistration()));

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      })
    );

    const response = await app.request(
      'https://aglit.ai/remote-access/public?deviceId=agent123&workspaceId=aglref_123',
      {
        method: 'GET',
      },
      env
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect(request).toBeInstanceOf(Request);
    expect((request as Request).url).toBe(
      'https://app.aglit.ai/remote-access/public?deviceId=agent123&workspaceId=aglref_123'
    );
    const headers = (request as Request).headers;
    expect(headers.get('x-forwarded-host')).toBe('aglit.ai');
    expect(headers.get('host')).toBeNull();
    expect(response.status).toBe(200);
  });

  it('routes workspace vanity page requests through the public api worker', async () => {
    const env = createEnv();
    (env.PUBLIC_API.fetch as jest.Mock).mockResolvedValue(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }) as never
    );

    const response = await app.request(
      'https://meridian.aglit.ai/workspaces/aglref_workspace_123?workspaceId=aglref_workspace_123&sessionId=session_123',
      {
        method: 'GET',
      },
      env
    );

    expect((env.PUBLIC_API.fetch as jest.Mock).mock.calls).toHaveLength(1);
    const [request] = (env.PUBLIC_API.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(request).toBeInstanceOf(Request);
    expect((request as Request).url).toBe(
      'https://meridian.aglit.ai/remote-access/workspaces?workspaceId=aglref_workspace_123&sessionId=session_123'
    );
    expect((request as Request).headers.get('x-forwarded-host')).toBe('meridian.aglit.ai');
    expect(response.status).toBe(200);
  });

  it('keeps workspace runtime api requests on the public api worker', async () => {
    const env = createEnv();
    (env.PUBLIC_API.fetch as jest.Mock).mockResolvedValue(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }) as never
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('unexpected', {
        status: 500,
      })
    );

    const response = await app.request(
      'https://aglit.aglit.ai/remote-access/workspaces/api/chats/auth?workspaceId=aglref_workspace_123',
      {
        method: 'GET',
      },
      env
    );

    expect(env.PUBLIC_API.fetch).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
  });

  it('routes aglit.ai requests using referer device id fallback', async () => {
    const env = createEnv();
    await env.SUBDOMAIN_REGISTRY.put('agent123', JSON.stringify(createRegistration()));

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      })
    );

    const response = await app.request(
      'https://aglit.ai/assets/index.js',
      {
        method: 'GET',
        headers: {
          referer: 'https://aglit.ai/remote-access/public?deviceId=agent123',
        },
      },
      env
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect(typeof request === 'string' || request instanceof Request).toBe(true);
    const requestUrl = typeof request === 'string' ? request : (request as Request).url;
    expect(requestUrl).toBe('https://tunnel.example/assets/index.js');
    expect(response.status).toBe(200);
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

  it('adds deviceId query when rewriting internal redirects on aglit.ai', async () => {
    const env = createEnv();
    await env.SUBDOMAIN_REGISTRY.put('agent123', JSON.stringify(createRegistration()));

    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: 'https://tunnel.example/login' },
      })
    );

    const response = await app.request(
      'https://aglit.ai/settings?deviceId=agent123',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://aglit.ai/login?deviceId=agent123');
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

  it('keeps vanity workspace root redirects on the vanity host', async () => {
    const env = createEnv();
    const response = await app.request(
      'https://anthropic.aglit.ai/?workspaceId=aglref_workspace123&deviceId=device123',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(
      'https://anthropic.aglit.ai/workspaces?workspaceId=aglref_workspace123&deviceId=device123'
    );
  });

  it('routes workspace subdomain remote user auth through the local workspace runtime in dev', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'development';

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    const response = await app.request(
      'http://anthropic.localhost:8788/remote-access/user/api/chats/auth?workspaceId=aglref_workspace123&deviceId=device123',
      {
        method: 'GET',
      },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect(request).toBeInstanceOf(Request);
    expect((request as Request).url).toBe(
      'http://localhost:49218/remote-access/user/api/chats/auth?workspaceId=aglref_workspace123&deviceId=device123'
    );
  });

  it('prefers the internal proxy target host over a polluted x-forwarded-host header', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'development';

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    const response = await app.request(
      'https://discussed-mixer-nascar-sort.trycloudflare.com/remote-access/workspaces/api/chats/auth?workspaceId=aglref_workspace123&deviceId=device123',
      {
        method: 'GET',
        headers: {
          'x-forwarded-host': 'aglit.ai',
          'x-aglit-proxy-target-host': 'anthropic.localhost:8788',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect(request).toBeInstanceOf(Request);
    expect((request as Request).url).toBe(
      'http://localhost:8787/remote-access/workspaces/api/chats/auth?workspaceId=aglref_workspace123&deviceId=device123'
    );
  });

  it('routes workspace subdomain company role reads through the local public api in dev', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'development';

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ roles: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    const response = await app.request(
      'http://anthropic.localhost:8788/api/companies/me/roles',
      {
        method: 'GET',
      },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect(request).toBeInstanceOf(Request);
    expect((request as Request).url).toBe('http://localhost:8787/api/companies/me/roles');
  });

  it('routes workspace vanity entry requests through the public api worker in production', async () => {
    const env = createEnv();
    const publicApiFetch = env.PUBLIC_API.fetch as jest.Mock;
    publicApiFetch.mockResolvedValue(
      new Response('<!DOCTYPE html><title>workspace</title>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }) as never
    );

    const response = await app.request(
      'https://xai.aglit.ai/remote-access/workspaces?workspaceId=aglref_workspace123&deviceId=device123',
      {
        method: 'GET',
      },
      env
    );

    expect(response.status).toBe(200);
    expect(publicApiFetch).toHaveBeenCalledTimes(1);
    const [request] = publicApiFetch.mock.calls[0] ?? [];
    expect(request).toBeInstanceOf(Request);
    expect((request as Request).url).toBe(
      'https://xai.aglit.ai/remote-access/workspaces?workspaceId=aglref_workspace123&deviceId=device123'
    );
    expect((request as Request).headers.get('x-forwarded-host')).toBe('xai.aglit.ai');
    expect((request as Request).headers.get('x-original-host')).toBe('xai.aglit.ai');
  });

  it('normalizes /workspaces/:id vanity URLs onto the workspace runtime entry path', async () => {
    const env = createEnv();
    const publicApiFetch = env.PUBLIC_API.fetch as jest.Mock;
    publicApiFetch.mockResolvedValue(
      new Response('<!DOCTYPE html><title>workspace</title>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }) as never
    );

    const response = await app.request(
      'https://xai.aglit.ai/workspaces/aglref_workspace123?deviceId=device123',
      {
        method: 'GET',
      },
      env
    );

    expect(response.status).toBe(200);
    expect(publicApiFetch).toHaveBeenCalledTimes(1);
    const [request] = publicApiFetch.mock.calls[0] ?? [];
    expect(request).toBeInstanceOf(Request);
    expect((request as Request).url).toBe(
      'https://xai.aglit.ai/remote-access/workspaces?deviceId=device123&workspaceId=aglref_workspace123'
    );
  });

  it('normalizes canonical /devices/:deviceId/workspaces/:workspaceId vanity URLs onto the workspace runtime entry path', async () => {
    const env = createEnv();
    const publicApiFetch = env.PUBLIC_API.fetch as jest.Mock;
    publicApiFetch.mockResolvedValue(
      new Response('<!DOCTYPE html><title>workspace</title>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }) as never
    );

    const response = await app.request(
      'https://xai.aglit.ai/devices/device123/workspaces/aglref_workspace123?surface=new-chat',
      {
        method: 'GET',
      },
      env
    );

    expect(response.status).toBe(200);
    expect(publicApiFetch).toHaveBeenCalledTimes(1);
    const [request] = publicApiFetch.mock.calls[0] ?? [];
    expect(request).toBeInstanceOf(Request);
    expect((request as Request).url).toBe(
      'https://xai.aglit.ai/remote-access/workspaces?surface=new-chat&workspaceId=aglref_workspace123&deviceId=device123'
    );
  });

  it('proxies vanity root helper assets to the app host in production', async () => {
    const env = createEnv();

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('bridge-ok', {
        status: 200,
        headers: { 'content-type': 'application/javascript' },
      })
    );

    const response = await app.request(
      'https://xai.aglit.ai/oauth-callback-bridge.js',
      {
        method: 'GET',
      },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect(request).toBeInstanceOf(Request);
    expect((request as Request).url).toBe('https://app.aglit.ai/oauth-callback-bridge.js');
    expect((request as Request).headers.get('x-forwarded-host')).toBe('xai.aglit.ai');
    expect((request as Request).headers.get('x-original-host')).toBe('xai.aglit.ai');
  });

  it('proxies workspace vanity shell assets directly to the app host in production', async () => {
    const env = createEnv();

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('asset-ok', {
        status: 200,
        headers: { 'content-type': 'application/javascript' },
      })
    );

    const response = await app.request(
      'https://meridian.aglit.ai/assets/app-123.js',
      {
        method: 'GET',
      },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect(request).toBeInstanceOf(Request);
    expect((request as Request).url).toBe('https://app.aglit.ai/assets/app-123.js');
    expect((request as Request).headers.get('x-forwarded-host')).toBe('meridian.aglit.ai');
    expect((request as Request).headers.get('x-original-host')).toBe('meridian.aglit.ai');
  });
});
