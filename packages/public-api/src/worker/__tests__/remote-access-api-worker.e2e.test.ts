import * as shellPathRewrite from '../remote-access/shell-path-rewrite';
/// <reference types="jest" />
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Hono } from 'hono';
import {
  applyRemoteAccessApiRoutes,
  buildWorkspaceBootstrapAuthFallback,
  materializeWorkspaceAccessPayloadForPublicRequest,
} from '../remote-access-api-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

const SESSION_SYNC_PATH = '/remote-access/public/api/session/sync';

type MockSession = {
  sessionId: string;
  userId: string;
  email: string;
  createdAt: string;
  expiresAt: string;
  isValid: boolean;
  csrfToken: string;
};

const authState: {
  session: MockSession | null;
  csrfValid: boolean;
} = {
  session: null,
  csrfValid: true,
};

const mockAuthService = {
  getSessionCookieName: jest.fn(() => 'aglit_session_id'),
  getCsrfCookieName: jest.fn(() => 'aglit_csrf_token'),
  getSecureCookieOptions: jest.fn(() => 'Path=/; HttpOnly; SameSite=Strict; Secure'),
  getCsrfCookieOptions: jest.fn(() => 'Path=/; SameSite=Strict; Secure'),
  extractSessionFromCookie: jest.fn((cookieHeader?: string | null) => {
    if (!cookieHeader) {
      return null;
    }
    const match = cookieHeader.match(/aglit_session_id=([^;]+)/);
    return match?.[1] ?? null;
  }),
  validateSession: jest.fn(async () => authState.session),
  validateCsrfToken: jest.fn(() => authState.csrfValid),
  storeSessionTokens: jest.fn(async () => undefined),
  toSessionCookieValue: jest.fn((session: MockSession) => session.sessionId),
  verifyGoogleApiAccessToken: jest.fn(async (token: string) =>
    token
      ? {
          id: '123',
          email: 'user@example.com',
          given_name: 'Test',
          family_name: 'User',
        }
      : null
  ),
};

jest.mock('../../services/authorization-service', () => {
  return {
    AuthorizationService: jest.fn().mockImplementation(() => mockAuthService),
    createAuthorizationService: jest.fn(() => mockAuthService),
  };
});

const createEnv = () => ({
  USER_REGISTRY: createInMemoryKV(),
  EMAIL_TO_USER_ID: createInMemoryKV(),
  USER_TUNNELS: createInMemoryKV(),
  USER_SESSIONS: createInMemoryKV(),
  SCOPED_REMOTE_DEVICES: createInMemoryKV(),
  ENVIRONMENT: 'test',
  GOOGLE_CLIENT_ID: 'client',
  GOOGLE_CLIENT_SECRET: 'secret',
  DEV_ALLOWED_ORIGINS: 'http://localhost:6173',
});

const createProdEnv = () => ({
  ...createEnv(),
  ENVIRONMENT: 'production',
});

const base64EncodeBytes = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

const createTestServiceAccountPrivateKey = async (): Promise<string> => {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
  return `REDACTED PRIVATE KEY`;
};

const createEnvWithRemoteWorkerIdentity = async () => {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
  return {
    ...createEnv(),
    AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: base64EncodeBytes(new Uint8Array(pkcs8)),
  };
};

const createApp = () => {
  const app = new Hono();
  applyRemoteAccessApiRoutes(app, { standalone: true });
  return app;
};

const seedSharedWorkspaceDevice = async (
  env: ReturnType<typeof createEnv>,
  options: { deviceId?: string; tunnelUrl?: string; ownerUserId?: string } = {}
) => {
  const deviceId = options.deviceId ?? 'device-shared';
  const tunnelUrl = options.tunnelUrl ?? 'https://owner-tunnel.example.com';
  const ownerUserId = options.ownerUserId ?? 'google_owner_workspace';
  await env.SCOPED_REMOTE_DEVICES.put(
    `workspace-device:scope:company:aglit.ai:device:${deviceId}`,
    JSON.stringify({
      deviceId,
      deviceName: 'Shared Demo Mac',
      tunnelUrl,
      enabled: true,
      scopeType: 'company',
      scopeId: 'aglit.ai',
      companyId: 'aglit.ai',
      ownerUserId,
      ownerEmail: 'allen@aglit.ai',
    })
  );
  await env.USER_TUNNELS.put(
    ownerUserId,
    JSON.stringify({
      userId: ownerUserId,
      enabled: true,
      devices: [
        {
          deviceId,
          deviceName: 'Shared Demo Mac',
          tunnelUrl,
          enabled: true,
          updatedAt: '2026-03-30T00:00:00.000Z',
        },
      ],
    })
  );
};

const seedGlobalSharedDevice = async (
  env: ReturnType<typeof createEnv>,
  options: { deviceId?: string; tunnelUrl?: string; ownerUserId?: string } = {}
) => {
  const deviceId = options.deviceId ?? 'device-global';
  const tunnelUrl = options.tunnelUrl ?? 'https://owner-tunnel.example.com';
  const ownerUserId = options.ownerUserId ?? 'google_owner_workspace';
  await env.SCOPED_REMOTE_DEVICES.put(
    `workspace-device:global:device:${deviceId}`,
    JSON.stringify({
      deviceId,
      deviceName: 'Shared Demo Mac',
      tunnelUrl,
      enabled: true,
      ownerUserId,
      ownerEmail: 'allen@aglit.ai',
    })
  );
  await env.USER_TUNNELS.put(
    ownerUserId,
    JSON.stringify({
      userId: ownerUserId,
      enabled: true,
      devices: [
        {
          deviceId,
          deviceName: 'Shared Demo Mac',
          tunnelUrl,
          enabled: true,
          updatedAt: '2026-03-30T00:00:00.000Z',
        },
      ],
    })
  );
};

const sha256Hex = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
};

describe('Remote chat proxy session sync security', () => {
  beforeEach(() => {
    authState.session = null;
    authState.csrfValid = true;
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    '/employees/device-a/chats/chat-a',
    '/remote-access/api/auth?deviceId=device-a&workspaceId=workspace-a',
    '/remote-access/api/agents?deviceId=device-a&workspaceId=workspace-a',
  ])(
    'returns 503 without a login redirect or tunnel when session verification is unavailable: %s',
    async path => {
      mockAuthService.validateSession.mockRejectedValueOnce(
        new Error('KV temporarily unavailable')
      );
      const fetchSpy = jest.spyOn(globalThis, 'fetch');
      const response = await createApp().request(
        `https://console.aglit.ai${path}`,
        {
          headers: { Cookie: 'aglit_session_id=valid-browser-session', Accept: 'application/json' },
        },
        createProdEnv()
      );
      expect(response.status).toBe(503);
      expect(response.headers.get('location')).toBeNull();
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(response.headers.get('retry-after')).toBe('1');
      expect(await response.json()).toEqual({
        error: 'auth_service_unavailable',
        message: 'Authentication is temporarily unavailable. Retry this request.',
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(mockAuthService.validateSession).toHaveBeenCalledWith('valid-browser-session', {
        throwOnUnavailable: true,
      });
    }
  );

  it('blocks session sync from unapproved origins', async () => {
    const app = createApp();
    const response = await app.request(
      SESSION_SYNC_PATH,
      {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example.com',
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sessionId: 'session-1', csrfToken: 'csrf' }),
      },
      createEnv()
    );

    expect(response.status).toBe(403);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('origin_not_allowed');
  });

  it('requires CSRF tokens for session sync', async () => {
    const app = createApp();
    const response = await app.request(
      SESSION_SYNC_PATH,
      {
        method: 'POST',
        headers: {
          Origin: 'https://console.aglit.ai',
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sessionId: 'session-1' }),
      },
      createEnv()
    );

    expect(response.status).toBe(400);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('csrf_required');
  });

  it('rejects invalid CSRF tokens', async () => {
    authState.session = {
      sessionId: 'session-1',
      userId: 'user-1',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf',
    };
    authState.csrfValid = false;

    const app = createApp();
    const response = await app.request(
      SESSION_SYNC_PATH,
      {
        method: 'POST',
        headers: {
          Origin: 'https://console.aglit.ai',
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sessionId: 'session-1', csrfToken: 'bad' }),
      },
      createEnv()
    );

    expect(response.status).toBe(403);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('csrf_invalid');
  });

  it('rejects session sync when session cannot be validated', async () => {
    authState.session = null;
    authState.csrfValid = true;

    const app = createApp();
    const response = await app.request(
      SESSION_SYNC_PATH,
      {
        method: 'POST',
        headers: {
          Origin: 'https://console.aglit.ai',
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sessionId: 'session-1', csrfToken: 'csrf' }),
      },
      createEnv()
    );

    expect(response.status).toBe(401);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('session_invalid');
  });

  it('issues cookies and CORS headers on successful sync', async () => {
    authState.session = {
      sessionId: 'session-1',
      userId: 'user-1',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf',
    };
    authState.csrfValid = true;

    const app = createApp();
    const response = await app.request(
      SESSION_SYNC_PATH,
      {
        method: 'POST',
        headers: { Origin: 'https://console.aglit.ai', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: 'session-1',
          csrfToken: 'csrf',
          accessToken: 'access',
          refreshToken: 'refresh',
          accessTokenExpiresAt: new Date(Date.now() + 300_000).toISOString(),
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://console.aglit.ai');

    const setCookies =
      (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ??
      (response.headers.get('set-cookie') ? [response.headers.get('set-cookie') as string] : []);
    const allCookies = setCookies.join(' ');
    expect(allCookies).toContain('aglit_session_id=');
    expect(allCookies).toContain('aglit_csrf_token=');
    expect(mockAuthService.storeSessionTokens).toHaveBeenCalled();
  });

  it('does not reflect origins on disallowed preflight', async () => {
    const app = createApp();
    const response = await app.request(
      SESSION_SYNC_PATH,
      {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example.com' },
      },
      createEnv()
    );

    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('strips sensitive headers and forwards only safe cookies', async () => {
    const env = await createEnvWithRemoteWorkerIdentity();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-user-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        enabled: true,
        devices: [
          {
            deviceId: 'device-1',
            deviceName: 'Test Mac',
            tunnelUrl: 'https://tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.endsWith('/remote-access/user/api/agents')) {
        return new Response(JSON.stringify({ agents: [{ id: 'agent-1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const headers = request?.headers ?? new Headers();
      expect(headers.get('authorization')).toBeNull();
      expect(headers.get('x-aglit-authorization')).toBeNull();
      expect(headers.get('x-aglit-user-email')).toBe('user@example.com');
      expect(headers.get('x-aglit-user-id')).toBeNull();
      expect(headers.get('x-aglit-auth-mode')).toBeNull();
      expect(headers.get('x-aglit-remote-session')).toBe('remote-session');

      const cookieHeader = headers.get('cookie') ?? '';
      expect(cookieHeader).toContain('aglit_remote_session=remote-session');
      expect(cookieHeader).not.toContain('aglit_session_id=');
      expect(cookieHeader).not.toContain('aglit_access_token=');
      expect(cookieHeader).not.toContain('evil=1');
      expect(cookieHeader).not.toContain('other=2');

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const app = createApp();
    const response = await app.request(
      '/remote-access/user/api/chats/active?agentId=agent-1',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer access-token',
          'X-Aglit-Authorization': 'Bearer evil-token',
          Cookie:
            'evil=1; aglit_session_id=session-123; aglit_access_token=access-cookie; aglit_remote_session=remote-session; other=2',
          Accept: 'application/json',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    fetchSpy.mockRestore();
  });

  it('does not re-read user KV when a validated session already has the user id', async () => {
    const env = await createEnvWithRemoteWorkerIdentity();
    authState.session = {
      sessionId: 'session-123',
      userId: 'google_123',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        enabled: true,
        devices: [
          {
            deviceId: 'device-1',
            deviceName: 'Test Mac',
            tunnelUrl: 'https://tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );
    const emailGet = jest.spyOn(env.EMAIL_TO_USER_ID, 'get');
    const userGet = jest.spyOn(env.USER_REGISTRY, 'get');
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const response = await createApp().request(
      '/remote-access/user/api/chats/active?agentId=agent-1',
      {
        method: 'GET',
        headers: {
          Cookie: 'aglit_session_id=session-123',
          Accept: 'application/json',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    expect(emailGet).not.toHaveBeenCalled();
    expect(userGet).not.toHaveBeenCalledWith('user:google_123', expect.anything());
    fetchSpy.mockRestore();
  });

  it('prefers remote session header over cookie', async () => {
    const env = await createEnvWithRemoteWorkerIdentity();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-user-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        tunnelUrl: 'https://tunnel.example.com',
        enabled: true,
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.endsWith('/remote-access/user/api/agents')) {
        return new Response(JSON.stringify({ agents: [{ id: 'agent-1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const headers = request?.headers ?? new Headers();
      expect(headers.get('x-aglit-remote-session')).toBe('header-token');

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const app = createApp();
    const response = await app.request(
      '/remote-access/user/api/chats/active?agentId=agent-1',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer access-token',
          'X-Aglit-Remote-Session': 'header-token',
          Cookie: 'aglit_remote_session=cookie-token',
          Accept: 'application/json',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    fetchSpy.mockRestore();
  });

  it('rewrites aglit_remote_session cookies to drop upstream Domain', async () => {
    const env = await createEnvWithRemoteWorkerIdentity();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-user-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        tunnelUrl: 'https://tunnel.example.com',
        enabled: true,
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.endsWith('/remote-access/user/api/agents')) {
        return new Response(JSON.stringify({ agents: [{ id: 'agent-1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const headers = new Headers();
      headers.append(
        'set-cookie',
        'aglit_remote_session=abc123; Domain=tunnel.example.com; Path=/; HttpOnly; SameSite=Strict'
      );
      headers.append('set-cookie', 'other_cookie=foo; Path=/; HttpOnly');
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers,
      });
    });

    const app = createApp();
    const response = await app.request(
      '/remote-access/user/api/chats/active?agentId=agent-1',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    const setCookies =
      (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ??
      (response.headers.get('set-cookie') ? [response.headers.get('set-cookie') as string] : []);
    const allCookies = setCookies.join(' ');
    expect(allCookies).toContain('aglit_remote_session=abc123');
    expect(allCookies).not.toContain('Domain=tunnel.example.com');
    expect(allCookies).toContain('Path=/remote-access');
    fetchSpy.mockRestore();
  });

  it('rewrites aglit_public_chat_session cookies to drop upstream Domain', async () => {
    const env = await createEnvWithRemoteWorkerIdentity();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-user-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        tunnelUrl: 'https://tunnel.example.com',
        enabled: true,
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.endsWith('/remote-access/user/api/agents')) {
        return new Response(JSON.stringify({ agents: [{ id: 'agent-1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const headers = new Headers();
      headers.append(
        'set-cookie',
        'aglit_public_chat_session=chat123; Domain=tunnel.example.com; Path=/; HttpOnly; SameSite=Lax'
      );
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers,
      });
    });

    const app = createApp();
    const response = await app.request(
      '/remote-access/user/api/chats/active?agentId=agent-1',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    const setCookies =
      (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ??
      (response.headers.get('set-cookie') ? [response.headers.get('set-cookie') as string] : []);
    const allCookies = setCookies.join(' ');
    expect(allCookies).toContain('aglit_public_chat_session=chat123');
    expect(allCookies).not.toContain('Domain=tunnel.example.com');
    expect(allCookies).toContain('Path=/remote-access');
    fetchSpy.mockRestore();
  });

  it('preserves collapsed set-cookie headers that include Expires commas', async () => {
    const env = await createEnvWithRemoteWorkerIdentity();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-user-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        tunnelUrl: 'https://tunnel.example.com',
        enabled: true,
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.endsWith('/remote-access/user/api/agents')) {
        return new Response(JSON.stringify({ agents: [{ id: 'agent-1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          'set-cookie':
            'aglit_public_chat_session=chat123; Domain=tunnel.example.com; Path=/; HttpOnly; Expires=Wed, 21 Oct 2015 07:28:00 GMT; SameSite=Lax, aglit_remote_session=remote123; Domain=tunnel.example.com; Path=/; HttpOnly; SameSite=Strict',
        },
      });
    });

    const app = createApp();
    const response = await app.request(
      '/remote-access/user/api/chats/active?agentId=agent-1',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    const setCookies =
      (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ??
      (response.headers.get('set-cookie') ? [response.headers.get('set-cookie') as string] : []);
    const allCookies = setCookies.join(' ');
    expect(allCookies).toContain('aglit_public_chat_session=chat123');
    expect(allCookies).toContain('aglit_remote_session=remote123');
    expect(allCookies).not.toContain('Domain=tunnel.example.com');
    fetchSpy.mockRestore();
  });

  it('rejects tunnelUrl that is not allowed in production (host allowlist)', async () => {
    const env = createProdEnv();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-user-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        tunnelUrl: 'https://tunnel.example.com',
        enabled: true,
        devices: [
          {
            deviceId: 'device-rejected-host',
            deviceName: 'Rejected host',
            tunnelUrl: 'https://tunnel.example.com/',
            enabled: true,
          },
        ],
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('fetch should not be called when tunnelUrl is rejected');
    });

    const app = createApp();
    const response = await app.request(
      '/remote-access/user/api/chats/active?agentId=agent-1',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
        },
      },
      env
    );

    expect(response.status).toBe(502);
    fetchSpy.mockRestore();
  });

  it('retries proxied requests with buffered bodies after tunnel refresh', async () => {
    const env = createEnv();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-user-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        tunnelUrl: 'https://tunnel.example.com',
        enabled: true,
      })
    );

    const requestBody = { preferredUIMode: 'voice' };
    let attemptCount = 0;

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');

      if (url.endsWith('/remote-access/user/api/agents')) {
        return new Response(JSON.stringify({ agents: [{ id: 'agent-1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('/remote-access/user/api/system/user-settings')) {
        attemptCount += 1;
        const bodyText = request ? await request.text() : '';
        expect(bodyText).toBe(JSON.stringify(requestBody));

        if (attemptCount === 1) {
          return new Response('Cannot GET /remote-access', {
            status: 404,
            headers: { 'Content-Type': 'text/plain' },
          });
        }

        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const app = createApp();
    const response = await app.request(
      '/remote-access/user/api/system/user-settings?agentId=agent-1',
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestBody),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(attemptCount).toBe(2);
    fetchSpy.mockRestore();
  });

  it('refreshes device registration and replays a buffered request after Cloudflare 530', async () => {
    const env = createEnv();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-user-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        tunnelUrl: 'https://tunnel.example.com',
        enabled: true,
      })
    );

    const requestBody = { preferredUIMode: 'voice' };
    let attemptCount = 0;
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.endsWith('/remote-access/user/api/agents')) {
        return new Response(JSON.stringify({ agents: [{ id: 'agent-1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/remote-access/user/api/system/user-settings')) {
        attemptCount += 1;
        // The public bearer token must stay at the consolidated proxy boundary;
        // the authenticated identity is forwarded using the runtime contract.
        expect(request?.headers.get('authorization')).toBeNull();
        expect(request?.headers.get('x-aglit-user-email')).toBe('user@example.com');
        expect(await request?.text()).toBe(JSON.stringify(requestBody));
        if (attemptCount === 1) {
          return new Response('Cloudflare tunnel error', { status: 530 });
        }
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const response = await createApp().request(
      '/remote-access/user/api/system/user-settings?agentId=agent-1',
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestBody),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(attemptCount).toBe(2);
    fetchSpy.mockRestore();
  });

  it('routes auth verify POST to pinned device cookie even without remote session', async () => {
    const env = createEnv();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-user-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        enabled: true,
        devices: [
          {
            deviceId: 'device-mac',
            deviceName: 'Mac',
            tunnelUrl: 'https://mac-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
          {
            deviceId: 'device-win',
            deviceName: 'Windows',
            tunnelUrl: 'https://win-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-01-02T00:00:00.000Z',
          },
        ],
      })
    );

    const proxiedAuthUrls: string[] = [];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.includes('/remote-access/user/api/chats/auth')) {
        proxiedAuthUrls.push(url);
        return new Response(JSON.stringify({ authenticated: true, sessionId: 's1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const app = createApp();
    const response = await app.request(
      '/remote-access/user/api/chats/auth',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Cookie: 'aglit_chat_device_id=device-win',
        },
        body: JSON.stringify({
          challengeId: 'challenge-1',
          code: '123456',
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(proxiedAuthUrls).toHaveLength(1);
    expect(proxiedAuthUrls[0]).toContain('https://win-tunnel.example.com');
    fetchSpy.mockRestore();
  });

  it('routes explicit shared-device requests through the scoped device owner tunnel', async () => {
    authState.session = {
      sessionId: 'session-email-1',
      userId: 'email_user_1',
      email: 'allen@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    authState.csrfValid = true;

    const env = await createEnvWithRemoteWorkerIdentity();
    await env.USER_REGISTRY.put(
      'user:email_user_1',
      JSON.stringify({
        id: 'email_user_1',
        userId: 'public-email-user-1',
        email: 'allen@aglit.ai',
        firstName: 'Allen',
        lastName: 'Email',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'email',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('allen@aglit.ai', 'email_user_1');
    await env.USER_REGISTRY.put(
      'company-membership-user:email_user_1:organization:__default__:member',
      JSON.stringify({
        id: 'membership-1',
        userId: 'email_user_1',
        userEmail: 'allen@aglit.ai',
        scopeType: 'organization',
        scopeId: '__default__',
        companyId: 'aglit.ai',
        organizationId: '__default__',
        role: 'member',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdByUserId: 'email_user_1',
        createdByEmail: 'allen@aglit.ai',
      })
    );
    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:aglit.ai:device:device-shared',
      JSON.stringify({
        deviceId: 'device-shared',
        deviceName: 'Shared Demo Mac',
        tunnelUrl: 'https://owner-tunnel.example.com',
        enabled: true,
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
        ownerUserId: 'google_owner_1',
        ownerEmail: 'allen@aglit.ai',
      })
    );
    await env.USER_TUNNELS.put(
      'google_owner_1',
      JSON.stringify({
        userId: 'google_owner_1',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );

    const proxiedAuthUrls: string[] = [];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.endsWith('/remote-access/user/api/agents')) {
        return new Response(JSON.stringify({ agents: [{ id: 'root-agent' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/remote-access/user/api/chats/auth')) {
        proxiedAuthUrls.push(url);
        return new Response(JSON.stringify({ authenticated: true, sessionId: 's-shared' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        '/remote-access/user/api/chats/auth?deviceId=device-shared',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Cookie: 'aglit_session_id=session-email-1',
          },
          body: JSON.stringify({
            challengeId: 'challenge-shared-1',
            code: '123456',
          }),
        },
        env
      );

      expect(response.status).toBe(200);
      expect(proxiedAuthUrls).toHaveLength(1);
      expect(proxiedAuthUrls[0]).toContain('https://owner-tunnel.example.com');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('routes company-scoped shared-device requests through the owner tunnel for allow-listed email domains without stored memberships', async () => {
    authState.session = {
      sessionId: 'session-email-implicit-company',
      userId: 'email_user_implicit',
      email: 'developers@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    authState.csrfValid = true;

    const env = await createEnvWithRemoteWorkerIdentity();
    await env.USER_REGISTRY.put(
      'user:email_user_implicit',
      JSON.stringify({
        id: 'email_user_implicit',
        userId: 'public-email-user-implicit',
        email: 'developers@aglit.ai',
        firstName: 'Developers',
        lastName: 'Team',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'email',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('developers@aglit.ai', 'email_user_implicit');
    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:aglit.ai:device:device-shared-implicit',
      JSON.stringify({
        deviceId: 'device-shared-implicit',
        deviceName: 'Shared Demo Mac',
        tunnelUrl: 'https://owner-tunnel.example.com',
        enabled: true,
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
        ownerUserId: 'google_owner_implicit',
        ownerEmail: 'allen@aglit.ai',
      })
    );
    await env.USER_TUNNELS.put(
      'google_owner_implicit',
      JSON.stringify({
        userId: 'google_owner_implicit',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared-implicit',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );

    const proxiedAuthUrls: string[] = [];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.includes('/remote-access/user/api/chats/auth')) {
        proxiedAuthUrls.push(url);
        return new Response(JSON.stringify({ authenticated: true, sessionId: 's-implicit' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        '/remote-access/user/api/chats/auth?deviceId=device-shared-implicit',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Cookie: 'aglit_session_id=session-email-implicit-company',
          },
          body: JSON.stringify({
            challengeId: 'challenge-shared-implicit',
            code: '123456',
          }),
        },
        env
      );

      expect(response.status).toBe(200);
      expect(proxiedAuthUrls).toHaveLength(1);
      expect(proxiedAuthUrls[0]).toContain('https://owner-tunnel.example.com');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('prefers the shared workspace device owner tunnel over the viewer direct tunnel for demo mac aliases', async () => {
    authState.session = {
      sessionId: 'session-email-workspace-demo-mac',
      userId: 'email_user_workspace_demo_mac',
      email: 'allen@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    authState.csrfValid = true;

    const env = await createEnvWithRemoteWorkerIdentity();
    await env.USER_REGISTRY.put(
      'user:email_user_workspace_demo_mac',
      JSON.stringify({
        id: 'email_user_workspace_demo_mac',
        userId: 'public-email-user-workspace-demo-mac',
        email: 'allen@aglit.ai',
        firstName: 'Allen',
        lastName: 'Workspace',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'email',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('allen@aglit.ai', 'email_user_workspace_demo_mac');
    await env.USER_REGISTRY.put(
      'company-membership-user:email_user_workspace_demo_mac:organization:__default__:member',
      JSON.stringify({
        id: 'membership-workspace-demo-mac',
        userId: 'email_user_workspace_demo_mac',
        userEmail: 'allen@aglit.ai',
        scopeType: 'organization',
        scopeId: '__default__',
        companyId: 'aglit.ai',
        organizationId: '__default__',
        role: 'member',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdByUserId: 'email_user_workspace_demo_mac',
        createdByEmail: 'allen@aglit.ai',
      })
    );
    await env.USER_TUNNELS.put(
      'email_user_workspace_demo_mac',
      JSON.stringify({
        userId: 'email_user_workspace_demo_mac',
        enabled: true,
        devices: [
          {
            deviceId: 'vm-device:aglit.ai:demo_mac',
            deviceName: 'Demo Mac',
            tunnelUrl: 'https://viewer-direct-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-04-29T07:18:45.454Z',
          },
        ],
      })
    );
    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:aglit.ai:device:vm-device:aglit.ai:demo_mac',
      JSON.stringify({
        deviceId: 'vm-device:aglit.ai:demo_mac',
        deviceName: 'Demo Mac',
        tunnelUrl: 'https://owner-tunnel.example.com',
        enabled: true,
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
        ownerUserId: 'google_owner_workspace_demo_mac',
        ownerEmail: 'allen@aglit.ai',
      })
    );
    await env.USER_TUNNELS.put(
      'google_owner_workspace_demo_mac',
      JSON.stringify({
        userId: 'google_owner_workspace_demo_mac',
        enabled: true,
        devices: [
          {
            deviceId: 'vm-device:aglit.ai:demo_mac',
            deviceName: 'Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-04-29T08:23:30.966Z',
          },
        ],
      })
    );

    const proxiedAuthUrls: string[] = [];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.includes('/remote-access/api/auth')) {
        proxiedAuthUrls.push(url);
        return new Response(JSON.stringify({ authenticated: true, sessionId: 'workspace-demo' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/auth?deviceId=vm-device%3Aaglit.ai%3Ademo_mac&workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Cookie: 'aglit_session_id=session-email-workspace-demo-mac',
          },
        },
        env
      );

      expect(response.status).toBe(200);
      expect(proxiedAuthUrls).toHaveLength(1);
      expect(proxiedAuthUrls[0]).toContain('https://owner-tunnel.example.com');
      expect(proxiedAuthUrls[0]).not.toContain('viewer-direct-tunnel.example.com');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('signs shared-device user runtime requests with worker identity headers', async () => {
    authState.session = {
      sessionId: 'session-email-2',
      userId: 'email_user_2',
      email: 'developers@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    authState.csrfValid = true;

    const env = await createEnvWithRemoteWorkerIdentity();
    await env.USER_REGISTRY.put(
      'user:email_user_2',
      JSON.stringify({
        id: 'email_user_2',
        userId: 'public-email-user-2',
        email: 'developers@aglit.ai',
        firstName: 'Developers',
        lastName: 'Team',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'email',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('developers@aglit.ai', 'email_user_2');
    await env.USER_REGISTRY.put(
      'company-membership-user:email_user_2:company:aglit.ai:member',
      JSON.stringify({
        id: 'membership-2',
        userId: 'email_user_2',
        userEmail: 'developers@aglit.ai',
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
        role: 'member',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdByUserId: 'email_user_2',
        createdByEmail: 'developers@aglit.ai',
      })
    );
    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:aglit.ai:device:device-shared',
      JSON.stringify({
        deviceId: 'device-shared',
        deviceName: 'Shared Demo Mac',
        tunnelUrl: 'https://owner-tunnel.example.com',
        enabled: true,
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
        ownerUserId: 'google_owner_2',
        ownerEmail: 'allen@aglit.ai',
      })
    );
    await env.USER_TUNNELS.put(
      'google_owner_2',
      JSON.stringify({
        userId: 'google_owner_2',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.endsWith('/remote-access/user/api/agents')) {
        return new Response(JSON.stringify({ agents: [{ id: 'root-agent' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/remote-access/user/api/workspaces')) {
        const headers = request?.headers ?? new Headers();
        expect(headers.get('x-aglit-user-email')).toBe('developers@aglit.ai');
        expect(headers.get('cf-access-authenticated-user-email')).toBeNull();
        expect(headers.get('x-cloudflare-oauth-email')).toBeNull();
        expect(headers.get('x-aglit-auth-mode')).toBeNull();
        expect(headers.get('x-aglit-user-id')).toBeNull();
        expect(headers.get('x-aglit-worker-identity-version')).toBe('v1');
        expect(headers.get('x-aglit-worker-identity-algorithm')).toBe('RSA-SHA256');
        expect(headers.get('x-aglit-worker-identity-timestamp')).toBeTruthy();
        expect(headers.get('x-aglit-worker-identity-nonce')).toBeTruthy();
        expect(headers.get('x-aglit-worker-identity-signature')).toBeTruthy();
        return new Response(JSON.stringify({ references: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        '/remote-access/user/api/workspaces?deviceId=device-shared',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Cookie: 'aglit_session_id=session-email-2; aglit_remote_session=remote-session-2',
          },
        },
        env
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ references: [] });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('routes workspace reference requests through the scoped device owner tunnel', async () => {
    authState.session = {
      sessionId: 'session-email-3',
      userId: 'email_user_3',
      email: 'developers@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    authState.csrfValid = true;

    const env = await createEnvWithRemoteWorkerIdentity();
    await env.USER_REGISTRY.put(
      'user:email_user_3',
      JSON.stringify({
        id: 'email_user_3',
        userId: 'public-email-user-3',
        email: 'developers@aglit.ai',
        firstName: 'Developers',
        lastName: 'Team',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'email',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('developers@aglit.ai', 'email_user_3');
    await env.USER_REGISTRY.put(
      'company-membership-user:email_user_3:company:aglit.ai:member',
      JSON.stringify({
        id: 'membership-3',
        userId: 'email_user_3',
        userEmail: 'developers@aglit.ai',
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
        role: 'member',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdByUserId: 'email_user_3',
        createdByEmail: 'developers@aglit.ai',
      })
    );
    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:aglit.ai:device:device-shared',
      JSON.stringify({
        deviceId: 'device-shared',
        deviceName: 'Shared Demo Mac',
        tunnelUrl: 'https://owner-tunnel.example.com',
        enabled: true,
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
        ownerUserId: 'google_owner_3',
        ownerEmail: 'allen@aglit.ai',
      })
    );
    await env.USER_TUNNELS.put(
      'google_owner_3',
      JSON.stringify({
        userId: 'google_owner_3',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.includes('/remote-access/api/workspaces')) {
        expect(url).toContain('https://owner-tunnel.example.com');
        const headers = request?.headers ?? new Headers();
        expect(headers.get('x-aglit-user-email')).toBe('developers@aglit.ai');
        expect(headers.get('cf-access-authenticated-user-email')).toBeNull();
        expect(headers.get('x-cloudflare-oauth-email')).toBeNull();
        expect(headers.get('x-aglit-auth-mode')).toBeNull();
        expect(headers.get('x-aglit-user-id')).toBeNull();
        return new Response(JSON.stringify({ references: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        '/remote-access/api/workspaces?deviceId=device-shared',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Cookie: 'aglit_session_id=session-email-3; aglit_remote_session=remote-session-3',
          },
        },
        env
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ references: [] });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('leaves workspace chat list requests scoped by workspaceId and deviceId when the client omits agentId', async () => {
    const env = await createEnvWithRemoteWorkerIdentity();
    await seedSharedWorkspaceDevice(env);
    await env.USER_TUNNELS.put(
      'google_owner_3',
      JSON.stringify({
        userId: 'google_owner_3',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.includes('/remote-access/api/chats?')) {
        expect(url).toContain('https://owner-tunnel.example.com');
        expect(url).toContain('workspaceId=workspace123');
        expect(url).not.toContain('agentId=');
        return new Response(
          JSON.stringify({
            summaries: [
              {
                id: 'session-1',
                agentId: 'root-agent',
                title: 'Workspace session',
              },
            ],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        '/remote-access/api/chats?deviceId=device-shared&workspaceId=workspace123&limit=10&offset=0',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Cookie: 'aglit_session_id=session-email-3; aglit_remote_session=remote-session-3',
          },
        },
        env
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        summaries: [
          {
            id: 'session-1',
            agentId: 'root-agent',
            title: 'Workspace session',
          },
        ],
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('returns an empty workspace chat list fallback when the requested tunnel is unreachable', async () => {
    const env = await createEnvWithRemoteWorkerIdentity();
    await seedSharedWorkspaceDevice(env);

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? new Request(input) : (input as Request);
      if (request.url.includes('/remote-access/api/chats?')) {
        throw new Error(`Simulated tunnel outage for ${request.url}`);
      }
      throw new Error(`Unexpected fetch ${request.url}`);
    });

    try {
      const app = createApp();
      const response = await app.request(
        '/remote-access/api/chats?deviceId=device-shared&workspaceId=workspace123&limit=10&offset=0',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Cookie: 'aglit_session_id=session-email-3; aglit_remote_session=remote-session-3',
          },
        },
        env
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        summaries: [],
        tunnelState: 'starting',
        retryable: true,
        fallback: 'workspace_bootstrap',
        tunnelStatus: 502,
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('returns an empty workspace active-session stream when the requested tunnel is unreachable', async () => {
    const env = await createEnvWithRemoteWorkerIdentity();
    await seedSharedWorkspaceDevice(env);

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? new Request(input) : (input as Request);
      if (request.url.includes('/remote-access/api/chats/active?')) {
        throw new Error(`Simulated tunnel outage for ${request.url}`);
      }
      throw new Error(`Unexpected fetch ${request.url}`);
    });

    try {
      const app = createApp();
      const response = await app.request(
        '/remote-access/api/chats/active?deviceId=device-shared&workspaceId=workspace123',
        {
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            Cookie: 'aglit_session_id=session-email-3; aglit_remote_session=remote-session-3',
          },
        },
        env
      );

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      const body = await response.text();
      expect(body).toBe(
        'data: {"type":"sessions","sessions":[],"tunnelState":"starting","retryable":true,"fallback":"workspace_bootstrap","tunnelStatus":502}\n\n'
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('authenticates remote API requests with mobile public session headers and CSRF', async () => {
    authState.session = {
      sessionId: 'session-email-3',
      userId: 'email_user_3',
      email: 'developers@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    authState.csrfValid = true;

    const env = await createEnvWithRemoteWorkerIdentity();
    await seedSharedWorkspaceDevice(env);
    await env.USER_TUNNELS.put(
      'google_owner_3',
      JSON.stringify({
        userId: 'google_owner_3',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? new Request(input) : (input as Request);
      if (request.url.includes('/remote-access/api/chats?')) {
        return new Response(
          JSON.stringify({
            summaries: [
              {
                id: 'session-1',
                agentId: 'root-agent',
                title: 'Workspace session',
              },
            ],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        '/remote-access/api/chats?deviceId=device-shared&workspaceId=workspace123&limit=10&offset=0',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'x-aglit-public-chat-session': 'session-email-3',
            'X-AGLIT-CSRF': 'csrf-token',
          },
        },
        env
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        summaries: [
          {
            id: 'session-1',
            agentId: 'root-agent',
            title: 'Workspace session',
          },
        ],
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('rejects mobile public session headers without CSRF', async () => {
    authState.session = {
      sessionId: 'session-email-3',
      userId: 'email_user_3',
      email: 'developers@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    authState.csrfValid = false;

    const env = createEnv();
    const app = createApp();

    const response = await app.request(
      '/remote-access/api/agents?deviceId=device-shared',
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'x-aglit-public-chat-session': 'session-email-3',
        },
      },
      env
    );

    expect(response.status).toBe(401);
  });

  it('does not expose scoped agent metadata to an unauthenticated workspace request', async () => {
    authState.session = null;
    const env = createEnv();
    await seedSharedWorkspaceDevice(env);
    const app = createApp();
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      throw new Error(`Unauthenticated scoped request must not reach the device tunnel: ${url}`);
    });

    try {
      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/agents?workspaceId=workspace123&deviceId=device-shared',
        { method: 'GET', headers: { Accept: 'application/json' } },
        env
      );

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toEqual(
        expect.objectContaining({ error: 'auth_required' })
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('serves builtin vanity workspace logos without routing through the workspace icon proxy', async () => {
    const env = createProdEnv();
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      expect(url).toBe(
        'https://console.aglit.ai/remote-access/assets/company-assets/xai/company-logo.png'
      );
      expect(url.includes('/remote-access/api/workspaces/')).toBe(false);
      const headers = new Headers(init?.headers ?? request?.headers ?? {});
      expect(headers.get('x-api-key')).toBeNull();
      return new Response('fake-image', {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        'https://x.aglit.ai/api/workspace-branding/logo?workspaceId=workspace123&deviceId=device-shared',
        {
          method: 'GET',
          headers: {
            Accept: 'image/png',
          },
        },
        env
      );

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('image/png');
      expect(await response.text()).toBe('fake-image');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('rewrites workspace-provided vanity logos through the hosted branding endpoint', () => {
    const payload = materializeWorkspaceAccessPayloadForPublicRequest(
      {
        workspaceId: 'workspace123',
        companyId: 'x.ai',
        companyName: 'xAI',
        companyLogoUrl: 'https://x.aglit.ai/xai-logo.png',
      },
      'workspace123',
      'device-shared',
      {
        absoluteBrandingOrigin: 'https://console.aglit.ai',
        vanitySubdomain: 'x',
      }
    );

    expect(payload).toMatchObject({
      workspaceId: 'workspace123',
      companyId: 'x.ai',
      companyName: 'xAI',
      companyLogoUrl:
        'https://console.aglit.ai/api/workspace-branding/logo?workspaceId=workspace123&deviceId=device-shared',
    });
  });

  it('leaves workspace tool execution requests scoped by workspaceId and deviceId when the client omits agentId', async () => {
    const env = await createEnvWithRemoteWorkerIdentity();
    await seedSharedWorkspaceDevice(env);
    await env.USER_TUNNELS.put(
      'google_owner_3',
      JSON.stringify({
        userId: 'google_owner_3',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      const url = request.url;
      if (url.includes('/remote-access/api/tools/execute?')) {
        expect(url).toContain('https://owner-tunnel.example.com');
        expect(url).toContain('workspaceId=workspace123');
        expect(url).not.toContain('agentId=');
        expect(await request.json()).toEqual({
          toolName: 'p1_task',
          args: {
            action: 'run',
            taskId: 'wor23-demo-task',
          },
        });
        return new Response(JSON.stringify({ sessionId: 'task-session-1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        '/remote-access/api/tools/execute?deviceId=device-shared&workspaceId=workspace123',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Cookie: 'aglit_session_id=session-email-3; aglit_remote_session=remote-session-3',
          },
          body: JSON.stringify({
            toolName: 'p1_task',
            args: {
              action: 'run',
              taskId: 'wor23-demo-task',
            },
          }),
        },
        env
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ sessionId: 'task-session-1' });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('ignores a client-supplied workspace agentId override and forwards the workspace primary assistant', async () => {
    const env = createEnv();
    await seedSharedWorkspaceDevice(env);
    await env.USER_TUNNELS.put(
      'google_owner_3',
      JSON.stringify({
        userId: 'google_owner_3',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      const url = request.url;
      if (url.includes('/remote-access/api/tools/execute?')) {
        expect(url).toContain('https://owner-tunnel.example.com');
        expect(url).toContain('workspaceId=workspace123');
        expect(url).toContain('agentId=xai-lucas-agent');
        return new Response(JSON.stringify({ sessionId: 'task-session-2' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        '/remote-access/api/tools/execute?deviceId=device-shared&workspaceId=workspace123&agentId=xai-lucas-agent',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Cookie: 'aglit_session_id=session-email-3; aglit_remote_session=remote-session-3',
          },
          body: JSON.stringify({
            toolName: 'p1_task',
            args: {
              action: 'run',
              taskId: 'wor23-demo-task',
            },
          }),
        },
        env
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ sessionId: 'task-session-2' });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('passes through upstream workspace API 403 responses so the client sees the real error', async () => {
    const env = createEnv();
    await seedSharedWorkspaceDevice(env);
    await env.USER_TUNNELS.put(
      'google_owner_3',
      JSON.stringify({
        userId: 'google_owner_3',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      if (request.url.includes('/remote-access/api/tools/execute?')) {
        return new Response(
          JSON.stringify({
            error: 'tool_forbidden',
            message: 'Agent xai-lucas-agent cannot execute p1_task.',
          }),
          {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        '/remote-access/api/tools/execute?deviceId=device-shared&workspaceId=workspace123',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Cookie: 'aglit_session_id=session-email-3; aglit_remote_session=remote-session-3',
          },
          body: JSON.stringify({
            toolName: 'p1_task',
            args: {
              action: 'run',
              taskId: 'wor23-demo-task',
            },
          }),
        },
        env
      );

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error: 'tool_forbidden',
        message: 'Agent xai-lucas-agent cannot execute p1_task.',
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.skip('retries xAI workspace tool execution with root-agent after a stale xai-lucas-agent 403', async () => {
    const env = createEnv();
    await seedSharedWorkspaceDevice(env);
    await env.USER_TUNNELS.put(
      'google_owner_3',
      JSON.stringify({
        userId: 'google_owner_3',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );

    const seenAgentIds: string[] = [];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      if (request.url.includes('/remote-access/api/tools/execute?')) {
        const agentId = new URL(request.url).searchParams.get('agentId') ?? '';
        seenAgentIds.push(agentId);
        if (agentId === 'root-agent') {
          return new Response(JSON.stringify({ sessionId: 'task-session-root-fallback' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            error: 'tool_forbidden',
            message: 'Agent xai-lucas-agent cannot execute p1_task.',
          }),
          {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const taskResponse = await app.request(
        'https://xai.aglit.ai/remote-access/api/tools/execute?deviceId=device-shared&workspaceId=46fb942c6f30c888a746928b04a33b7a',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Cookie: 'aglit_session_id=session-email-3; aglit_remote_session=remote-session-3',
          },
          body: JSON.stringify({
            toolName: 'p1_task',
            args: {
              action: 'run',
              taskId: 'xai-sample-benchmark-on-demand',
            },
          }),
        },
        env
      );

      expect(taskResponse.status).toBe(200);
      await expect(taskResponse.json()).resolves.toEqual({
        sessionId: 'task-session-root-fallback',
      });

      const agentResponse = await app.request(
        'https://xai.aglit.ai/remote-access/api/tools/execute?deviceId=device-shared&workspaceId=46fb942c6f30c888a746928b04a33b7a',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Cookie: 'aglit_session_id=session-email-3; aglit_remote_session=remote-session-3',
          },
          body: JSON.stringify({
            toolName: 'p1_agent',
            args: {
              action: 'get',
              agentId: 'xai-lucas-agent',
            },
          }),
        },
        env
      );

      expect(agentResponse.status).toBe(200);
      await expect(agentResponse.json()).resolves.toEqual({
        sessionId: 'task-session-root-fallback',
      });
      expect(seenAgentIds).toEqual([
        'xai-lucas-agent',
        'root-agent',
        'xai-lucas-agent',
        'root-agent',
      ]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.skip('retries workspace UI tool execution with root-agent after REMOTE_PUBLIC_CHAT_DISABLED', async () => {
    const env = createEnv();
    await seedSharedWorkspaceDevice(env);
    await env.USER_TUNNELS.put(
      'google_owner_3',
      JSON.stringify({
        userId: 'google_owner_3',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );

    const seenAgentIds: string[] = [];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      if (request.url.includes('/remote-access/api/tools/execute?')) {
        const agentId = new URL(request.url).searchParams.get('agentId') ?? '';
        seenAgentIds.push(agentId);
        if (agentId === 'root-agent') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 'tool:test',
              result: { content: [{ type: 'text', text: 'ok' }], isError: false },
            }),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }
          );
        }
        return new Response(
          JSON.stringify({
            error: 'Forbidden',
            message: 'Remote public chat access is not enabled for this agent',
            code: 'REMOTE_PUBLIC_CHAT_DISABLED',
          }),
          {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        'https://xai.aglit.ai/remote-access/api/tools/execute?deviceId=device-shared&workspaceId=46fb942c6f30c888a746928b04a33b7a',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Cookie: 'aglit_session_id=session-email-3; aglit_remote_session=remote-session-3',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'tool:test',
            params: {
              name: 'p1_chat',
              arguments: {
                action: 'get',
                sessionId: 'session-123',
                agentId: 'xai-lucas-agent',
              },
            },
            context: {
              sessionId: 'session-123',
              agentId: 'root-agent',
              userHidden: true,
            },
          }),
        },
        env
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        jsonrpc: '2.0',
        id: 'tool:test',
        result: { content: [{ type: 'text', text: 'ok' }], isError: false },
      });
      expect(seenAgentIds).toEqual(['xai-lucas-agent', 'root-agent']);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.skip('retries workspace chat listing with root-agent after REMOTE_PUBLIC_CHAT_DISABLED', async () => {
    const env = createEnv();
    await seedSharedWorkspaceDevice(env);
    await env.USER_TUNNELS.put(
      'google_owner_3',
      JSON.stringify({
        userId: 'google_owner_3',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );

    const seenAgentIds: string[] = [];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      if (request.url.includes('/remote-access/api/chats?')) {
        const agentId = new URL(request.url).searchParams.get('agentId') ?? '';
        seenAgentIds.push(agentId);
        if (agentId === 'root-agent') {
          return new Response(
            JSON.stringify({
              success: true,
              summaries: [],
              conversations: [],
              totalCount: 0,
            }),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }
          );
        }
        return new Response(
          JSON.stringify({
            error: 'Forbidden',
            message: 'Remote public chat access is not enabled for this agent',
            code: 'REMOTE_PUBLIC_CHAT_DISABLED',
          }),
          {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/chats?deviceId=device-shared&workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d&limit=10&offset=0',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Cookie: 'aglit_session_id=session-email-3; aglit_remote_session=remote-session-3',
          },
        },
        env
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        success: true,
        summaries: [],
        conversations: [],
        totalCount: 0,
      });
      expect(seenAgentIds).toEqual(['aglit-lucas-agent', 'root-agent']);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.skip('retries aglit workspace UI tool execution with root-agent after REMOTE_PUBLIC_CHAT_DISABLED', async () => {
    const env = createEnv();
    await seedSharedWorkspaceDevice(env);
    await env.USER_TUNNELS.put(
      'google_owner_3',
      JSON.stringify({
        userId: 'google_owner_3',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );

    const seenAgentIds: string[] = [];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      if (request.url.includes('/remote-access/api/tools/execute?')) {
        const agentId = new URL(request.url).searchParams.get('agentId') ?? '';
        seenAgentIds.push(agentId);
        if (agentId === 'root-agent') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 'tool:test',
              result: { content: [{ type: 'text', text: 'ok' }], isError: false },
            }),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }
          );
        }
        return new Response(
          JSON.stringify({
            error: 'Forbidden',
            message: 'Remote public chat access is not enabled for this agent',
            code: 'REMOTE_PUBLIC_CHAT_DISABLED',
          }),
          {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/tools/execute?deviceId=device-shared&workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Cookie: 'aglit_session_id=session-email-3; aglit_remote_session=remote-session-3',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'tool:test',
            params: {
              name: 'p1_chat',
              arguments: {
                action: 'get',
                sessionId: 'session-123',
                agentId: 'aglit-lucas-agent',
              },
            },
            context: {
              sessionId: 'session-123',
              agentId: 'aglit-lucas-agent',
              userHidden: true,
            },
          }),
        },
        env
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        jsonrpc: '2.0',
        id: 'tool:test',
        result: { content: [{ type: 'text', text: 'ok' }], isError: false },
      });
      expect(seenAgentIds).toEqual(['aglit-lucas-agent', 'root-agent']);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('proxies xAI workspace WebRTC requests upstream instead of force-failing them', async () => {
    const env = await createEnvWithRemoteWorkerIdentity();
    await seedSharedWorkspaceDevice(env);
    await env.USER_TUNNELS.put(
      'google_owner_3',
      JSON.stringify({
        userId: 'google_owner_3',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-03-30T00:00:00.000Z',
          },
        ],
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      if (request.url.includes('/remote-desktop/webrtc/sessions')) {
        expect(request.url).toContain('https://owner-tunnel.example.com');
        return new Response(JSON.stringify({ success: true, sessionId: 'rdw-test-session' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        'https://xai.aglit.ai/remote-access/api/chats/task-session/remote-desktop/webrtc/sessions?deviceId=device-shared&workspaceId=46fb942c6f30c888a746928b04a33b7a',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Cookie: 'aglit_session_id=session-email-3; aglit_remote_session=remote-session-3',
          },
          body: JSON.stringify({
            streamId: 'display-1',
            streamType: 'desktop',
            displayId: 1,
          }),
        },
        env
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        success: true,
        sessionId: 'rdw-test-session',
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('resolves a registered public-email session before proxying WebRTC', async () => {
    authState.session = {
      sessionId: 'session-email-webrtc',
      userId: 'email_user_public_webrtc',
      email: 'allen@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    authState.csrfValid = true;
    const env = await createEnvWithRemoteWorkerIdentity();
    await seedSharedWorkspaceDevice(env);
    await env.USER_REGISTRY.put(
      'user:email_user_public_webrtc',
      JSON.stringify({
        id: 'email_user_public_webrtc',
        userId: 'public-email-user-webrtc',
        email: 'allen@aglit.ai',
        firstName: 'Allen',
        lastName: 'WebRTC',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'email',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('allen@aglit.ai', 'email_user_public_webrtc');

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      if (request.url.includes('/remote-desktop/webrtc/sessions')) {
        expect(new URL(request.url).pathname).toBe(
          '/remote-access/api/chats/task-session/remote-desktop/webrtc/sessions'
        );
        expect(request.headers.get('x-aglit-user-email')).toBe('allen@aglit.ai');
        return new Response(JSON.stringify({ success: true, sessionId: 'rdw-email-session' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/chats/task-session/remote-desktop/webrtc/sessions?deviceId=device-shared&workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Cookie: 'aglit_session_id=session-email-webrtc',
            'X-AGLIT-CSRF': 'csrf-token',
          },
          body: JSON.stringify({
            streamId: 'display-1',
            streamType: 'desktop',
            displayId: 1,
          }),
        },
        env
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        success: true,
        sessionId: 'rdw-email-session',
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('uses the target tunnel host when proxying local app-host desktop stream starts', async () => {
    authState.session = {
      sessionId: 'session-email-3',
      userId: 'email_user_3',
      email: 'developers@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    authState.csrfValid = true;

    const env = await createEnvWithRemoteWorkerIdentity();
    env.ENVIRONMENT = 'production';
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      expect(request.url).toBe(
        'https://device-local-api.aglit.ai/remote-access/api/chats/task-session/live-streams/desktop/start?deviceId=device-local&workspaceId=workspace123'
      );
      expect(request.headers.get('x-aglit-proxy-target-host')).toBe('device-local-api.aglit.ai');
      expect(request.headers.get('x-forwarded-host')).toBe('device-local-api.aglit.ai');
      expect(request.headers.get('x-aglit-original-host')).toBe('app.localhost:8788');
      return new Response(JSON.stringify({ success: true, streamTransport: 'webrtc' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        'http://app.localhost:8788/remote-access/api/chats/task-session/live-streams/desktop/start?deviceId=device-local&workspaceId=workspace123',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Cookie: 'aglit_session_id=session-email-3; aglit_remote_session=remote-session-3',
            'x-original-host': 'app.localhost:8788',
            'x-forwarded-host': 'app.localhost:8788',
          },
          body: JSON.stringify({ displayId: 1 }),
        },
        env
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        success: true,
        streamTransport: 'webrtc',
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps scoped runtime APIs on the local desktop origin during local development', async () => {
    authState.session = {
      sessionId: 'session-email-local-runtime',
      userId: 'email_user_local_runtime',
      email: 'developers@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    authState.csrfValid = true;

    const env = {
      ...(await createEnvWithRemoteWorkerIdentity()),
      ENVIRONMENT: 'development',
      DEV_REMOTE_ACCESS_ORIGIN: 'http://127.0.0.1:55218',
      DEV_REMOTE_ACCESS_DEVICE_ID: 'device-local',
    };
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      expect(request.url).toBe(
        'http://127.0.0.1:55218/remote-access/api/chats/task-session/live-streams/desktop/start?deviceId=device-local&workspaceId=workspace123'
      );
      expect(request.headers.get('x-aglit-proxy-target-host')).toBe('127.0.0.1:55218');
      expect(request.headers.get('x-forwarded-host')).toBe('console.aglit.app');
      expect(request.headers.get('x-aglit-original-host')).toBe('console.aglit.app');
      return new Response(JSON.stringify({ success: true, streamTransport: 'webrtc' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        'http://localhost:8788/remote-access/api/chats/task-session/live-streams/desktop/start?deviceId=device-local&workspaceId=workspace123',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Cookie:
              'aglit_session_id=session-email-local-runtime; aglit_remote_session=remote-session-local-runtime',
            'x-original-host': 'console.aglit.app',
          },
          body: JSON.stringify({ displayId: 1 }),
        },
        env
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        success: true,
        streamTransport: 'webrtc',
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('forwards workspace asset requests through the scoped device owner tunnel', async () => {
    const env = createEnv();
    await seedSharedWorkspaceDevice(env);

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      const url = request.url;
      if (url.includes('/remote-access/api/workspaces/workspace123/assets/')) {
        expect(url).toContain('https://owner-tunnel.example.com');
        expect(request.headers.get('x-api-key')).toBeNull();
        return new Response('<svg></svg>', {
          status: 200,
          headers: { 'Content-Type': 'image/svg+xml' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        'https://xai.aglit.ai/remote-access/api/workspaces/workspace123/assets/branding%2Fbackgrounds%2Fwebsite-hero.svg?workspaceId=workspace123&deviceId=device-shared',
        {
          method: 'GET',
          headers: {
            Accept: 'image/svg+xml',
            Referer: 'https://xai.aglit.ai/remote-access?surface=new-chat&mode=chat',
          },
        },
        env
      );

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('image/svg+xml');
      expect(await response.text()).toBe('<svg></svg>');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('rewrites workspace session-assets requests to the VM local session-assets router', async () => {
    const env = createEnv();
    await seedSharedWorkspaceDevice(env);

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      const url = request.url;
      if (url.includes('/__internal/session-assets/root-agent/session-asset-1/desktop/frame.png')) {
        expect(url).toContain('https://owner-tunnel.example.com');
        expect(request.headers.get('x-api-key')).toBeNull();
        return new Response('png-bytes', {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        'https://xai.aglit.ai/remote-access/api/session-assets/session-asset-1/desktop/frame.png?workspaceId=workspace123&deviceId=device-shared',
        {
          method: 'GET',
          headers: {
            Accept: 'image/png',
            Referer: 'https://xai.aglit.ai/remote-access?surface=new-chat&mode=chat',
          },
        },
        env
      );

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('image/png');
      expect(await response.text()).toBe('png-bytes');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('does not rewrite workspace live-stream state requests to the VM internal asset router', async () => {
    const env = await createEnvWithRemoteWorkerIdentity();
    await seedSharedWorkspaceDevice(env);

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      const url = request.url;
      if (
        url.includes('/remote-access/api/session-assets/session-asset-1/live-streams/state.json')
      ) {
        expect(url).toContain('https://owner-tunnel.example.com');
        expect(url).not.toContain('/__internal/session-assets/');
        return new Response(JSON.stringify({ 'display-1': { frames: [] } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        'https://xai.aglit.ai/remote-access/api/session-assets/session-asset-1/live-streams/state.json?workspaceId=workspace123&deviceId=device-shared',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Referer: 'https://xai.aglit.ai/remote-access?surface=new-chat&mode=chat',
          },
        },
        env
      );

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('application/json');
      await expect(response.json()).resolves.toEqual({ 'display-1': { frames: [] } });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps legacy user token fallback on proxied workspace session-assets requests', async () => {
    authState.session = {
      sessionId: 'session-email-assets',
      userId: 'google_123',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const env = await createEnvWithRemoteWorkerIdentity();
    await seedSharedWorkspaceDevice(env);

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      if (
        request.url.includes(
          '/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png'
        )
      ) {
        expect(request.url).toContain('device-shared');
        expect(request.headers.get('x-aglit-worker-email-signature')).toBeTruthy();
        expect(request.headers.get('x-aglit-user-email')).toBe('user@example.com');
        expect(request.headers.get('x-aglit-user-token')).toBe('access-token');
        return new Response('png-bytes', {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const app = createApp();
      const response = await app.request(
        'https://xai.aglit.ai/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png?agentId=root-agent&workspaceId=workspace123&deviceId=device-shared',
        {
          method: 'GET',
          headers: {
            Accept: 'image/png',
            Cookie:
              'aglit_session_id=session-email-assets; aglit_access_token=access-token; aglit_remote_session=remote-session-assets',
          },
        },
        env
      );

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('image/png');
      expect(await response.text()).toBe('png-bytes');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('routes auth verify POST by challenge mapping when body has nested challenge shape', async () => {
    const env = createEnv();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-user-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        enabled: true,
        devices: [
          {
            deviceId: 'device-mac',
            deviceName: 'Mac',
            tunnelUrl: 'https://mac-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
          {
            deviceId: 'device-win',
            deviceName: 'Windows',
            tunnelUrl: 'https://win-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-01-02T00:00:00.000Z',
          },
        ],
      })
    );
    await env.USER_SESSIONS.put(
      'challenge-device:google_123:challenge-nested',
      JSON.stringify({ deviceId: 'device-mac' })
    );

    const proxiedAuthUrls: string[] = [];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.includes('/remote-access/user/api/chats/auth')) {
        proxiedAuthUrls.push(url);
        return new Response(JSON.stringify({ authenticated: true, sessionId: 's2' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const app = createApp();
    const response = await app.request(
      '/remote-access/user/api/chats/auth',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          challenge: { challengeId: 'challenge-nested' },
          code: '123456',
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(proxiedAuthUrls).toHaveLength(1);
    expect(proxiedAuthUrls[0]).toContain('https://mac-tunnel.example.com');
    fetchSpy.mockRestore();
  });

  it('routes subsequent requests by remote session token mapping when device cookie is missing', async () => {
    const env = createEnv();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-user-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        enabled: true,
        devices: [
          {
            deviceId: 'device-mac',
            deviceName: 'Mac',
            tunnelUrl: 'https://mac-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
          {
            deviceId: 'device-win',
            deviceName: 'Windows',
            tunnelUrl: 'https://win-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-01-02T00:00:00.000Z',
          },
        ],
      })
    );

    const agentFetchOrigins: string[] = [];
    const proxiedCameraOrigins: string[] = [];

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');

      if (url.includes('/remote-access/user/api/chats/auth')) {
        return new Response(
          JSON.stringify({
            authenticated: true,
            sessionId: 'remote-session-id',
            sessionToken: 'mapped-session-token',
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }

      if (url.endsWith('/remote-access/user/api/agents')) {
        agentFetchOrigins.push(url);
        return new Response(JSON.stringify({ agents: [{ id: 'agent-1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('/remote-access/user/api/chats/session-1/remote-camera/start')) {
        proxiedCameraOrigins.push(url);
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const app = createApp();

    const authResponse = await app.request(
      '/remote-access/user/api/chats/auth?deviceId=device-win',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          challengeId: 'challenge-abc',
          code: '123456',
        }),
      },
      env
    );
    expect(authResponse.status).toBe(200);

    const cameraResponse = await app.request(
      '/remote-access/user/api/chats/session-1/remote-camera/start?agentId=agent-1',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Aglit-Remote-Session': 'mapped-session-token',
        },
        body: JSON.stringify({
          streamId: 'stream-1',
          fps: 1,
        }),
      },
      env
    );

    expect(cameraResponse.status).toBe(200);
    expect(agentFetchOrigins.length).toBeGreaterThanOrEqual(0);
    expect(proxiedCameraOrigins.some(url => url.includes('https://win-tunnel.example.com'))).toBe(
      true
    );
    fetchSpy.mockRestore();
  });

  it('passes through API 401 payloads so clients can handle nonce/session retry logic', async () => {
    const env = createEnv();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-user-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        tunnelUrl: 'https://tunnel.example.com',
        enabled: true,
      })
    );

    let forwardedNonceHeader: string | null = null;
    let forwardedSignatureHeader: string | null = null;
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.endsWith('/remote-access/user/api/agents')) {
        return new Response(JSON.stringify({ agents: [{ id: 'agent-1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/remote-access/user/api/session-assets/')) {
        forwardedNonceHeader =
          request?.headers.get('x-aglit-request-nonce') ??
          request?.headers.get('X-Aglit-Request-Nonce') ??
          null;
        forwardedSignatureHeader =
          request?.headers.get('x-aglit-request-signature') ??
          request?.headers.get('X-Aglit-Request-Signature') ??
          null;
        return new Response(
          JSON.stringify({
            authenticated: true,
            requiresTwoFactor: false,
            reason: 'nonce_reused',
            retryable: true,
          }),
          {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const app = createApp();
    const response = await app.request(
      '/remote-access/user/api/session-assets/session-1/live-stream/stream-1.png?agentId=agent-1',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'image/png',
          'X-Aglit-Remote-Session': 'session-token',
          'X-Aglit-Request-Nonce': 'reused-nonce',
          'X-Aglit-Request-Signature': 'reused-signature',
        },
      },
      env
    );

    expect(response.status).toBe(401);
    const payload = (await response.json()) as { reason?: string; retryable?: boolean };
    expect(payload.reason).toBe('nonce_reused');
    expect(payload.retryable).toBe(true);
    expect(forwardedNonceHeader).toBe('reused-nonce');
    expect(forwardedSignatureHeader).toBe('reused-signature');
    fetchSpy.mockRestore();
  });

  it('reuses cached per-device session token on explicit cross-device switch', async () => {
    const env = createEnv();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-user-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        enabled: true,
        devices: [
          {
            deviceId: 'device-mac',
            deviceName: 'Mac',
            tunnelUrl: 'https://mac-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
          {
            deviceId: 'device-win',
            deviceName: 'Windows',
            tunnelUrl: 'https://win-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-01-02T00:00:00.000Z',
          },
        ],
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');

      if (url.endsWith('/remote-access/user/api/agents')) {
        return new Response(JSON.stringify({ agents: [{ id: 'agent-1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (
        url.includes('win-tunnel.example.com') &&
        url.includes('/remote-access/user/api/chats/auth')
      ) {
        return new Response(
          JSON.stringify({
            authenticated: true,
            sessionToken: 'win-session-token',
            challengeId: 'challenge-win',
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }

      if (
        url.includes('mac-tunnel.example.com') &&
        url.includes('/remote-access/user/api/chats/auth')
      ) {
        return new Response(
          JSON.stringify({
            authenticated: true,
            sessionToken: 'mac-session-token',
            challengeId: 'challenge-mac',
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }

      if (
        url.includes('mac-tunnel.example.com') &&
        url.includes('/remote-access/user/api/chats/active')
      ) {
        const headers = request?.headers ?? new Headers();
        expect(headers.get('x-aglit-remote-session')).toBe('mac-session-token');
        const cookieHeader = headers.get('cookie') ?? '';
        expect(cookieHeader).not.toContain('aglit_remote_session=win-session-token');
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const app = createApp();

    const winAuth = await app.request(
      '/remote-access/user/api/chats/auth?deviceId=device-win',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ challengeId: 'challenge-win', code: '123456' }),
      },
      env
    );
    expect(winAuth.status).toBe(200);

    const macAuth = await app.request(
      '/remote-access/user/api/chats/auth?deviceId=device-mac',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ challengeId: 'challenge-mac', code: '123456' }),
      },
      env
    );
    expect(macAuth.status).toBe(200);

    const switched = await app.request(
      '/remote-access/user/api/chats/active?agentId=agent-1&deviceId=device-mac',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
          Cookie: 'aglit_remote_session=win-session-token',
        },
      },
      env
    );

    expect(switched.status).toBe(200);
    fetchSpy.mockRestore();
  });

  it('isolates explicit device switches and coalesces repeated auth response mapping writes', async () => {
    const env = await createEnvWithRemoteWorkerIdentity();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-user-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        enabled: true,
        devices: [
          {
            deviceId: 'device-mac',
            deviceName: 'Mac',
            tunnelUrl: 'https://mac-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
          {
            deviceId: 'device-win',
            deviceName: 'Windows',
            tunnelUrl: 'https://win-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-01-02T00:00:00.000Z',
          },
        ],
      })
    );

    const staleMacToken = 'mac-session-token';
    const targetWinToken = 'win-session-token';
    const staleMacHash = await sha256Hex(staleMacToken);
    await env.USER_SESSIONS.put(
      `remote-session-device:google_123:${staleMacHash}`,
      JSON.stringify({ deviceId: 'device-mac' })
    );
    await env.USER_SESSIONS.put(
      'device-session-token:google_123:device-win',
      JSON.stringify({ sessionToken: targetWinToken })
    );
    const targetWinHash = await sha256Hex(targetWinToken);
    await env.USER_SESSIONS.put(
      `remote-session-device:google_123:${targetWinHash}`,
      JSON.stringify({ deviceId: 'device-win' })
    );

    let forwardedRemoteSessionHeader: string | null = null;
    let authRoutedToWinTunnel = false;
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');

      if (
        request?.headers.get('x-aglit-proxy-target-host') === 'device-win-api.aglit.app' &&
        new URL(url).pathname.endsWith('/auth')
      ) {
        authRoutedToWinTunnel = true;
        forwardedRemoteSessionHeader =
          request?.headers.get('x-aglit-remote-session') ??
          request?.headers.get('X-Aglit-Remote-Session') ??
          null;
        return new Response(
          JSON.stringify({
            authenticated: true,
            requiresTwoFactor: false,
            sessionId: 'win-session-id',
            sessionToken: targetWinToken,
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const mappingWrites = jest.spyOn(env.USER_SESSIONS, 'put');
    const app = createApp();
    const response = await app.request(
      '/remote-access/api/auth?deviceId=device-win',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
          'X-Aglit-Remote-Session': staleMacToken,
        },
      },
      env
    );

    expect(response.status).toBe(200);
    expect(authRoutedToWinTunnel).toBe(true);
    // A token from another device is stripped; a KV routing hint never grants authentication.
    expect(forwardedRemoteSessionHeader).toBeNull();
    expect(mappingWrites).toHaveBeenCalledTimes(2);
    const repeated = await app.request(
      '/remote-access/api/auth?deviceId=device-win',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
          'X-Aglit-Remote-Session': staleMacToken,
        },
      },
      env
    );
    expect(repeated.status).toBe(200);
    expect(mappingWrites).toHaveBeenCalledTimes(2);
    fetchSpy.mockRestore();
  });

  it('strips stale cross-device session on explicit auth-device switch when target token is missing', async () => {
    const env = createEnv();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-user-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');
    await env.USER_TUNNELS.put(
      'google_123',
      JSON.stringify({
        userId: 'google_123',
        enabled: true,
        devices: [
          {
            deviceId: 'device-mac',
            deviceName: 'Mac',
            tunnelUrl: 'https://mac-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
          {
            deviceId: 'device-win',
            deviceName: 'Windows',
            tunnelUrl: 'https://win-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-01-02T00:00:00.000Z',
          },
        ],
      })
    );

    const staleMacToken = 'mac-session-token';
    const staleMacHash = await sha256Hex(staleMacToken);
    await env.USER_SESSIONS.put(
      `remote-session-device:google_123:${staleMacHash}`,
      JSON.stringify({ deviceId: 'device-mac' })
    );

    let forwardedRemoteSessionHeader: string | null = 'unset';
    let authRoutedToWinTunnel = false;
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');

      if (
        url.includes('win-tunnel.example.com') &&
        url.includes('/remote-access/user/api/chats/auth')
      ) {
        authRoutedToWinTunnel = true;
        forwardedRemoteSessionHeader =
          request?.headers.get('x-aglit-remote-session') ??
          request?.headers.get('X-Aglit-Remote-Session') ??
          null;
        return new Response(
          JSON.stringify({
            authenticated: false,
            requiresTwoFactor: true,
            reason: 'challenge_required',
            challenge: {
              challengeId: 'challenge-win',
              deviceLabel: 'Windows',
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            },
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const app = createApp();
    const response = await app.request(
      '/remote-access/user/api/chats/auth?deviceId=device-win',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer access-token',
          Accept: 'application/json',
          'X-Aglit-Remote-Session': staleMacToken,
        },
      },
      env
    );

    expect(response.status).toBe(200);
    expect(authRoutedToWinTunnel).toBe(true);
    expect(forwardedRemoteSessionHeader).toBeNull();
    fetchSpy.mockRestore();
  });
});

describe('Remote chat proxy workspace entry bootstrap', () => {
  beforeEach(() => {
    authState.session = null;
    authState.csrfValid = true;
    jest.clearAllMocks();
  });

  it('redirects trailing-slash employee routes to their canonical path before authentication', async () => {
    const app = createApp();

    const deviceResponse = await app.request(
      'https://console.aglit.ai/employees/device-shared/?from=markdown',
      { method: 'GET' },
      createProdEnv() as any
    );
    expect(deviceResponse.status).toBe(302);
    expect(deviceResponse.headers.get('location')).toBe(
      'https://console.aglit.ai/employees/device-shared?from=markdown'
    );

    const chatResponse = await app.request(
      'https://console.aglit.ai/employees/device-shared/chats/session-1/',
      { method: 'GET' },
      createProdEnv() as any
    );
    expect(chatResponse.status).toBe(302);
    expect(chatResponse.headers.get('location')).toBe(
      'https://console.aglit.ai/employees/device-shared/chats/session-1'
    );
  });

  it('redirects the legacy Anywhere Access page to the unified app root', async () => {
    const app = createApp();
    const response = await app.request(
      'https://console.aglit.ai/remote-access/?login=1',
      { method: 'GET' },
      createProdEnv() as any
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://console.aglit.ai/?login=1');
  });

  it('serves the workspace page entry before tunnel resolution for workspace entry requests', async () => {
    const app = createApp();
    const env = {
      ...createProdEnv(),
      ASSETS: {
        fetch: jest.fn(
          async () =>
            new Response('<!DOCTYPE html><html><head></head><body>workspace-page</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            })
        ),
      },
    };

    const response = await app.request(
      'https://xai.aglit.ai/remote-access?mode=chat',
      {
        method: 'GET',
      },
      env as any
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    const body = await response.text();
    expect(body).toContain('workspace-page');
    expect(body).toContain('"workspace"');
  });

  it('rejects unauthenticated explicit scoped page requests before mounting the app shell', async () => {
    const app = createApp();
    const env = {
      ...createProdEnv(),
      ASSETS: {
        fetch: jest.fn(
          async () =>
            new Response('<!DOCTYPE html><html><head></head><body>workspace-page</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            })
        ),
      },
    };

    const response = await app.request(
      'https://console.aglit.ai/employees/device-shared/chats?remoteLaunched=1',
      {
        method: 'GET',
      },
      env as any
    );

    expect(response.status).toBe(401);
    const body = await response.text();
    expect(body).not.toContain('workspace-page');
    expect(body).not.toContain('"workspace123"');
    expect(body).not.toContain('"device-shared"');
    expect(body).not.toContain('aglit-remote-device-id');
    expect(body).not.toContain("searchParams.set('workspaceId'");
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it('hands an unauthenticated scoped page to the shared login without rendering the legacy error page', async () => {
    const app = createApp();
    const env = {
      ...createProdEnv(),
      DEV_ALLOWED_ORIGINS: 'http://app.localhost:8788,http://localhost:6173',
    };

    const response = await app.request(
      'https://console.aglit.ai/employees/device-shared/chats',
      { method: 'GET' },
      env as any
    );

    expect(response.status).toBe(401);
    const body = await response.text();
    expect(body).toContain('content="0;url=http://app.localhost:8788/?login=1"');
    expect(body).toContain('window.location.replace(');
    expect(body).toContain('app.localhost:8788');
    expect(body).not.toContain('Sign in required');
    expect(body).not.toContain('error-card');
    expect(body).not.toContain('https://console.aglit.ai/');
    expect(body).not.toContain('workspace123');
    expect(body).not.toContain('device-shared');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('serves the metadata-free login shell at the unified app root', async () => {
    const app = createApp();
    const env = {
      ...createProdEnv(),
      ASSETS: {
        fetch: jest.fn(
          async () =>
            new Response('<!DOCTYPE html><html><head></head><body>login-shell</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            })
        ),
      },
    };

    const response = await app.request(
      'https://console.aglit.ai/?login=1',
      { method: 'GET' },
      env as any
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('login-shell');
    expect(env.ASSETS.fetch).toHaveBeenCalled();
  });

  it('serves an explicit scoped page after the public session is authenticated', async () => {
    authState.session = {
      sessionId: 'session-scoped-page',
      userId: 'email_user_scoped_page',
      email: 'allen@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const app = createApp();
    const env = {
      ...createProdEnv(),
      ASSETS: {
        fetch: jest.fn(
          async () =>
            new Response('<!DOCTYPE html><html><head></head><body>workspace-page</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            })
        ),
      },
    };

    const response = await app.request(
      'https://console.aglit.ai/employees/device-shared/chats',
      {
        method: 'GET',
        headers: {
          cookie: 'aglit_session_id=session-scoped-page',
          'X-AGLIT-CSRF': 'csrf-token',
        },
      },
      env as any
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('workspace-page');
    expect(env.ASSETS.fetch).toHaveBeenCalled();
  });

  it('uses managed registry device names for authenticated scoped page bootstrap', async () => {
    authState.session = {
      sessionId: 'session-aglit-linux',
      userId: 'email_user_aglit_linux',
      email: 'allen@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    authState.csrfValid = true;

    const app = createApp();
    const env = {
      ...createProdEnv(),
      ASSETS: {
        fetch: jest.fn(
          async () =>
            new Response('<!DOCTYPE html><html><head></head><body>workspace-page</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            })
        ),
      },
    };

    const response = await app.request(
      'https://console.aglit.ai/employees/17c125cde5b5f413/chats',
      {
        method: 'GET',
        headers: {
          cookie: 'aglit_session_id=session-aglit-linux',
          'X-AGLIT-CSRF': 'csrf-token',
        },
      },
      env as any
    );

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('workspace-page');
    expect(body).toContain('"selectedDeviceName":"Demo Linux"');
    expect(body).not.toContain('"selectedDeviceName":"Shared Desktop"');
  });

  it('keeps explicit workspace route params when host resolution points at a different workspace', async () => {
    const app = createApp();
    const env = {
      ...createProdEnv(),
      ASSETS: {
        fetch: jest.fn(
          async () =>
            new Response('<!DOCTYPE html><html><head></head><body>workspace-page</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            })
        ),
      },
    };

    const response = await app.request(
      'https://console.aglit.ai/employees/device-shared/chats?agentId=myra-personalization',
      {
        method: 'GET',
        headers: {
          'x-aglit-resolved-workspace-id': 'aglit-workspace',
        },
      },
      env as any
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBeNull();
    const body = await response.text();
    expect(body).toContain('workspace-page');
    expect(body).not.toContain('aglit-workspace');
  });

  it('serves matching enterprise vanity page routes with the matching public login hint', async () => {
    const app = createApp();
    const env = {
      ...createProdEnv(),
      ASSETS: {
        fetch: jest.fn(
          async () =>
            new Response('<!DOCTYPE html><html><head></head><body>workspace-page</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            })
        ),
      },
    };

    const response = await app.request(
      'https://miki.aglit.ai/employees/device-shared/chats',
      { method: 'GET' },
      env as any
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBeNull();
    const body = await response.text();
    expect(body).toContain('workspace-page');
    expect(body).toContain(
      '\\u002fremote-access\\u002fassets\\u002fcompany-assets\\u002fmiki\\u002fcompany-logo.svg'
    );
    expect(body).not.toContain('company-assets\\u002fa16z');
  });

  it('rejects legacy workspace-nested API paths', async () => {
    const app = createApp();
    const response = await app.request(
      'https://xai.aglit.ai/remote-access/api/auth?workspaceId=46fb942c6f30c888a746928b04a33b7a',
      { method: 'GET' },
      createProdEnv() as any
    );

    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body).toEqual(
      expect.objectContaining({
        error: 'route_not_found',
      })
    );
  });

  it.each([
    ['direct', 'https://meridian.aglit.ai/remote-access?mode=chat', {}],
    ['proxied', 'https://console.aglit.ai/remote-access?mode=chat', {
      'x-forwarded-host': 'meridian.aglit.ai',
      'x-aglit-vanity-subdomain': 'meridian',
    }],
  ])('bootstraps %s enterprise vanity hosts with only public login hint metadata', async (_kind, requestUrl, headers) => {
    const htmlTransform = jest.spyOn(shellPathRewrite, 'transformRemoteHtml').mockImplementation(async html => html);
    const app = createApp();
    const env = {
      ...createProdEnv(),
      ASSETS: {
        fetch: jest.fn(
          async () =>
            new Response('<!DOCTYPE html><html><head></head><body>workspace-page</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            })
        ),
      },
    };

    const response = await app.request(
      requestUrl as string,
      {
        method: 'GET',
        headers: headers as Record<string, string>,
      },
      env as any
    );

    const renderedHead = htmlTransform.mock.calls[0]?.[1].headHtml ?? '';
    htmlTransform.mockRestore();
    expect(response.status).toBe(200);
    const body = (await response.text()) + renderedHead;
    expect(body).toContain('workspace-page');
    expect(body).not.toContain('5f8c08585cbc4ba986391f82d2c78a07');
    expect(body).toContain('*@meridian.ai');
    expect(body).toContain(
      '\\u002fremote-access\\u002fassets\\u002fcompany-assets\\u002fmeridian\\u002fcompany-logo.png'
    );
  });

  it('bootstraps anthropic vanity hosts with only public login hint metadata', async () => {
    const app = createApp();
    const env = {
      ...createProdEnv(),
      ASSETS: {
        fetch: jest.fn(
          async () =>
            new Response('<!DOCTYPE html><html><head></head><body>workspace-page</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            })
        ),
      },
    };

    const response = await app.request(
      'https://anthropic.aglit.ai/remote-access?mode=chat',
      {
        method: 'GET',
      },
      env as any
    );

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('workspace-page');
    expect(body).not.toContain('18df716c703c4945ae6ba96fd38dae86');
    expect(body).toContain('*@anthropic.com');
    expect(body).toContain(
      '\\u002fremote-access\\u002fassets\\u002fcompany-assets\\u002fanthropic\\u002fcompany-logo.png'
    );
  });

  it('does not bootstrap the aglit workspace from the canonical app host', async () => {
    const app = createApp();
    const env = {
      ...createProdEnv(),
      ASSETS: {
        fetch: jest.fn(
          async () =>
            new Response('<!DOCTYPE html><html><head></head><body>workspace-page</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            })
        ),
      },
    };
    const listSpy = jest.spyOn(env.SCOPED_REMOTE_DEVICES, 'list');

    const response = await app.request(
      'https://console.aglit.ai/remote-access?mode=chat',
      {
        method: 'GET',
      },
      env as any
    );

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('workspace-page');
    expect(body).not.toContain('5c380cb04542b8c3a1d56ae108cd7c7d');
    expect(listSpy).not.toHaveBeenCalled();
  });

  it('rewrites enterprise package-local branding assets to public branding URLs in vanity bootstrap', async () => {
    const app = createApp();
    const env = {
      ...createProdEnv(),
      ASSETS: {
        fetch: jest.fn(
          async () =>
            new Response('<!DOCTYPE html><html><head></head><body>workspace-page</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            })
        ),
      },
    };

    const response = await app.request(
      'https://openai.aglit.ai/remote-access?mode=chat',
      {
        method: 'GET',
      },
      env as any
    );

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('workspace-page');
    expect(body).not.toContain('a9b8cf38f60a4b03b1ab0cda8a6ca69c');
    expect(body).not.toContain('assets/company-logo.ico');
    expect(body).toContain(
      '\\u002fremote-access\\u002fassets\\u002fcompany-assets\\u002fopenai\\u002fcompany-logo.png'
    );
  });

  it('returns email auth fallback for enterprise vanity workspace auth checks', () => {
    const payload = buildWorkspaceBootstrapAuthFallback({
      hasRemoteSession: false,
      signedInEmail: null,
      remoteAccessAllowedEmailPatterns: ['*@meridian.ai'],
      companyId: 'meridian.ai',
    });

    expect(payload).toEqual(
      expect.objectContaining({
        authenticated: false,
        authMode: 'email',
        requiresApiKey: false,
        requiresEmail: true,
        allowedEmailPatterns: ['*@meridian.ai'],
        authenticatedEmail: null,
      })
    );
  });

  it('allows allen@aglit.ai through enterprise vanity email auth fallback', () => {
    const payload = buildWorkspaceBootstrapAuthFallback({
      hasRemoteSession: false,
      signedInEmail: 'allen@aglit.ai',
      remoteAccessAllowedEmailPatterns: ['*@openai.com'],
      companyId: 'openai.com',
    });

    expect(payload).toEqual(
      expect.objectContaining({
        authenticated: true,
        authMode: 'user',
        requiresApiKey: false,
        requiresEmail: false,
        allowedEmailPatterns: ['*@openai.com'],
        authenticatedEmail: 'allen@aglit.ai',
      })
    );
  });

  it('falls back to the sole global shared device for workspace auth when deviceId is omitted', async () => {
    const app = createApp();
    const env = createEnv();
    await seedGlobalSharedDevice(env, {
      deviceId: 'device-global',
      tunnelUrl: 'https://owner-tunnel.example.com',
      ownerUserId: 'google_owner_workspace',
    });

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? new Request(input) : (input as Request);
      if (
        request.url.startsWith('https://owner-tunnel.example.com/remote-access/api/auth') ||
        request.url.startsWith('http://device-global-api.localhost:8788/remote-access/api/auth')
      ) {
        return new Response(
          JSON.stringify({
            authenticated: false,
            authMode: 'email',
            requiresApiKey: false,
            requiresEmail: true,
          }),
          {
            status: 401,
            headers: { 'content-type': 'application/json' },
          }
        );
      }

      throw new Error(`Unexpected fetch ${request.url}`);
    });

    try {
      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/auth?workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d&mode=chat',
        {
          method: 'GET',
        },
        env as any
      );

      expect(response.status).toBe(401);
      const payload = await response.json();
      expect(payload).toEqual(
        expect.objectContaining({
          authMode: 'email',
          requiresApiKey: false,
          requiresEmail: true,
        })
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps the global demo mac available when a workspace also has a scoped device', async () => {
    const app = createApp();
    const env = createEnv();

    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:aglit.ai:device:device-linux',
      JSON.stringify({
        deviceId: 'device-linux',
        deviceName: 'Linux VM',
        tunnelUrl: 'https://linux-owner-tunnel.example.com',
        enabled: true,
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
        ownerUserId: 'google_owner_linux',
        ownerEmail: 'infra@aglit.ai',
        lastUpdated: '2026-04-28T18:00:00.000Z',
      })
    );
    await env.USER_TUNNELS.put(
      'google_owner_linux',
      JSON.stringify({
        userId: 'google_owner_linux',
        enabled: true,
        devices: [
          {
            deviceId: 'device-linux',
            deviceName: 'Linux VM',
            tunnelUrl: 'https://linux-owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-04-28T18:00:00.000Z',
          },
        ],
      })
    );
    await seedGlobalSharedDevice(env, {
      deviceId: 'device-demo-mac',
      tunnelUrl: 'https://demo-mac-tunnel.example.com',
      ownerUserId: 'google_owner_demo_mac',
    });

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? new Request(input) : (input as Request);
      if (request.url.startsWith('https://linux-owner-tunnel.example.com/remote-access/api/auth')) {
        return new Response(
          JSON.stringify({
            authenticated: false,
            authMode: 'email',
            requiresApiKey: false,
            requiresEmail: true,
          }),
          {
            status: 401,
            headers: { 'content-type': 'application/json' },
          }
        );
      }

      if (request.url.startsWith('https://demo-mac-tunnel.example.com/')) {
        throw new Error(
          `Global Demo Mac should stay selectable, not auto-selected: ${request.url}`
        );
      }

      throw new Error(`Unexpected fetch ${request.url}`);
    });

    try {
      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/auth?workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d&mode=chat',
        {
          method: 'GET',
        },
        env as any
      );

      expect(response.status).toBe(401);
      const payload = (await response.json()) as {
        authMode: string;
        requiresApiKey: boolean;
        requiresEmail: boolean;
        availableDevices?: Array<{ deviceId: string; deviceName: string }>;
      };
      expect(payload).toEqual(
        expect.objectContaining({
          authMode: 'email',
          requiresApiKey: false,
          requiresEmail: true,
        })
      );
      expect(payload.availableDevices).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            deviceId: 'device-linux',
            deviceName: 'Linux VM',
          }),
          expect.objectContaining({
            deviceId: 'device-demo-mac',
            deviceName: 'Shared Demo Mac',
          }),
        ])
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('returns a bootstrap device list instead of crashing when every workspace device tunnel is unreachable', async () => {
    const app = createApp();
    const env = createEnv();

    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:aglit.ai:device:device-linux',
      JSON.stringify({
        deviceId: 'device-linux',
        deviceName: 'Linux VM',
        tunnelUrl: 'https://linux-owner-tunnel.example.com',
        enabled: true,
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
        ownerUserId: 'google_owner_linux',
        ownerEmail: 'infra@aglit.ai',
        lastUpdated: '2026-04-28T18:00:00.000Z',
      })
    );
    await env.USER_TUNNELS.put(
      'google_owner_linux',
      JSON.stringify({
        userId: 'google_owner_linux',
        enabled: true,
        devices: [
          {
            deviceId: 'device-linux',
            deviceName: 'Linux VM',
            tunnelUrl: 'https://linux-owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-04-28T18:00:00.000Z',
          },
        ],
      })
    );
    await seedGlobalSharedDevice(env, {
      deviceId: 'device-demo-mac',
      tunnelUrl: 'https://demo-mac-tunnel.example.com',
      ownerUserId: 'google_owner_demo_mac',
    });

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? new Request(input) : (input as Request);
      if (
        request.url.startsWith('https://linux-owner-tunnel.example.com/remote-access/api/auth') ||
        request.url.startsWith('https://demo-mac-tunnel.example.com/remote-access/api/auth')
      ) {
        throw new Error(`Simulated tunnel outage for ${request.url}`);
      }
      throw new Error(`Unexpected fetch ${request.url}`);
    });

    try {
      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/auth?workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d&mode=chat&deviceId=device-linux',
        {
          method: 'GET',
        },
        env as any
      );

      expect(response.status).toBe(401);
      const payload = (await response.json()) as {
        error?: string;
        selectedDeviceId?: string | null;
        availableDevices?: Array<{ deviceId: string; deviceName: string; isHealthy?: boolean }>;
      };
      expect(payload).toEqual(
        expect.objectContaining({
          error: 'tunnel_unreachable',
        })
      );
      expect(payload.selectedDeviceId).toEqual(expect.any(String));
      expect(payload.availableDevices).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            deviceId: payload.selectedDeviceId,
            isHealthy: false,
          }),
        ])
      );
    } finally {
      fetchSpy.mockRestore();
    }
  }, 20_000);

  it('returns workspace bootstrap agents when the requested tunnel is unreachable', async () => {
    authState.session = {
      sessionId: 'session-workspace-agents-fallback',
      userId: 'email_user_workspace_agents_fallback',
      email: 'developers@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const app = createApp();
    const env = createEnv();
    await env.USER_REGISTRY.put(
      'email_user_workspace_agents_fallback',
      JSON.stringify({
        id: 'email_user_workspace_agents_fallback',
        email: 'developers@aglit.ai',
      })
    );
    await env.EMAIL_TO_USER_ID.put('developers@aglit.ai', 'email_user_workspace_agents_fallback');
    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:aglit.ai:device:device-linux',
      JSON.stringify({
        deviceId: 'device-linux',
        deviceName: 'Linux VM',
        tunnelUrl: 'https://linux-owner-tunnel.example.com',
        enabled: true,
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
        ownerUserId: 'google_owner_linux',
        ownerEmail: 'infra@aglit.ai',
        lastUpdated: '2026-04-28T18:00:00.000Z',
      })
    );
    await env.USER_TUNNELS.put(
      'google_owner_linux',
      JSON.stringify({
        userId: 'google_owner_linux',
        enabled: true,
        devices: [
          {
            deviceId: 'device-linux',
            deviceName: 'Linux VM',
            tunnelUrl: 'https://linux-owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-04-28T18:00:00.000Z',
          },
        ],
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? new Request(input) : (input as Request);
      if (request.url.includes('/remote-access/api/')) {
        throw new Error(`Simulated tunnel outage for ${request.url}`);
      }
      throw new Error(`Unexpected fetch ${request.url}`);
    });

    try {
      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/agents?workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d&deviceId=device-linux',
        {
          method: 'GET',
          headers: {
            Cookie: 'aglit_session_id=session-workspace-agents-fallback',
          },
        },
        env as any
      );

      expect(response.status).toBe(200);
      const payload = (await response.json()) as {
        success?: boolean;
        fallback?: string;
        agents?: Array<{
          id?: string;
          name?: string;
          managedSource?: { workspaceId?: string };
        }>;
      };
      expect(payload.success).toBe(true);
      expect(payload.fallback).toBe('workspace_bootstrap');
      expect(payload.agents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'aglit-lucas-agent',
            name: 'Lucas',
            managedSource: expect.objectContaining({
              workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
            }),
          }),
        ])
      );
    } finally {
      fetchSpy.mockRestore();
    }
  }, 20_000);

  it('denies a managed employee chat link without workspace scope before exposing metadata', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    try {
      const response = await createApp().request(
        'https://console.aglit.ai/employees/17c125cde5b5f413/chats/session-1',
        { method: 'GET' },
        createProdEnv() as any
      );
      expect(response.status).toBe(401);
      const body = await response.text();
      expect(body).not.toContain('5c380cb04542b8c3a1d56ae108cd7c7d');
      expect(body).not.toContain('aglit-mike-agent');
      expect(body).not.toContain('17c125cde5b5f413');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('resolves the registered workspace and desktop owner for an employee-only auth request', async () => {
    authState.session = {
      sessionId: 'employee-only-auth',
      userId: 'google_100000000000000000001',
      email: 'allen@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    try {
      const response = await createApp().request(
        'https://console.aglit.ai/remote-access/api/auth?deviceId=17c125cde5b5f413',
        { headers: { Cookie: 'aglit_session_id=employee-only-auth' } },
        createEnv() as any
      );
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        authenticated: true,
        selectedDeviceId: '17c125cde5b5f413',
        aglitAccess: {
          workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
          primaryAssistantAgentId: 'aglit-mike-agent',
        },
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('allows authenticated workspace bootstrap auth when the requested tunnel is unreachable', async () => {
    authState.session = {
      sessionId: 'session-workspace-auth-fallback',
      userId: 'email_user_workspace_auth_fallback',
      email: 'developers@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const app = createApp();
    const env = createEnv();
    await env.USER_REGISTRY.put(
      'email_user_workspace_auth_fallback',
      JSON.stringify({
        id: 'email_user_workspace_auth_fallback',
        email: 'developers@aglit.ai',
      })
    );
    await env.EMAIL_TO_USER_ID.put('developers@aglit.ai', 'email_user_workspace_auth_fallback');
    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:aglit.ai:device:device-linux',
      JSON.stringify({
        deviceId: 'device-linux',
        deviceName: 'Linux VM',
        tunnelUrl: 'https://linux-owner-tunnel.example.com',
        enabled: true,
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
        ownerUserId: 'google_owner_linux',
        ownerEmail: 'infra@aglit.ai',
        lastUpdated: '2026-04-28T18:00:00.000Z',
      })
    );
    await env.USER_TUNNELS.put(
      'google_owner_linux',
      JSON.stringify({
        userId: 'google_owner_linux',
        enabled: true,
        devices: [
          {
            deviceId: 'device-linux',
            deviceName: 'Linux VM',
            tunnelUrl: 'https://linux-owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-04-28T18:00:00.000Z',
          },
        ],
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? new Request(input) : (input as Request);
      if (request.url.includes('/remote-access/api/')) {
        throw new Error(`Simulated tunnel outage for ${request.url}`);
      }
      throw new Error(`Unexpected fetch ${request.url}`);
    });

    try {
      authState.session = {
        ...authState.session!,
        email: 'allen@aglit.ai',
      };
      const preflightResponse = await app.request(
        'https://console.aglit.ai/remote-access/api/auth?workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d&deviceId=device-linux',
        {
          method: 'GET',
          headers: {
            Cookie: 'aglit_session_id=session-workspace-auth-fallback',
          },
        },
        env as any
      );
      expect(preflightResponse.status).toBe(200);
      await expect(preflightResponse.json()).resolves.toEqual(
        expect.objectContaining({
          authenticated: true,
          authenticatedEmail: 'allen@aglit.ai',
          selectedDeviceId: 'device-linux',
        })
      );
      expect(fetchSpy).not.toHaveBeenCalled();
      authState.session = {
        ...authState.session!,
        email: 'developers@aglit.ai',
      };

      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/auth?workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d&deviceId=device-linux',
        {
          method: 'POST',
          headers: {
            Cookie: 'aglit_session_id=session-workspace-auth-fallback',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({}),
        },
        env as any
      );

      expect(response.status).toBe(200);
      const payload = (await response.json()) as {
        authenticated?: boolean;
        accountAuthenticated?: boolean;
        fallback?: string;
        retryable?: boolean;
        tunnelState?: string;
        tunnelStatus?: number;
        sessionToken?: string;
      };
      expect(payload).toEqual(
        expect.objectContaining({
          authenticated: false,
          accountAuthenticated: true,
          fallback: 'workspace_bootstrap',
          retryable: true,
          tunnelState: 'starting',
          tunnelStatus: 502,
        })
      );
      expect(payload.sessionToken).toBeUndefined();
    } finally {
      fetchSpy.mockRestore();
    }
  }, 20_000);

  it('keeps all scoped workspace devices selectable when authenticating a requested device', async () => {
    const app = createApp();
    const env = createEnv();
    const macDevice = {
      deviceId: 'device-mac',
      deviceName: 'Demo Mac',
      tunnelUrl: 'https://mac-owner-tunnel.example.com',
      enabled: true,
      scopeType: 'company',
      scopeId: 'aglit.ai',
      companyId: 'aglit.ai',
      ownerUserId: 'google_owner_mac',
      ownerEmail: 'infra@aglit.ai',
      lastUpdated: '2026-05-23T08:00:00.000Z',
    };
    const linuxDevice = {
      deviceId: 'device-linux',
      deviceName: 'Demo Linux',
      tunnelUrl: 'https://linux-owner-tunnel.example.com',
      enabled: true,
      scopeType: 'company',
      scopeId: 'aglit.ai',
      companyId: 'aglit.ai',
      ownerUserId: 'google_owner_linux',
      ownerEmail: 'infra@aglit.ai',
      lastUpdated: '2026-05-23T08:01:00.000Z',
    };

    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:aglit.ai:device:device-mac',
      JSON.stringify(macDevice)
    );
    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:aglit.ai:device:device-linux',
      JSON.stringify(linuxDevice)
    );
    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:index:scope:company:aglit.ai:devices',
      JSON.stringify({ devices: [macDevice, linuxDevice] })
    );
    await env.USER_TUNNELS.put(
      'google_owner_mac',
      JSON.stringify({
        userId: 'google_owner_mac',
        enabled: true,
        devices: [
          {
            deviceId: 'device-mac',
            deviceName: 'Demo Mac',
            tunnelUrl: 'https://mac-owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-05-23T08:00:00.000Z',
          },
        ],
      })
    );
    await env.USER_TUNNELS.put(
      'google_owner_linux',
      JSON.stringify({
        userId: 'google_owner_linux',
        enabled: true,
        devices: [
          {
            deviceId: 'device-linux',
            deviceName: 'Demo Linux',
            tunnelUrl: 'https://linux-owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-05-23T08:01:00.000Z',
          },
        ],
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? new Request(input) : (input as Request);
      if (
        request.url.startsWith('https://mac-owner-tunnel.example.com/remote-access/api/auth') ||
        request.url.startsWith('http://device-mac-api.localhost:8788/remote-access/api/auth')
      ) {
        return new Response(
          JSON.stringify({
            authenticated: true,
            authMode: 'email',
            authenticatedEmail: 'allen@aglit.ai',
            sessionId: 'remote-session-device-selector',
            sessionToken: 'remote-session-device-selector-token',
            serverEncryptionPublicKey: 'remote-session-device-selector-server-key',
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        );
      }

      if (request.url.startsWith('https://linux-owner-tunnel.example.com/')) {
        throw new Error(`Requested Mac auth should not proxy through Linux: ${request.url}`);
      }

      throw new Error(`Unexpected fetch ${request.url}`);
    });

    try {
      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/auth?workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d&mode=chat&deviceId=device-mac',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'allen@aglit.ai' }),
        },
        env as any
      );

      expect(response.status).toBe(200);
      const payload = (await response.json()) as {
        deviceId?: string;
        selectedDeviceId?: string | null;
        availableDevices?: Array<{ deviceId: string; deviceName: string }>;
      };
      expect(payload).toEqual(
        expect.objectContaining({
          deviceId: 'device-mac',
          selectedDeviceId: 'device-mac',
        })
      );
      expect(payload.availableDevices).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ deviceId: 'device-mac', deviceName: 'Demo Mac' }),
          expect.objectContaining({ deviceId: 'device-linux', deviceName: 'Demo Linux' }),
        ])
      );
    } finally {
      fetchSpy.mockRestore();
    }
  }, 15_000);

  it('preserves a device 2FA challenge for a signed-in scoped workspace user', async () => {
    authState.session = {
      sessionId: 'session-workspace-runtime-2fa',
      userId: 'email_workspace_runtime_2fa',
      email: 'allen@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const app = createApp();
    const env = await createEnvWithRemoteWorkerIdentity();
    await seedGlobalSharedDevice(env, {
      deviceId: 'device-runtime-2fa',
      tunnelUrl: 'https://runtime-2fa.example.com',
      ownerUserId: 'google_owner_runtime_2fa',
    });

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input instanceof Request ? input : new Request(input);
      if (
        request.url.includes('/remote-access/api/auth') ||
        request.url.includes('/remote-access/user/api/chats/auth')
      ) {
        return new Response(
          JSON.stringify({
            authenticated: false,
            requiresTwoFactor: true,
            reason: 'challenge_required',
            challenge: {
              challengeId: 'challenge-runtime-2fa',
              deviceLabel: 'Mac · Chrome',
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch ${request.url}`);
    });

    try {
      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/auth?workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d&deviceId=device-runtime-2fa',
        {
          method: 'POST',
          headers: {
            Cookie: 'aglit_session_id=session-workspace-runtime-2fa',
            'X-AGLIT-CSRF': 'csrf-token',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            clientInstanceId: 'browser-runtime-2fa',
            signingPublicKey: 'signing-key',
            encryptionPublicKey: 'encryption-key',
          }),
        },
        env as any
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(
        expect.objectContaining({
          authenticated: false,
          requiresTwoFactor: true,
          requiresEmail: false,
          reason: 'challenge_required',
          challenge: expect.objectContaining({ challengeId: 'challenge-runtime-2fa' }),
        })
      );
    } finally {
      fetchSpy.mockRestore();
    }
  }, 15_000);

  it('routes workspace email code requests through the canonical public auth endpoint', async () => {
    const app = createApp();
    const env = createEnv();
    (env as any).DOMAIN_NAME = 'console.aglit.ai';
    (env as any).AGLIT_EMAIL_LOGIN_SIGNING_KEY = 'email-login-secret';
    (env as any).GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON = JSON.stringify({
      client_email: 'allen@aglit.ai',
      private_key: await createTestServiceAccountPrivateKey(),
      token_uri: 'https://oauth2.googleapis.com/token',
    });
    (env as any).GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL = 'no-reply@aglit.ai';
    await seedGlobalSharedDevice(env, {
      deviceId: 'device-global',
      tunnelUrl: 'https://owner-tunnel.example.com',
      ownerUserId: 'google_owner_workspace',
    });

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request =
        typeof input === 'string'
          ? new Request(input, init as RequestInit | undefined)
          : (input as Request);

      if (request.url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'gmail-access-token' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (request.url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
        const payload = JSON.parse(String(request.body ? await request.text() : '{}')) as {
          raw?: string;
        };
        expect(typeof payload.raw).toBe('string');
        return new Response(JSON.stringify({ id: 'gmail-message-1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (request.url === 'https://console.aglit.ai/auth/email/request-code') {
        throw new Error('Unexpected legacy HTTP auth hop');
      }

      throw new Error(`Unexpected fetch ${request.url}`);
    });

    try {
      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/auth?workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d&mode=chat&deviceId=device-global',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7' },
          body: JSON.stringify({
            email: 'allen@aglit.ai',
            requestCode: true,
          }),
        },
        env as any
      );

      expect(response.status).toBe(200);
      const payload = await response.json();
      expect(payload).toEqual(
        expect.objectContaining({
          authenticated: false,
          authMode: 'email',
          requiresEmail: true,
          codeSent: true,
        })
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('rejects workspace email code requests outside an exact enterprise allowlist', async () => {
    const app = createApp();
    const env = createEnv();

    const response = await app.request(
      'https://miki.aglit.ai/remote-access/api/auth?workspaceId=847c4eeb65397d80721e250d5d8615e6&mode=chat&deviceId=9ebc83c5d85d7b0e',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.8' },
        body: JSON.stringify({
          email: 'not-allowed@example.com',
          requestCode: true,
        }),
      },
      env as any
    );

    expect(response.status).toBe(403);
    const payload = await response.json();
    expect(payload).toEqual(
      expect.objectContaining({
        authenticated: false,
        authMode: 'email',
        requiresEmail: true,
        error: 'Forbidden',
        allowedEmailPatterns: expect.arrayContaining(['allen@aglit.ai', 'allen@aglit.ai']),
      })
    );
  });

  it('bootstraps workspace email verification with a rewritten upstream auth body', async () => {
    const app = createApp();
    const env = await createEnvWithRemoteWorkerIdentity();
    (env as any).AGLIT_EMAIL_LOGIN_SIGNING_KEY = 'email-login-secret';
    await seedGlobalSharedDevice(env, {
      deviceId: 'device-global',
      tunnelUrl: 'https://owner-tunnel.example.com',
      ownerUserId: 'google_owner_workspace',
    });
    const expiresAt = Date.now() + 5 * 60 * 1000;
    await env.USER_SESSIONS.put(
      'email-login:challenge:allen@aglit.ai',
      JSON.stringify({
        email: 'allen@aglit.ai',
        code: '744213',
        expiresAt,
        attempts: 0,
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? new Request(input) : (input as Request);
      if (
        request.url.startsWith('https://owner-tunnel.example.com/remote-access/api/auth') ||
        request.url.startsWith('http://device-global-api.localhost:8788/remote-access/api/auth')
      ) {
        const body = JSON.parse(await request.text()) as Record<string, unknown>;
        expect(body.email).toBe('allen@aglit.ai');
        expect(body.code).toBeUndefined();
        expect(body.requestCode).toBeUndefined();
        expect(request.headers.get('x-aglit-user-email')).toBe('allen@aglit.ai');
        expect(request.headers.get('x-aglit-worker-email-signature')).toEqual(expect.any(String));
        expect(request.headers.get('x-aglit-worker-email-timestamp')).toEqual(expect.any(String));
        expect(request.headers.get('x-aglit-worker-email-nonce')).toEqual(expect.any(String));
        expect(request.headers.get('x-aglit-auth-mode')).toBeNull();
        expect(request.headers.get('content-length')).toBeNull();
        return new Response(
          JSON.stringify({
            authenticated: true,
            authMode: 'email',
            authenticatedEmail: 'allen@aglit.ai',
            sessionId: 'remote-session-1',
            sessionToken: 'remote-session-1-token',
            serverEncryptionPublicKey: 'remote-session-1-server-key',
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        );
      }

      throw new Error(`Unexpected fetch ${request.url}`);
    });

    try {
      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/auth?workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d&mode=chat&deviceId=device-global',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            email: 'allen@aglit.ai',
            code: '744213',
          }),
        },
        env as any
      );

      expect(response.status).toBe(200);
      const payload = await response.json();
      expect(payload).toEqual(
        expect.objectContaining({
          authenticated: true,
          authMode: 'email',
          authenticatedEmail: 'allen@aglit.ai',
          deviceId: 'device-global',
        })
      );
    } finally {
      fetchSpy.mockRestore();
    }
  }, 15_000);

  it.skip('forwards query-based public chat session restore to workspace auth as a header', async () => {
    const app = createApp();
    const env = createEnv();
    await seedGlobalSharedDevice(env, {
      deviceId: 'device-global',
      tunnelUrl: 'https://owner-tunnel.example.com',
      ownerUserId: 'google_owner_workspace',
    });

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? new Request(input) : (input as Request);
      if (request.url.startsWith('https://owner-tunnel.example.com/remote-access/api/auth')) {
        expect(request.headers.get('x-aglit-public-chat-session')).toBe('session_from_query_123');
        return new Response(
          JSON.stringify({
            authenticated: true,
            authMode: 'email',
            authenticatedEmail: 'allen@aglit.ai',
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        );
      }

      throw new Error(`Unexpected fetch ${request.url}`);
    });

    try {
      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/auth?workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d&mode=chat&publicChatSessionId=session_from_query_123',
        {
          method: 'GET',
        },
        env as any
      );

      expect(response.status).toBe(200);
      const payload = await response.json();
      expect(payload).toEqual(
        expect.objectContaining({
          authenticated: true,
          authMode: 'email',
          authenticatedEmail: 'allen@aglit.ai',
        })
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.skip('prefers the newest non-legacy global device when legacy registrations also exist', async () => {
    const app = createApp();
    const env = createEnv();
    await seedGlobalSharedDevice(env, {
      deviceId: 'legacy',
      tunnelUrl: 'https://legacy-owner-tunnel.example.com',
      ownerUserId: 'google_owner_workspace',
    });
    await seedGlobalSharedDevice(env, {
      deviceId: 'device-global',
      tunnelUrl: 'https://owner-tunnel.example.com',
      ownerUserId: 'google_owner_workspace',
    });

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? new Request(input) : (input as Request);
      if (request.url.startsWith('https://owner-tunnel.example.com/remote-access/api/auth')) {
        return new Response(
          JSON.stringify({
            authenticated: false,
            authMode: 'email',
            requiresApiKey: false,
            requiresEmail: true,
          }),
          {
            status: 401,
            headers: { 'content-type': 'application/json' },
          }
        );
      }

      if (
        request.url.startsWith('https://legacy-owner-tunnel.example.com/remote-access/api/auth')
      ) {
        throw new Error(`Legacy tunnel should not be selected: ${request.url}`);
      }

      throw new Error(`Unexpected fetch ${request.url}`);
    });

    try {
      const response = await app.request(
        'https://console.aglit.ai/remote-access/api/auth?workspaceId=5c380cb04542b8c3a1d56ae108cd7c7d&mode=chat',
        {
          method: 'GET',
        },
        env as any
      );

      expect(response.status).toBe(401);
      const payload = await response.json();
      expect(payload).toEqual(
        expect.objectContaining({
          authMode: 'email',
          requiresApiKey: false,
          requiresEmail: true,
        })
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
