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
  subdomainHash: 'device123',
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

describe('subdomain proxy worker', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('routes canonical device workspace pages through the public api worker', async () => {
    const env = createEnv();
    (env.PUBLIC_API.fetch as jest.Mock).mockResolvedValue(
      new Response('<!DOCTYPE html><title>workspace</title>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }) as never
    );

    const response = await app.request(
      'https://xai.aglit.ai/devices/device123/workspaces/aglref_workspace123/chats?surface=new-chat',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(env.PUBLIC_API.fetch).toHaveBeenCalledTimes(1);
    const [request] = (env.PUBLIC_API.fetch as jest.Mock).mock.calls[0] ?? [];
    expect((request as Request).url).toBe(
      'https://xai.aglit.ai/devices/device123/workspaces/aglref_workspace123/chats?surface=new-chat&workspaceId=aglref_workspace123&deviceId=device123'
    );
  });

  it('keeps canonical remote api workspace auth requests on the public api worker', async () => {
    const env = createEnv();
    (env.PUBLIC_API.fetch as jest.Mock).mockResolvedValue(
      new Response(JSON.stringify({ authenticated: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }) as never
    );

    const response = await app.request(
      'https://aglit.aglit.ai/remote-access/api/chats/auth?workspaceId=aglref_workspace_123&deviceId=device123',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(env.PUBLIC_API.fetch).toHaveBeenCalledTimes(1);
  });

  it('routes vanity workspace hosts on /workspaces through the public app surface', async () => {
    const env = createEnv();
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<!DOCTYPE html><title>workspace</title>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    );

    try {
      const response = await app.request(
        'https://aglit.aglit.ai/workspaces?mode=chat',
        {
          method: 'GET',
        },
        env
      );

      expect(response.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [request] = fetchSpy.mock.calls[0] ?? [];
      expect((request as Request).url).toBe('https://app.aglit.ai/workspaces?mode=chat');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps vanity root login requests on the app shell instead of redirecting back to /workspaces', async () => {
    const env = createEnv();
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<!DOCTYPE html><title>login</title>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    );

    try {
      const response = await app.request(
        'https://aglit.aglit.ai/?login=1&redirectTo=https%3A%2F%2Faglit.aglit.ai%2Fworkspaces',
        {
          method: 'GET',
        },
        env
      );

      expect(response.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [request] = fetchSpy.mock.calls[0] ?? [];
      expect((request as Request).url).toBe(
        'https://app.aglit.ai/?login=1&redirectTo=https%3A%2F%2Faglit.aglit.ai%2Fworkspaces'
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('routes vanity workspace user session sync through the public api worker', async () => {
    const env = createEnv();
    (env.PUBLIC_API.fetch as jest.Mock).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }) as never
    );

    const response = await app.request(
      'https://aglit.aglit.ai/remote-access/user/api/session/sync',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'session-1' }),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(env.PUBLIC_API.fetch).toHaveBeenCalledTimes(1);
    const [request] = (env.PUBLIC_API.fetch as jest.Mock).mock.calls[0] ?? [];
    expect((request as Request).url).toBe(
      'https://aglit.aglit.ai/remote-access/user/api/session/sync'
    );
  });

  it('routes local canonical device workspace pages to vite in development', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'development';

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<!DOCTYPE html><title>workspace</title>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    );

    const response = await app.request(
      'http://anthropic.localhost:8788/devices/device123/workspaces/aglref_workspace123/chats',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect((request as Request).url).toBe(
      'http://localhost:5174/devices/device123/workspaces/aglref_workspace123/chats?workspaceId=aglref_workspace123&deviceId=device123'
    );
  });

  it('proxies tunnel requests for registered device hashes', async () => {
    const env = createEnv();
    await env.SUBDOMAIN_REGISTRY.put('device123', JSON.stringify(createRegistration()));

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      })
    );

    const response = await app.request(
      'https://device123.aglit.ai/demo.txt?foo=1',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    const requestUrl = typeof request === 'string' ? request : (request as Request).url;
    expect(requestUrl).toBe('https://tunnel.example/demo.txt?foo=1');
  });
});
