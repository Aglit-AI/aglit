import type { SubdomainRegistration } from '@aglit-ai/types';
import { getLocalDesktopRuntimeOrigin, getLocalDesktopViteOrigin } from '@aglit-ai/types';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import app from '../subdomain-proxy-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';
import managedDevices from '../managed-device-registry.json';
import { normalizeManagedDeviceRegistry } from '../managed-device-registry-types';

const MIKI_WORKSPACE_ID = '847c4eeb65397d80721e250d5d8615e6';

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

  it('routes an exact local candidate registration while preserving the public host and signature', async () => {
    const env = { ...createEnv(), ENVIRONMENT: 'development' };
    const device = normalizeManagedDeviceRegistry(managedDevices).find(
      entry => entry.deviceIdentity?.publicKey && entry.remoteAccess?.enabled !== false
    )!;
    const alias = `${device.deviceId}-api`;
    const registration = createRegistration({
      subdomainHash: alias,
      publicKey: device.deviceIdentity!.publicKey,
      managedByRegistry: true,
      routeKind: 'tunnel',
    });
    registration.mcpServerInfo.tunnelUrl = 'http://127.0.0.1:55328';
    await env.SUBDOMAIN_REGISTRY.put(alias, JSON.stringify(registration));
    const upstream = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('denied', { status: 401 }));
    const response = await app.request(
      `https://${alias}.aglit.app/remote-access/api/agents/test/tools/execute`,
      { method: 'POST', headers: { 'x-device-signature': 'signature' }, body: '{}' },
      env
    );
    expect(response.status).toBe(401);
    expect(upstream).toHaveBeenCalledTimes(1);
    const request = upstream.mock.calls[0][0] as Request;
    expect(request.url).toBe('http://127.0.0.1:55328/remote-access/api/agents/test/tools/execute');
    expect(request.headers.get('x-forwarded-host')).toBe(`${alias}.aglit.app`);
    expect(request.headers.get('x-device-signature')).toBe('signature');
  });

  it('uses the exact configured local device when the development registry is unavailable', async () => {
    const device = normalizeManagedDeviceRegistry(managedDevices).find(
      entry => entry.deviceIdentity?.publicKey && entry.remoteAccess?.enabled !== false
    )!;
    const alias = `${device.deviceId}-api`;
    const env = {
      ...createEnv(),
      ENVIRONMENT: 'development',
      DEV_REMOTE_ACCESS_DEVICE_ID: device.deviceId,
      DEV_REMOTE_ACCESS_ORIGIN: 'http://127.0.0.1:49118/',
    };
    env.SUBDOMAIN_REGISTRY.get = jest.fn(async () => {
      throw new Error('Network connection lost.');
    });
    const upstream = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{"status":"ok"}', { status: 200 }));

    const response = await app.request(
      `https://${alias}.aglit.app/remote-access/api/health`,
      {},
      env
    );

    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
    const upstreamUrl = new URL((upstream.mock.calls[0][0] as Request).url);
    expect(upstreamUrl.origin).toBe('http://127.0.0.1:49118');
    expect(upstreamUrl.pathname.replace(/\/+$/, '')).toBe('/remote-access/api/health');
  });

  it('does not use the configured local transport for another device when the registry is unavailable', async () => {
    const env = {
      ...createEnv(),
      ENVIRONMENT: 'development',
      DEV_REMOTE_ACCESS_DEVICE_ID: 'configured-device',
      DEV_REMOTE_ACCESS_ORIGIN: 'http://127.0.0.1:49118/',
    };
    env.SUBDOMAIN_REGISTRY.get = jest.fn(async () => {
      throw new Error('Network connection lost.');
    });
    const upstream = jest.spyOn(globalThis, 'fetch');

    const response = await app.request(
      'https://different-device-api.aglit.app/remote-access/api/health',
      {},
      env
    );
    expect(response.status).toBe(500);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('preserves publisher presence WebSocket upgrades when the browser sends an allowed origin', async () => {
    const env = { ...createEnv(), ENVIRONMENT: 'development' };
    const device = normalizeManagedDeviceRegistry(managedDevices).find(
      entry => entry.deviceIdentity?.publicKey && entry.remoteAccess?.enabled !== false
    )!;
    const alias = `${device.deviceId}-api`;
    const registration = createRegistration({
      subdomainHash: alias,
      publicKey: device.deviceIdentity!.publicKey,
      managedByRegistry: true,
      routeKind: 'tunnel',
    });
    registration.mcpServerInfo.tunnelUrl = 'http://127.0.0.1:55328';
    await env.SUBDOMAIN_REGISTRY.put(alias, JSON.stringify(registration));
    // Node's Response cannot construct 101; model the workerd upgrade returned by fetch.
    const socket = { accept: jest.fn() };
    const upgrade = new Response(null);
    Object.defineProperties(upgrade, { status: { value: 101 }, webSocket: { value: socket } });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(upgrade);
    const response = await app.request(
      `https://${alias}.aglit.app/remote-access/api/system/remote-desktop/realtime/publisher/presence`,
      { headers: { origin: 'https://console.aglit.app', upgrade: 'websocket' } },
      env
    );
    expect(response.status).toBe(101);
    expect((response as Response & { webSocket: unknown }).webSocket).toBe(socket);
  });

  it.each(['wrong-key', 'wrong-alias', 'remote-origin', 'inactive'])(
    'rejects an invalid local candidate registration (%s) before forwarding',
    async failure => {
      const env = { ...createEnv(), ENVIRONMENT: 'development' };
      const device = normalizeManagedDeviceRegistry(managedDevices).find(
        entry => entry.deviceIdentity?.publicKey && entry.remoteAccess?.enabled !== false
      )!;
      const alias = `${device.deviceId}-api`;
      const registration = createRegistration({
        subdomainHash: alias,
        publicKey: device.deviceIdentity!.publicKey,
        managedByRegistry: true,
        routeKind: 'tunnel',
      });
      registration.mcpServerInfo.tunnelUrl = 'http://127.0.0.1:55328';
      if (failure === 'wrong-key') registration.publicKey = 'wrong';
      if (failure === 'wrong-alias') registration.subdomainHash = 'another-api';
      if (failure === 'remote-origin') registration.mcpServerInfo.tunnelUrl = 'https://example.com';
      if (failure === 'inactive') registration.mcpServerInfo.tunnelStatus = 'inactive';
      await env.SUBDOMAIN_REGISTRY.put(alias, JSON.stringify(registration));
      const upstream = jest.spyOn(globalThis, 'fetch');
      const response = await app.request(
        `https://${alias}.aglit.app/remote-access/api/health`,
        {},
        env
      );
      expect(response.status).toBe(503);
      expect(upstream).not.toHaveBeenCalled();
    }
  );

  it('forwards vanity remote-access asset requests through the public api worker', async () => {
    const env = createEnv();
    (env.PUBLIC_API.fetch as jest.Mock).mockResolvedValue(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      }) as never
    );

    const response = await app.request(
      'https://miki.aglit.ai/remote-access/assets/company-assets/miki/company-logo.png',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(env.PUBLIC_API.fetch).toHaveBeenCalledTimes(1);
    const [request] = (env.PUBLIC_API.fetch as jest.Mock).mock.calls[0] ?? [];
    expect((request as Request).url).toBe(
      'https://console.aglit.ai/remote-access/assets/company-assets/miki/company-logo.png'
    );
    expect((request as Request).headers.get('x-aglit-vanity-subdomain')).toBe('miki');
    expect((request as Request).headers.get('x-aglit-resolved-workspace-id')).toBe(
      MIKI_WORKSPACE_ID
    );
  });

  it('redirects the retired aglit subdomain to the canonical app host', async () => {
    const env = createEnv();

    const response = await app.request(
      `https://${'aglit'}.aglit.ai/remote-access?mode=chat`,
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(301);
    expect(response.headers.get('location')).toBe(
      'https://console.aglit.ai/remote-access?mode=chat'
    );
    expect(env.PUBLIC_API.fetch).not.toHaveBeenCalled();
  });

  it('does not double-prefix vanity remote-access bundle assets in production', async () => {
    const env = createEnv();
    (env.PUBLIC_API.fetch as jest.Mock).mockResolvedValue(
      new Response('console.log("ok");', {
        status: 200,
        headers: { 'content-type': 'application/javascript; charset=utf-8' },
      }) as never
    );

    const response = await app.request(
      'https://miki.aglit.ai/remote-access/assets/app-hash.js',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(env.PUBLIC_API.fetch).toHaveBeenCalledTimes(1);
    const [request] = (env.PUBLIC_API.fetch as jest.Mock).mock.calls[0] ?? [];
    expect((request as Request).url).toBe(
      'https://console.aglit.ai/remote-access/assets/app-hash.js'
    );
  });

  it('rewrites vanity preserved root assets through the remote-access asset surface in production', async () => {
    const env = createEnv();
    (env.PUBLIC_API.fetch as jest.Mock).mockResolvedValue(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }) as never
    );

    const response = await app.request(
      'https://miki.aglit.ai/logo-icon.png',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(env.PUBLIC_API.fetch).toHaveBeenCalledTimes(1);
    const [request] = (env.PUBLIC_API.fetch as jest.Mock).mock.calls[0] ?? [];
    expect((request as Request).url).toBe('https://console.aglit.ai/remote-access/logo-icon.png');
    expect((request as Request).headers.get('x-aglit-vanity-subdomain')).toBe('miki');
    expect((request as Request).headers.get('x-aglit-resolved-workspace-id')).toBe(
      MIKI_WORKSPACE_ID
    );
  });

  it('rewrites vanity root logo assets through the remote-access asset surface in production', async () => {
    const env = createEnv();
    (env.PUBLIC_API.fetch as jest.Mock).mockResolvedValue(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }) as never
    );

    const response = await app.request('https://miki.aglit.ai/logo.png', { method: 'GET' }, env);

    expect(response.status).toBe(200);
    expect(env.PUBLIC_API.fetch).toHaveBeenCalledTimes(1);
    const [request] = (env.PUBLIC_API.fetch as jest.Mock).mock.calls[0] ?? [];
    expect((request as Request).url).toBe('https://console.aglit.ai/remote-access/logo.png');
  });

  it('rewrites vanity model assets through the remote-access asset surface in production', async () => {
    const env = createEnv();
    (env.PUBLIC_API.fetch as jest.Mock).mockResolvedValue(
      new Response('vrm', {
        status: 200,
        headers: { 'content-type': 'model/gltf-binary' },
      }) as never
    );

    const response = await app.request(
      'https://miki.aglit.ai/models/aglit.vrm',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(env.PUBLIC_API.fetch).toHaveBeenCalledTimes(1);
    const [request] = (env.PUBLIC_API.fetch as jest.Mock).mock.calls[0] ?? [];
    expect((request as Request).url).toBe(
      'https://console.aglit.ai/remote-access/models/aglit.vrm'
    );
  });

  it('forwards models.aglit.ai through the configured named tunnel origin', async () => {
    const env = {
      ...createEnv(),
      MODELS_PROXY_TUNNEL_URL: 'https://models.aglit.ai',
      MODELS_PROXY_RESOLVE_OVERRIDE: 'model-proxy-origin.aglit.ai',
    };
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    const response = await app.request('https://models.aglit.ai/health', { method: 'GET' }, env);

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect((request as Request).url).toBe('https://models.aglit.ai/health');
    expect(response.headers.get('x-aglit-model-proxy-target')).toBe('models.aglit.ai');
  });

  it('forwards vanity root requests through the remote-access app surface in production', async () => {
    const env = createEnv();
    (env.PUBLIC_API.fetch as jest.Mock).mockResolvedValue(
      new Response('<!doctype html><title>remote</title>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }) as never
    );

    const response = await app.request('https://miki.aglit.ai/', { method: 'GET' }, env);

    expect(response.status).toBe(200);
    expect(env.PUBLIC_API.fetch).toHaveBeenCalledTimes(1);
    const [request] = (env.PUBLIC_API.fetch as jest.Mock).mock.calls[0] ?? [];
    expect((request as Request).url).toBe('https://console.aglit.ai/remote-access?mode=chat');
    expect((request as Request).headers.get('x-aglit-vanity-subdomain')).toBe('miki');
    expect((request as Request).headers.get('x-aglit-resolved-workspace-id')).toBe(
      MIKI_WORKSPACE_ID
    );
    expect((request as Request).headers.get('x-aglit-resolved-device-id')).toBeNull();
  });

  it('strips forged internal resolution headers before forwarding vanity requests', async () => {
    const env = createEnv();
    (env.PUBLIC_API.fetch as jest.Mock).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }) as never
    );

    const response = await app.request(
      'https://miki.aglit.ai/remote-access/api/auth',
      {
        method: 'GET',
        headers: {
          'x-aglit-vanity-subdomain': 'evil',
          'x-aglit-resolved-workspace-id': 'evil-workspace',
          'x-aglit-resolved-device-id': 'evil-device',
          'x-aglit-resolved-tunnel-url': 'https://evil.example',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    expect(env.PUBLIC_API.fetch).toHaveBeenCalledTimes(1);
    const [request] = (env.PUBLIC_API.fetch as jest.Mock).mock.calls[0] ?? [];
    expect((request as Request).url).toBe('https://console.aglit.ai/remote-access/api/auth');
    expect((request as Request).headers.get('x-aglit-vanity-subdomain')).toBe('miki');
    expect((request as Request).headers.get('x-aglit-resolved-workspace-id')).toBe(
      MIKI_WORKSPACE_ID
    );
    expect((request as Request).headers.get('x-aglit-resolved-device-id')).toBeNull();
    expect((request as Request).headers.get('x-aglit-resolved-tunnel-url')).toBeNull();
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
      'https://miki.aglit.ai/remote-access/user/api/session/sync',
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
      'https://console.aglit.ai/remote-access/user/api/session/sync'
    );
  });

  it('routes KV-managed workspace vanity records through the public api worker', async () => {
    const env = createEnv();
    await env.SUBDOMAIN_REGISTRY.put(
      'acme',
      JSON.stringify({
        ...createRegistration({
          subdomainHash: 'acme',
          mcpServerInfo: {
            localPort: 0,
            tunnelUrl: '',
            tunnelStartedAt: new Date().toISOString(),
            lastHeartbeat: new Date().toISOString(),
            tunnelStatus: 'active',
          },
        }),
        routeKind: 'workspace-vanity',
        managedByRegistry: true,
        vanitySubdomain: 'acme',
        workspaceId: 'workspace-acme',
        companyId: 'acme.com',
      })
    );
    (env.PUBLIC_API.fetch as jest.Mock).mockResolvedValue(
      new Response('<!DOCTYPE html><title>workspace</title>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }) as never
    );

    const response = await app.request(
      'https://acme.aglit.ai/remote-access?surface=chat',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(env.PUBLIC_API.fetch).toHaveBeenCalledTimes(1);
    const [request] = (env.PUBLIC_API.fetch as jest.Mock).mock.calls[0] ?? [];
    expect((request as Request).url).toBe('https://console.aglit.ai/remote-access?surface=chat');
    expect((request as Request).headers.get('x-aglit-vanity-subdomain')).toBe('acme');
    expect((request as Request).headers.get('x-aglit-resolved-workspace-id')).toBe(
      'workspace-acme'
    );
  });

  it('routes local vanity remote-access asset requests to the local public api in development', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'development';

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      })
    );

    const response = await app.request(
      'http://miki.localhost:8788/remote-access/assets/company-assets/miki/company-logo.png',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect((request as Request).url).toBe(
      'http://127.0.0.1:8787/remote-access/assets/company-assets/miki/company-logo.png'
    );
    expect((request as Request).headers.get('x-aglit-vanity-subdomain')).toBe('miki');
    expect((request as Request).headers.get('x-aglit-resolved-workspace-id')).toBe(
      MIKI_WORKSPACE_ID
    );
  });

  it('rewrites vanity preserved root assets to the local remote-access asset surface in development', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'development';

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })
    );

    const response = await app.request(
      'http://miki.localhost:8788/logo-icon.png',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect((request as Request).url).toBe('http://127.0.0.1:8787/remote-access/logo-icon.png');
    expect((request as Request).headers.get('x-aglit-vanity-subdomain')).toBe('miki');
    expect((request as Request).headers.get('x-aglit-resolved-workspace-id')).toBe(
      MIKI_WORKSPACE_ID
    );
  });

  it('forwards vanity root requests through the remote-access app surface in development', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'development';
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<!doctype html><title>remote</title>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    );

    const response = await app.request('http://miki.localhost:8788/', { method: 'GET' }, env);

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect((request as Request).url).toBe('http://127.0.0.1:8787/remote-access?mode=chat');
    expect((request as Request).headers.get('x-aglit-vanity-subdomain')).toBe('miki');
    expect((request as Request).headers.get('x-aglit-resolved-workspace-id')).toBe(
      MIKI_WORKSPACE_ID
    );
    expect((request as Request).headers.get('x-aglit-resolved-device-id')).toBeNull();
  });

  it('routes console.aglit.app root requests to the local app vite server in development', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'development';

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<!doctype html><title>app</title>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    );

    const response = await app.request('https://console.aglit.app/', { method: 'GET' }, env);

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect((request as Request).url).toBe('http://127.0.0.1:6173/');
  });

  it('routes local chat pages to desktop Vite while keeping chat API requests on the desktop runtime', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'development';
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok', { status: 200 }));

    await app.request(
      'https://console.aglit.app/chats',
      {
        method: 'GET',
        headers: { accept: 'text/html,application/xhtml+xml' },
      },
      env
    );
    await app.request(
      'https://console.aglit.app/chats/session-1',
      {
        method: 'GET',
        headers: { accept: 'text/html' },
      },
      env
    );
    await app.request(
      'https://console.aglit.app/chats',
      {
        method: 'GET',
        headers: { accept: 'application/json' },
      },
      env
    );

    expect(fetchSpy.mock.calls.map(([request]) => (request as Request).url)).toEqual([
      `${getLocalDesktopViteOrigin('127.0.0.1')}/chats`,
      `${getLocalDesktopViteOrigin('127.0.0.1')}/chats/session-1`,
      `${getLocalDesktopRuntimeOrigin('127.0.0.1')}/chats`,
    ]);
  });

  it('keeps chat writes and event streams on the API even when HTML is accepted', async () => {
    const env = { ...createEnv(), ENVIRONMENT: 'development' };
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok', { status: 200 }));

    await app.request(
      'https://console.aglit.app/chats/session-1',
      {
        method: 'POST',
        headers: { accept: 'text/html', 'content-type': 'application/json' },
        body: '{}',
      },
      env
    );
    await app.request(
      'https://console.aglit.app/chats/session-1/events',
      {
        headers: { accept: 'text/event-stream,text/html' },
      },
      env
    );

    expect(fetchSpy.mock.calls.map(([request]) => (request as Request).url)).toEqual([
      `${getLocalDesktopRuntimeOrigin('127.0.0.1')}/chats/session-1`,
      `${getLocalDesktopRuntimeOrigin('127.0.0.1')}/chats/session-1/events`,
    ]);
    expect((fetchSpy.mock.calls[0][0] as Request).method).toBe('POST');
    expect(await (fetchSpy.mock.calls[0][0] as Request).text()).toBe('{}');
  });

  it('routes app.localhost root requests to the local app vite server in development', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'development';

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<!doctype html><title>app</title>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    );

    const response = await app.request('http://app.localhost:8788/', { method: 'GET' }, env);

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect((request as Request).url).toBe('http://127.0.0.1:6173/');
  });

  it('routes app.localhost remote-access requests to the local public api in development', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'development';

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    );

    const response = await app.request(
      'http://app.localhost:8788/remote-access?workspaceId=workspace-123',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect((request as Request).url).toBe(
      'http://127.0.0.1:8787/remote-access?workspaceId=workspace-123'
    );
  });

  it('routes local device browser paths to the local public api without subdomain registration', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'development';

    const kvGetSpy = jest.spyOn(env.SUBDOMAIN_REGISTRY, 'get');
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<!doctype html><title>device</title>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    );

    const response = await app.request(
      'http://device123.localhost:8788/employees/device123/chats',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(kvGetSpy).not.toHaveBeenCalled();
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect((request as Request).url).toBe('http://127.0.0.1:8787/employees/device123/chats');
  });

  it('routes local device public auth paths to the local public api without subdomain registration', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'development';

    const kvGetSpy = jest.spyOn(env.SUBDOMAIN_REGISTRY, 'get');
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ success: true, codeSent: true }), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      })
    );

    const response = await app.request(
      'http://device123.localhost:8788/auth/email/request-code',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'allen@aglit.ai' }),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(kvGetSpy).not.toHaveBeenCalled();
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect((request as Request).url).toBe('http://127.0.0.1:8787/auth/email/request-code');
  });

  it('preserves explicit workspace ids on vanity-host device routes', async () => {
    const env = createEnv();
    (env.PUBLIC_API.fetch as jest.Mock).mockResolvedValue(
      new Response('<!doctype html><title>device</title>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }) as never
    );

    const response = await app.request(
      'https://miki.aglit.ai/employees/device-1/chats?agentId=myra-personalization',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(env.PUBLIC_API.fetch).toHaveBeenCalledTimes(1);
    const [request] = (env.PUBLIC_API.fetch as jest.Mock).mock.calls[0] ?? [];
    expect((request as Request).url).toBe(
      'https://console.aglit.ai/employees/device-1/chats?agentId=myra-personalization'
    );
    expect((request as Request).headers.get('x-aglit-vanity-subdomain')).toBe('miki');
    expect((request as Request).headers.get('x-aglit-resolved-workspace-id')).toBe(
      'openai-workspace'
    );
  });

  it('routes app.localhost desktop runtime requests to the local desktop api in development', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'development';

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    );

    const response = await app.request(
      'http://app.localhost:8788/system/security/remote-sessions/stream',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect((request as Request).url).toBe(
      'http://127.0.0.1:49217/system/security/remote-sessions/stream'
    );
  });

  it('bypasses subdomain KV for deterministic device api hosts', async () => {
    const env = createEnv();
    const kvGetSpy = jest.spyOn(env.SUBDOMAIN_REGISTRY, 'get');
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      })
    );

    const response = await app.request(
      'https://device123-api.aglit.ai/system/health?probe=1',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(kvGetSpy).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect((request as Request).url).toBe('https://device123-api.aglit.ai/system/health?probe=1');
    expect((request as Request).headers.get('x-forwarded-host')).toBe('device123-api.aglit.ai');
    expect((request as Request).headers.get('x-original-host')).toBe('device123-api.aglit.ai');
  });

  it('uses a guarded origin cache key for deterministic device assets', async () => {
    const env = createEnv();
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('bundle', {
        status: 200,
        headers: { 'content-type': 'application/javascript' },
      })
    );

    const response = await app.request(
      'https://device123-api.aglit.ai/assets/app-hash.js',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    const [request] = fetchSpy.mock.calls[0] ?? [];
    expect((request as Request).url).toBe(
      'https://device123-api.aglit.ai/assets/app-hash.js?__aglit_asset_origin_cache=2'
    );
    expect((request as Request).headers.get('cache-control')).toBe('no-cache');
  });

  it('injects a one-time browser cache recovery into device shell HTML', async () => {
    const env = createEnv();
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        '<!doctype html><html><head></head><body><script src="/assets/app-hash.js"></script><link href="/assets/app-hash.css" rel="stylesheet"></body></html>',
        {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'content-length': '111',
          },
        }
      )
    );

    const response = await app.request(
      'https://device123-api.aglit.ai/remote-access/?agentId=agent-1',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('localStorage.getItem(key)===version');
    expect(body).toContain("searchParams.set('__aglit_cache_recovery',version)");
    expect(body).toContain('src="/assets/app-hash.js"');
    expect(response.headers.get('content-length')).toBeNull();
  });

  it('clears a poisoned browser cache only on the marked recovery navigation', async () => {
    const env = createEnv();
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<!doctype html><html><head></head><body></body></html>', {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
        },
      })
    );

    const response = await app.request(
      'https://device123-api.aglit.ai/remote-access/?__aglit_cache_recovery=1',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('clear-site-data')).toBe('"cache"');
  });

  it('prevents deterministic device asset errors from being cached', async () => {
    const env = createEnv();
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('missing', {
        status: 404,
        headers: { 'cache-control': 'public, max-age=31536000, immutable' },
      })
    );

    const response = await app.request(
      'https://device123-api.aglit.ai/assets/missing-hash.js',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store, max-age=0');
  });

  it('does not report worker health as device health for deterministic device api hosts', async () => {
    const env = createEnv();
    const kvGetSpy = jest.spyOn(env.SUBDOMAIN_REGISTRY, 'get');
    const fetchSpy = jest.spyOn(globalThis, 'fetch');

    const response = await app.request(
      'https://device123-api.aglit.ai/health',
      { method: 'GET' },
      env
    );
    const body = (await response.json()) as {
      service?: string;
      deviceId?: string;
      message?: string;
    };

    expect(response.status).toBe(503);
    expect(body.service).toBe('device-api-tunnel');
    expect(body.deviceId).toBe('device123');
    expect(body.message).toContain('/remote-access/api/health');
    expect(kvGetSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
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
