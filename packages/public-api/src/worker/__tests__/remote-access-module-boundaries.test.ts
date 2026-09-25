/// <reference types="jest" />
import { describe, expect, it } from '@jest/globals';
import { Hono } from 'hono';
import {
  REMOTE_SESSION_COOKIE_NAMES,
  clearRemoteSessionCookies,
  normalizeRemoteSessionResponseCookies,
  splitSetCookieHeaderValue,
} from '../remote-access/auth-session';
import {
  buildDeterministicDeviceApiOrigin,
  getRemoteDeviceIdAliases,
  remoteDeviceIdsMatch,
} from '../remote-access/device-registry';
import {
  shouldRetryAuthProxyFailure,
  shouldRetryProxyRequest,
} from '../remote-access/proxy-transport';
import {
  REMOTE_DESKTOP_REALTIME_BASE_PATH,
  matchManagedDeviceRealtimeAuthRoute,
  registerRemoteDesktopRealtimeRoutes,
} from '../remote-access/realtime-handlers';
import type { RemoteChatEnv } from '../remote-access/contracts';
import {
  getRemoteAssetCacheControl,
  isLocalDevRemoteSurfaceRequest,
  loadStaticChatTemplate,
  resolveAuthProxyTunnelOrigin,
  resolveDevelopmentRemoteApiBaseUrl,
  shouldUseAbsoluteViteDevUrls,
} from '../remote-access/static-shell';

const asRemoteEnv = (env: Record<string, string>): RemoteChatEnv => env as unknown as RemoteChatEnv;

describe('remote access module boundaries', () => {
  it('keeps asking desktop Vite to recover instead of caching the outage', async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      throw new Error('Network connection lost.');
    }) as typeof fetch;
    try {
      const env = asRemoteEnv({ DEV_VITE_SERVER_URL: 'http://127.0.0.1:5174' });
      const first = await loadStaticChatTemplate(env, { allowViteDev: true });
      const second = await loadStaticChatTemplate(env, { allowViteDev: true });
      expect(first).toContain('Desktop dev server is restarting');
      expect(second).toContain('Desktop dev server is restarting');
      expect(calls).toBe(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('resolves only valid deterministic device origins', () => {
    expect(
      buildDeterministicDeviceApiOrigin('device-123', {
        ENVIRONMENT: 'production',
        DOMAIN_NAME: 'aglit.ai',
      })
    ).toBe('https://device-123-api.aglit.ai');
    expect(
      buildDeterministicDeviceApiOrigin('device-123', {
        ENVIRONMENT: 'development',
        REMOTE_DEMO_DOMAIN_ROOT: 'localhost',
        DEV_SUBDOMAIN_PROXY_PORT: '8788',
      })
    ).toBe('http://device-123-api.localhost:8788');
    expect(
      buildDeterministicDeviceApiOrigin('device-123', {
        ENVIRONMENT: 'development',
        DOMAIN_NAME: 'aglit.ai',
        AGLIT_DEVICE_API_ORIGIN: 'https://{deviceId}-api.aglit.app',
      })
    ).toBe('https://device-123-api.aglit.app');
    expect(
      buildDeterministicDeviceApiOrigin('../invalid', { ENVIRONMENT: 'production' })
    ).toBeNull();
    expect(getRemoteDeviceIdAliases(' device-123 ')).toEqual(['device-123']);
    expect(remoteDeviceIdsMatch('device-123', 'device-123')).toBe(true);
  });

  it('normalizes only remote-session response cookies', () => {
    const headers = new Headers({
      'set-cookie':
        'aglit_remote_session=token; Domain=api.aglit.ai; Path=/private; SameSite=None, unrelated=value; Path=/unchanged',
    });
    normalizeRemoteSessionResponseCookies(headers, 'https://console.aglit.ai/remote-access');
    const combined = headers.get('set-cookie') ?? '';
    expect(combined).toContain('aglit_remote_session=token; Path=/; SameSite=Strict; Secure');
    expect(combined).not.toContain('Domain=api.aglit.ai');
    expect(combined).toContain('unrelated=value; Path=/unchanged');
    expect(REMOTE_SESSION_COOKIE_NAMES.has('aglit_remote_session')).toBe(true);
  });

  it('preserves Expires commas and emits complete session clearing state', () => {
    expect(
      splitSetCookieHeaderValue(
        'aglit_remote_session=a; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/, second=b; Path=/'
      )
    ).toHaveLength(2);
    const headers = new Headers();
    clearRemoteSessionCookies(headers, 'https://console.aglit.ai/remote-access');
    const combined = headers.get('set-cookie') ?? '';
    expect(combined).toContain('aglit_remote_session=');
    expect(combined).toContain('aglit_remote_session_token=');
    expect(combined).toContain('Domain=console.aglit.ai');
    expect(combined).toContain('Max-Age=0');
  });

  it('treats local HTTPS app hosts as the local-dev remote-access surface', () => {
    const env = asRemoteEnv({ ENVIRONMENT: 'development' });
    expect(
      isLocalDevRemoteSurfaceRequest(
        new Request('https://console.aglit.app/remote-access/api/auth'),
        env
      )
    ).toBe(true);
    expect(
      isLocalDevRemoteSurfaceRequest(
        new Request('http://127.0.0.1:8787/remote-access/api/auth', {
          headers: { 'x-forwarded-host': 'console.aglit.app' },
        }),
        env
      )
    ).toBe(true);
    expect(
      isLocalDevRemoteSurfaceRequest(
        new Request('https://console.aglit.ai/remote-access/api/auth'),
        asRemoteEnv({ ENVIRONMENT: 'production' })
      )
    ).toBe(false);
    expect(
      resolveAuthProxyTunnelOrigin(
        { deviceId: '6274c588cc041450' },
        asRemoteEnv({
          ENVIRONMENT: 'development',
          DEV_REMOTE_ACCESS_ORIGIN: 'http://127.0.0.1:49118',
          DEV_REMOTE_ACCESS_DEVICE_ID: '6274c588cc041450',
        }),
        new Request('https://console.aglit.app/remote-access/api/auth')
      )
    ).toBe('http://127.0.0.1:49118');
    expect(
      resolveAuthProxyTunnelOrigin(
        { deviceId: '9ebc83c5d85d7b0e' },
        asRemoteEnv({
          ENVIRONMENT: 'development',
          DEV_REMOTE_ACCESS_ORIGIN: 'http://127.0.0.1:49118',
          DEV_REMOTE_ACCESS_DEVICE_ID: '6274c588cc041450',
        }),
        new Request('https://console.aglit.app/remote-access/api/auth')
      )
    ).toBe('https://9ebc83c5d85d7b0e-api.aglit.app');
    expect(
      resolveAuthProxyTunnelOrigin(
        { deviceId: '6274c588cc041450' },
        asRemoteEnv({
          ENVIRONMENT: 'development',
          DEV_REMOTE_ACCESS_ORIGIN: 'http://127.0.0.1:49118',
        }),
        new Request('https://console.aglit.app/remote-access/api/auth')
      )
    ).toBe('https://6274c588cc041450-api.aglit.app');
    expect(
      resolveAuthProxyTunnelOrigin(
        { deviceId: '6274c588cc041450' },
        asRemoteEnv({ ENVIRONMENT: 'production', DOMAIN_NAME: 'aglit.ai' }),
        new Request('https://console.aglit.ai/remote-access/api/auth')
      )
    ).toBe('https://6274c588cc041450-api.aglit.ai');
  });

  it('keeps static shell URL and cache policy deterministic', () => {
    expect(shouldUseAbsoluteViteDevUrls('localhost', null)).toBe(true);
    expect(shouldUseAbsoluteViteDevUrls('fd81:ab67:d21b::2', null)).toBe(false);
    expect(shouldUseAbsoluteViteDevUrls('app.localhost', null)).toBe(false);
    expect(shouldUseAbsoluteViteDevUrls('console.aglit.app', null)).toBe(false);
    expect(shouldUseAbsoluteViteDevUrls('localhost', 'mobile')).toBe(false);
    expect(shouldUseAbsoluteViteDevUrls('app.localhost', 'mobile')).toBe(false);
    expect(
      resolveDevelopmentRemoteApiBaseUrl('localhost', 'http://localhost:8787', '/remote-access/api')
    ).toBe('http://localhost:8787/remote-access/api');
    expect(
      resolveDevelopmentRemoteApiBaseUrl(
        'fd81:ab67:d21b::2',
        'http://localhost:8787',
        '/remote-access/api'
      )
    ).toBe('/remote-access/api');
    expect(getRemoteAssetCacheControl('assets/app-12345678.js')).toContain('immutable');
    expect(getRemoteAssetCacheControl('assets/company-assets/logo.png')).toBe(
      'public, max-age=300'
    );
  });

  it('retries only idempotent transient proxy failures', () => {
    expect(shouldRetryProxyRequest('GET', 503)).toBe(true);
    expect(shouldRetryProxyRequest('HEAD', 524)).toBe(true);
    expect(shouldRetryProxyRequest('POST', 503)).toBe(false);
    expect(shouldRetryProxyRequest('GET', 401)).toBe(false);
    expect(shouldRetryAuthProxyFailure(403, 'error code: 1003\n')).toBe(true);
    expect(shouldRetryAuthProxyFailure(403, '{"error":"device_forbidden"}')).toBe(false);
    expect(shouldRetryAuthProxyFailure(502, '')).toBe(true);
  });

  it('registers the complete Realtime route boundary', async () => {
    const app = new Hono();
    const respond = (name: string) => (c: any) => c.text(name);
    registerRemoteDesktopRealtimeRoutes(app, {
      createSession: respond('create'),
      closeSession: respond('close-session'),
      addTracks: respond('tracks'),
      renegotiateSession: respond('renegotiate'),
      closeTracks: respond('close-tracks'),
      establishDataChannel: respond('establish-data'),
      addDataChannels: respond('add-data'),
      updateDataChannels: respond('update-data'),
      closeDataChannels: respond('close-data'),
      getOrchestration: respond('orchestration'),
    });
    const path = REMOTE_DESKTOP_REALTIME_BASE_PATH.replace(':deviceId', 'device-1')
      .replace(':workspaceId', 'workspace-1')
      .replace(':sessionId', 'chat-1');
    expect((await app.request(`${path}/sessions`, { method: 'POST' })).status).toBe(200);
    expect(
      await (
        await app.request(`${path}/sessions/realtime-1/datachannels/update`, { method: 'PUT' })
      ).text()
    ).toBe('update-data');
    expect(
      await (await app.request(`${path}/sessions/realtime-1`, { method: 'DELETE' })).text()
    ).toBe('close-session');
    expect(
      await (await app.request(`${path}/agents/agent-1/orchestration`, { method: 'GET' })).text()
    ).toBe('orchestration');
  });

  it('limits managed-device authentication to publisher Realtime methods', () => {
    const path = REMOTE_DESKTOP_REALTIME_BASE_PATH.replace(':deviceId', 'device-1')
      .replace(':workspaceId', 'workspace-1')
      .replace(':sessionId', 'chat-1');
    expect(matchManagedDeviceRealtimeAuthRoute('POST', `${path}/sessions`)).toEqual({
      deviceId: 'device-1',
    });
    expect(matchManagedDeviceRealtimeAuthRoute('DELETE', `${path}/sessions/realtime-1`)).toEqual({
      deviceId: 'device-1',
    });
    expect(
      matchManagedDeviceRealtimeAuthRoute(
        'POST',
        `${path}/sessions/realtime-1/datachannels/establish`
      )
    ).toEqual({ deviceId: 'device-1' });
    expect(
      matchManagedDeviceRealtimeAuthRoute('PUT', `${path}/sessions/realtime-1/publisher-heartbeat`)
    ).toBeNull();
    expect(
      matchManagedDeviceRealtimeAuthRoute('GET', '/remote-access/api/devices/device-1/presence')
    ).toBeNull();
    expect(
      matchManagedDeviceRealtimeAuthRoute('GET', `${path}/agents/agent-1/orchestration`)
    ).toEqual({ deviceId: 'device-1' });
    expect(
      matchManagedDeviceRealtimeAuthRoute('GET', `${path}/agents/agent-1/viewer-source`)
    ).toBeNull();
    expect(matchManagedDeviceRealtimeAuthRoute('GET', `${path}/sessions`)).toBeNull();
    expect(
      matchManagedDeviceRealtimeAuthRoute(
        'POST',
        '/remote-access/api/employees/device-1/chats/chat-1/messages'
      )
    ).toBeNull();
  });
});
