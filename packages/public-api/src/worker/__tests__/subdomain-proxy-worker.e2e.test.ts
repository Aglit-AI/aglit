import type { SubdomainRegistration } from '@aglit-ai/types';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import app from '../subdomain-proxy-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

const AGLIT_WORKSPACE_ID = '5c380cb04542b8c3a1d56ae108cd7c7d';

const createEnv = () => ({
  SUBDOMAIN_REGISTRY: createInMemoryKV(),
  SCOPED_REMOTE_DEVICES: createInMemoryKV(),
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
      'https://xai.aglit.ai/devices/device123/workspaces/workspace123/chats?surface=new-chat',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(env.PUBLIC_API.fetch).toHaveBeenCalledTimes(1);
    const [request] = (env.PUBLIC_API.fetch as jest.Mock).mock.calls[0] ?? [];
    expect((request as Request).url).toBe(
      'https://xai.aglit.ai/devices/device123/workspaces/workspace123/chats?surface=new-chat&workspaceId=workspace123&deviceId=device123'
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
      'https://aglit.aglit.ai/remote-access/api/chats/auth?workspaceId=workspace_123&deviceId=device123',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(env.PUBLIC_API.fetch).toHaveBeenCalledTimes(1);
  });

  it('redirects vanity workspace hosts on /workspaces to the canonical device workspace route', async () => {
    const env = createEnv();
    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:aglit.ai:device:device-shared',
      JSON.stringify({
        deviceId: 'device-shared',
        enabled: true,
        lastSeen: '2026-05-03T01:00:00.000Z',
      })
    );

    const response = await app.request(
      'https://aglit.aglit.ai/workspaces?mode=chat',
      {
        method: 'GET',
      },
      env
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(
      `https://aglit.aglit.ai/devices/device-shared/workspaces/${AGLIT_WORKSPACE_ID}?mode=chat`
    );
    expect(env.PUBLIC_API.fetch).not.toHaveBeenCalled();
  });

  it('redirects vanity workspace hosts on /remote-access/workspaces to the canonical device workspace route', async () => {
    const env = createEnv();
    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:openai.com:device:device-shared',
      JSON.stringify({
        deviceId: 'device-shared',
        enabled: true,
        lastSeen: '2026-05-03T01:00:00.000Z',
      })
    );

    const response = await app.request(
      'https://openai.aglit.ai/remote-access/workspaces?workspaceId=a9b8cf38f60a4b03b1ab0cda8a6ca69c&deviceId=7ff0961a4b103a28&surface=chat&mode=chat',
      {
        method: 'GET',
      },
      env
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(
      'https://openai.aglit.ai/devices/7ff0961a4b103a28/workspaces/a9b8cf38f60a4b03b1ab0cda8a6ca69c?surface=chat&mode=chat'
    );
    expect(env.PUBLIC_API.fetch).not.toHaveBeenCalled();
  });

  it('redirects vanity root login requests to the canonical device workspace route', async () => {
    const env = createEnv();
    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:aglit.ai:device:device-shared',
      JSON.stringify({
        deviceId: 'device-shared',
        enabled: true,
        lastSeen: '2026-05-03T01:00:00.000Z',
      })
    );

    const response = await app.request(
      'https://aglit.aglit.ai/?login=1&redirectTo=https%3A%2F%2Faglit.aglit.ai%2Fworkspaces',
      {
        method: 'GET',
      },
      env
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(
      `https://aglit.aglit.ai/devices/device-shared/workspaces/${AGLIT_WORKSPACE_ID}?mode=chat`
    );
    expect(env.PUBLIC_API.fetch).not.toHaveBeenCalled();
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
      'http://anthropic.localhost:8788/devices/device123/workspaces/workspace123/chats',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect((request as Request).url).toBe(
      'http://localhost:5174/devices/device123/workspaces/workspace123/chats?workspaceId=workspace123&deviceId=device123'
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
