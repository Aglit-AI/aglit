/// <reference types="jest" />
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Hono } from 'hono';
import { REMOTE_ACCESS_PREFIXES } from '@aglit-ai/types';

const SESSION_SYNC_PATH = `${REMOTE_ACCESS_PREFIXES.public}/session/sync`;
import { applyRemoteChatRoutes } from '../remote-chat-proxy-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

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
  verifyGoogleToken: jest.fn(async (token: string) =>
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
  };
});

const createEnv = () => ({
  USER_REGISTRY: createInMemoryKV(),
  EMAIL_TO_USER_ID: createInMemoryKV(),
  USER_TUNNELS: createInMemoryKV(),
  USER_SESSIONS: createInMemoryKV(),
  SCOPED_REMOTE_DEVICES: createInMemoryKV(),
  WORKSPACE_SUBDOMAIN_REGISTRY: createInMemoryKV(),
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
  applyRemoteChatRoutes(app, { standalone: true });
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

const seedPublishedWorkspaceReference = async (
  env: ReturnType<typeof createEnv>,
  options: {
    workspaceId?: string;
    ownerUserId?: string;
    ownerUserEmail?: string;
    includeCompanyLogoUrl?: boolean;
  } = {}
) => {
  const workspaceId = options.workspaceId ?? 'aglref_workspace123';
  const ownerUserId = options.ownerUserId ?? 'google_owner_workspace';
  const ownerUserEmail = options.ownerUserEmail ?? 'allen@aglit.ai';
  const includeCompanyLogoUrl = options.includeCompanyLogoUrl ?? true;
  await env.USER_REGISTRY.put(
    `aglit-reference:company:aglit.ai:${workspaceId}`,
    JSON.stringify({
      id: workspaceId,
      slug: 'anthropic-aglit',
      displayName: 'Anthropic',
      scopeType: 'company',
      scopeId: 'aglit.ai',
      sourceType: 'package',
      source: 'package:anthropic-aglit',
      enabled: true,
      ownerUserId,
      ownerUserEmail,
      createdAt: '2026-04-02T00:00:00.000Z',
      updatedAt: '2026-04-02T00:00:00.000Z',
      metadata: {
        companyId: 'anthropic.com',
        companyName: 'Anthropic',
        ...(includeCompanyLogoUrl
          ? { companyLogoUrl: 'https://www.anthropic.com/favicon.ico' }
          : {}),
        remoteAccessAllowedEmailPatterns: ['*@anthropic.com'],
        primaryAssistantAgentId: `${workspaceId}-anthropic-lucas-agent`,
        primaryAssistantName: 'Claude Workspace Assistant',
        primaryAssistantShortDescription: 'Use Anthropic workspace tools and tasks.',
        primaryAssistantExamplePhrases: ['Review this policy', 'Draft a safer prompt'],
      },
    })
  );
};

const seedWorkspaceSubdomain = async (
  env: ReturnType<typeof createEnv>,
  options: { subdomain?: string; workspaceId?: string; deviceId?: string } = {}
) => {
  const subdomain = options.subdomain ?? 'anthropic';
  const workspaceId = options.workspaceId ?? 'aglref_workspace123';
  const deviceId = options.deviceId ?? 'device-shared';
  await env.WORKSPACE_SUBDOMAIN_REGISTRY.put(
    `workspace-subdomain:${subdomain}`,
    JSON.stringify({
      subdomain,
      workspaceId,
      deviceId,
      createdAt: '2026-04-02T00:00:00.000Z',
      updatedAt: '2026-04-02T00:00:00.000Z',
      actorEmail: 'allen@aglit.ai',
    })
  );
  await env.WORKSPACE_SUBDOMAIN_REGISTRY.put(
    `workspace-subdomain-by-workspace:${workspaceId}`,
    subdomain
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
          Origin: 'https://app.aglit.ai',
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
          Origin: 'https://app.aglit.ai',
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
          Origin: 'https://app.aglit.ai',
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
        headers: { Origin: 'https://app.aglit.ai', 'Content-Type': 'application/json' },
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
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://app.aglit.ai');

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
      expect(headers.get('authorization')).toBe('Bearer evil-token');
      expect(headers.get('x-aglit-authorization')).toBe('Bearer evil-token');
      expect(headers.get('x-aglit-user-email')).toBe('user@example.com');
      expect(headers.get('x-aglit-user-id')).toBe('google_123');
      expect(headers.get('x-aglit-remote-session')).toBe('remote-session');

      const cookieHeader = headers.get('cookie') ?? '';
      expect(cookieHeader).toContain('aglit_session_id=session-123');
      expect(cookieHeader).toContain('aglit_access_token=access-cookie');
      expect(cookieHeader).toContain('aglit_remote_session=remote-session');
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

  it('prefers remote session header over cookie', async () => {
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
      if (url.includes('/remote-access/user/api/system/package-resources/home-widgets')) {
        const headers = request?.headers ?? new Headers();
        expect(headers.get('cf-access-authenticated-user-email')).toBe('developers@aglit.ai');
        expect(headers.get('x-cloudflare-oauth-email')).toBe('developers@aglit.ai');
        expect(headers.get('x-aglit-auth-mode')).toBe('oauth');
        expect(headers.get('x-aglit-user-id')).toBe('email_user_2');
        expect(headers.get('x-aglit-worker-identity-version')).toBe('v1');
        expect(headers.get('x-aglit-worker-identity-algorithm')).toBe('RSA-SHA256');
        expect(headers.get('x-aglit-worker-identity-timestamp')).toBeTruthy();
        expect(headers.get('x-aglit-worker-identity-nonce')).toBeTruthy();
        expect(headers.get('x-aglit-worker-identity-signature')).toBeTruthy();
        return new Response(JSON.stringify({ widgets: [] }), {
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
        '/remote-access/user/api/system/package-resources/home-widgets?deviceId=device-shared',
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
      expect(await response.json()).toEqual({ widgets: [] });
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
      if (url.includes('/remote-access/workspaces/api/system/package-resources/references')) {
        expect(url).toContain('https://owner-tunnel.example.com');
        const headers = request?.headers ?? new Headers();
        expect(headers.get('cf-access-authenticated-user-email')).toBe('developers@aglit.ai');
        expect(headers.get('x-cloudflare-oauth-email')).toBe('developers@aglit.ai');
        expect(headers.get('x-aglit-auth-mode')).toBe('oauth');
        expect(headers.get('x-aglit-user-id')).toBe('email_user_3');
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
        '/remote-access/workspaces/api/system/package-resources/references?deviceId=device-shared',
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
    const env = createEnv();
    await seedSharedWorkspaceDevice(env);
    await seedPublishedWorkspaceReference(env);
    await seedWorkspaceSubdomain(env);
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
      if (url.includes('/remote-access/workspaces/api/chats?')) {
        expect(url).toContain('https://owner-tunnel.example.com');
        expect(url).toContain('workspaceId=aglref_workspace123');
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
        '/remote-access/workspaces/api/chats?deviceId=device-shared&workspaceId=aglref_workspace123&limit=10&offset=0',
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

  it('leaves workspace tool execution requests scoped by workspaceId and deviceId when the client omits agentId', async () => {
    const env = createEnv();
    await seedSharedWorkspaceDevice(env);
    await seedPublishedWorkspaceReference(env);
    await seedWorkspaceSubdomain(env);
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
      if (url.includes('/remote-access/workspaces/api/tools/execute?')) {
        expect(url).toContain('https://owner-tunnel.example.com');
        expect(url).toContain('workspaceId=aglref_workspace123');
        expect(url).not.toContain('agentId=');
        expect(await request.json()).toEqual({
          jsonrpc: '2.0',
          id: expect.any(String),
          params: {
            name: 'p1_task',
            arguments: {
              action: 'run',
              taskId: 'ws_aglref_workspace123-demo-task',
              x_aglit_ai_tool_reason: 'UI: Run task now',
            },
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
        '/remote-access/workspaces/api/tools/execute?deviceId=device-shared&workspaceId=aglref_workspace123',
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
              taskId: 'ws_aglref_workspace123-demo-task',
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

  it('serves the published workspace shell without requiring Google auth first', async () => {
    const env = createEnv() as ReturnType<typeof createEnv> & {
      ASSETS: { fetch: (request: Request) => Promise<Response> };
    };
    await seedSharedWorkspaceDevice(env);
    await seedPublishedWorkspaceReference(env);
    env.ASSETS = {
      fetch: jest.fn(async (request: Request) => {
        const url = new URL(request.url);
        if (url.pathname === '/index.html') {
          return new Response(
            '<!doctype html><html><head><link rel="icon" href="/favicon.png"></head><body><img src="/logo-icon.png"><video><source src="/aglit-splash-screen.mp4" type="video/mp4"></video><div style="background-image:url(/startup-triangle-overlay-vertical.svg)"></div>workspace</body></html>',
            {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=UTF-8' },
            }
          );
        }
        return new Response('Not found', { status: 404 });
      }),
    };

    const app = createApp();
    const response = await app.request(
      '/remote-access/workspaces?deviceId=device-shared&workspaceId=aglref_workspace123',
      {
        method: 'GET',
        headers: {
          Accept: 'text/html',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('__REMOTE_CHAT_SCOPE__');
    expect(html).toContain('"workspace"');
    expect(html).not.toContain('__AGLIT_REMOTE_USER_TOKEN__');
    expect(html).toContain('"workspaceId":"aglref_workspace123"');
    expect(html).toContain('"slug":"anthropic-aglit"');
    expect(html).toContain(
      '"companyLogoUrl":"\\u002fremote-access\\u002fworkspace-branding\\u002flogo?workspaceId=aglref_workspace123"'
    );
    expect(html).toContain('"remoteAccessAllowedEmailPatterns":["*@anthropic.com"]');
    expect(html).toContain('"primaryAssistantAgentId":"aglref_workspace123-anthropic-lucas-agent"');
    expect(html).toContain('"primaryAssistantName":"Claude Workspace Assistant"');
    expect(html).toContain('href="/favicon.png"');
    expect(html).toContain('src="/logo-icon.png"');
    expect(html).toContain('src="/aglit-splash-screen.mp4"');
    expect(html).toContain('url(/startup-triangle-overlay-vertical.svg)');
    expect(html).not.toContain('/remote-access/workspaces/logo-icon.png');
    expect(html).not.toContain('/remote-access/workspaces/aglit-splash-screen.mp4');
  });

  it('serves published workspace logos through a cacheable same-origin path', async () => {
    const env = createEnv();
    await seedSharedWorkspaceDevice(env);
    await seedPublishedWorkspaceReference(env);

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = typeof input === 'string' ? input : (input as Request).url;
      if (url === 'https://www.anthropic.com/favicon.ico') {
        return new Response('png-bytes', {
          status: 200,
          headers: {
            'Content-Type': 'image/png',
            ETag: '"logo-etag"',
            'Last-Modified': 'Mon, 01 Jan 2024 00:00:00 GMT',
          },
        });
      }
      return new Response('Not found', { status: 404 });
    });

    try {
      const app = createApp();
      const response = await app.request(
        'https://anthropic.aglit.ai/remote-access/workspace-branding/logo?workspaceId=aglref_workspace123',
        {
          method: 'GET',
        },
        env
      );

      expect(response.status).toBe(200);
      expect(await response.text()).toBe('png-bytes');
      expect(response.headers.get('content-type')).toBe('image/png');
      expect(response.headers.get('cache-control')).toBe(
        'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800'
      );
      expect(response.headers.get('etag')).toBe('"logo-etag"');
      expect(response.headers.get('last-modified')).toBe('Mon, 01 Jan 2024 00:00:00 GMT');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('passes through workspace email auth requirements without forcing worker auth', async () => {
    const env = createEnv();
    await seedSharedWorkspaceDevice(env);
    await seedPublishedWorkspaceReference(env);
    await seedWorkspaceSubdomain(env);

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.includes('/remote-access/workspaces/api/chats/auth')) {
        expect(url).toContain('https://owner-tunnel.example.com');
        const headers = request?.headers ?? new Headers();
        expect(headers.get('cf-access-authenticated-user-email')).toBeNull();
        expect(headers.get('x-cloudflare-oauth-email')).toBeNull();
        expect(headers.get('x-aglit-user-email')).toBeNull();
        expect(headers.get('x-aglit-proxy-target-host')).toBe('anthropic.aglit.ai');
        expect(headers.get('x-forwarded-host')).toBe('anthropic.aglit.ai');
        return new Response(
          JSON.stringify({
            authenticated: false,
            authMode: 'email',
            requiresApiKey: false,
            requiresEmail: true,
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

    try {
      const app = createApp();
      const response = await app.request(
        '/remote-access/workspaces/api/chats/auth?deviceId=device-shared&workspaceId=aglref_workspace123',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
          },
        },
        env
      );

      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        _challengeDeviceId: 'device-shared',
        aglitAccess: {
          workspaceId: 'aglref_workspace123',
          slug: 'anthropic-aglit',
          displayName: 'Anthropic',
          companyId: 'anthropic.com',
          companyName: 'Anthropic',
          companyLogoUrl: '/remote-access/workspace-branding/logo?workspaceId=aglref_workspace123',
          remoteAccessAllowedEmailPatterns: ['*@anthropic.com'],
          primaryAssistantAgentId: 'aglref_workspace123-anthropic-lucas-agent',
          primaryAssistantName: 'Claude Workspace Assistant',
          primaryAssistantShortDescription: 'Use Anthropic workspace tools and tasks.',
          primaryAssistantExamplePhrases: ['Review this policy', 'Draft a safer prompt'],
        },
        authenticated: false,
        authMode: 'email',
        requiresApiKey: false,
        requiresEmail: true,
        deviceId: 'device-shared',
        deviceName: 'Shared Demo Mac',
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('falls back to the published workspace owner when scoped device state is stale', async () => {
    const env = createEnv();
    await seedPublishedWorkspaceReference(env);
    await seedWorkspaceSubdomain(env);
    await env.USER_TUNNELS.put(
      'google_owner_workspace',
      JSON.stringify({
        userId: 'google_owner_workspace',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-04-02T00:00:00.000Z',
          },
        ],
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.includes('/remote-access/workspaces/api/chats/auth')) {
        expect(url).toContain('https://owner-tunnel.example.com');
        const headers = request?.headers ?? new Headers();
        expect(headers.get('cf-access-authenticated-user-email')).toBeNull();
        expect(headers.get('x-cloudflare-oauth-email')).toBeNull();
        expect(headers.get('x-aglit-user-email')).toBeNull();
        expect(headers.get('x-aglit-proxy-target-host')).toBe('anthropic.aglit.ai');
        expect(headers.get('x-forwarded-host')).toBe('anthropic.aglit.ai');
        return new Response(
          JSON.stringify({
            authenticated: false,
            authMode: 'email',
            requiresApiKey: false,
            requiresEmail: true,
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

    try {
      const app = createApp();
      const response = await app.request(
        '/remote-access/workspaces/api/chats/auth?deviceId=device-shared&workspaceId=aglref_workspace123',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
          },
        },
        env
      );

      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        _challengeDeviceId: 'device-shared',
        aglitAccess: {
          workspaceId: 'aglref_workspace123',
          slug: 'anthropic-aglit',
          displayName: 'Anthropic',
          companyId: 'anthropic.com',
          companyName: 'Anthropic',
          companyLogoUrl: '/remote-access/workspace-branding/logo?workspaceId=aglref_workspace123',
          remoteAccessAllowedEmailPatterns: ['*@anthropic.com'],
          primaryAssistantAgentId: 'aglref_workspace123-anthropic-lucas-agent',
          primaryAssistantName: 'Claude Workspace Assistant',
          primaryAssistantShortDescription: 'Use Anthropic workspace tools and tasks.',
          primaryAssistantExamplePhrases: ['Review this policy', 'Draft a safer prompt'],
        },
        authenticated: false,
        authMode: 'email',
        requiresApiKey: false,
        requiresEmail: true,
        deviceId: 'device-shared',
        deviceName: 'Shared Demo Mac',
      });
      expect(await env.USER_REGISTRY.get('aglit-reference-by-id:aglref_workspace123', 'text')).toBe(
        'aglit-reference:company:aglit.ai:aglref_workspace123'
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('resolves published workspace tunnels directly from the global device registry keyed by device hash', async () => {
    const env = createEnv();
    await seedPublishedWorkspaceReference(env, {
      workspaceId: 'ws_aglit_workspace',
      ownerUserId: 'google_admin_user',
      ownerUserEmail: 'allen@aglit.ai',
    });
    await seedWorkspaceSubdomain(env, {
      subdomain: 'aglit',
      workspaceId: 'ws_aglit_workspace',
      deviceId: 'device-hash-123',
    });
    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:global:device:device-hash-123',
      JSON.stringify({
        deviceId: 'device-hash-123',
        deviceName: 'Demo Host Mac',
        tunnelUrl: 'https://device-hash-tunnel.example.com',
        enabled: true,
        ownerUserId: 'google_demo_user',
        ownerEmail: 'allen@aglit.ai',
        lastUpdated: '2026-04-07T00:00:00.000Z',
      })
    );

    const proxiedAuthUrls: string[] = [];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.includes('/chats/auth')) {
        proxiedAuthUrls.push(url);
        return new Response(
          JSON.stringify({
            authenticated: false,
            authMode: 'email',
            requiresApiKey: false,
            requiresEmail: true,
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

    try {
      const app = createApp();
      const response = await app.request(
        'https://aglit.aglit.ai/remote-access/workspaces/api/chats/auth?workspaceId=ws_aglit_workspace&deviceId=device-hash-123',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
          },
        },
        env
      );

      expect(response.status).toBe(401);
      expect(proxiedAuthUrls).toHaveLength(1);
      expect(proxiedAuthUrls[0]).toContain('https://device-hash-tunnel.example.com');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('uses the localhost workspace subdomain host when proxying published workspace auth through trycloudflare in local dev', async () => {
    const env = createEnv();
    await seedSharedWorkspaceDevice(env, {
      tunnelUrl: 'https://owner-tunnel.trycloudflare.com',
    });
    await seedPublishedWorkspaceReference(env);
    await seedWorkspaceSubdomain(env);

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.includes('/remote-access/workspaces/api/chats/auth')) {
        const headers = request?.headers ?? new Headers();
        expect(headers.get('x-aglit-proxy-target-host')).toBe('anthropic.localhost:8788');
        expect(headers.get('x-forwarded-host')).toBe('anthropic.localhost:8788');
        expect(headers.get('x-aglit-original-host')).toBe('localhost');
        return new Response(
          JSON.stringify({
            authenticated: false,
            authMode: 'email',
            requiresApiKey: false,
            requiresEmail: true,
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

    try {
      const app = createApp();
      const response = await app.request(
        '/remote-access/workspaces/api/chats/auth?deviceId=device-shared&workspaceId=aglref_workspace123',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
          },
        },
        env
      );

      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        aglitAccess: {
          workspaceId: 'aglref_workspace123',
          slug: 'anthropic-aglit',
          displayName: 'Anthropic',
          companyId: 'anthropic.com',
          companyLogoUrl: '/remote-access/workspace-branding/logo?workspaceId=aglref_workspace123',
          remoteAccessAllowedEmailPatterns: ['*@anthropic.com'],
          primaryAssistantAgentId: 'aglref_workspace123-anthropic-lucas-agent',
          primaryAssistantName: 'Claude Workspace Assistant',
          primaryAssistantShortDescription: 'Use Anthropic workspace tools and tasks.',
          primaryAssistantExamplePhrases: ['Review this policy', 'Draft a safer prompt'],
        },
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('uses the public workspace subdomain host when proxying published workspace auth through trycloudflare in production', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'production';
    await seedSharedWorkspaceDevice(env, {
      tunnelUrl: 'https://owner-tunnel.trycloudflare.com',
    });
    await seedPublishedWorkspaceReference(env);
    await seedWorkspaceSubdomain(env);

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.includes('/remote-access/workspaces/api/chats/auth')) {
        const headers = request?.headers ?? new Headers();
        expect(headers.get('x-aglit-proxy-target-host')).toBe('anthropic.aglit.ai');
        expect(headers.get('x-forwarded-host')).toBe('anthropic.aglit.ai');
        expect(headers.get('x-aglit-original-host')).toBe('app.aglit.ai');
        return new Response(
          JSON.stringify({
            authenticated: false,
            authMode: 'email',
            requiresApiKey: false,
            requiresEmail: true,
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

    try {
      const app = createApp();
      const response = await app.request(
        'https://app.aglit.ai/remote-access/workspaces/api/chats/auth?deviceId=device-shared&workspaceId=aglref_workspace123',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
          },
        },
        env
      );

      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        aglitAccess: {
          workspaceId: 'aglref_workspace123',
          slug: 'anthropic-aglit',
          displayName: 'Anthropic',
          companyId: 'anthropic.com',
          companyLogoUrl: '/remote-access/workspace-branding/logo?workspaceId=aglref_workspace123',
          remoteAccessAllowedEmailPatterns: ['*@anthropic.com'],
          primaryAssistantAgentId: 'aglref_workspace123-anthropic-lucas-agent',
          primaryAssistantName: 'Claude Workspace Assistant',
          primaryAssistantShortDescription: 'Use Anthropic workspace tools and tasks.',
          primaryAssistantExamplePhrases: ['Review this policy', 'Draft a safer prompt'],
        },
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('backfills builtin company branding when published workspace metadata omits companyLogoUrl', async () => {
    const env = createEnv();
    env.ENVIRONMENT = 'production';
    await seedSharedWorkspaceDevice(env, {
      tunnelUrl: 'https://owner-tunnel.trycloudflare.com',
    });
    await seedPublishedWorkspaceReference(env, { includeCompanyLogoUrl: false });
    await seedWorkspaceSubdomain(env);

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.includes('/remote-access/workspaces/api/chats/auth')) {
        return new Response(
          JSON.stringify({
            authenticated: false,
            authMode: 'email',
            requiresApiKey: false,
            requiresEmail: true,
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

    try {
      const app = createApp();
      const response = await app.request(
        'https://app.aglit.ai/remote-access/workspaces/api/chats/auth?deviceId=device-shared&workspaceId=aglref_workspace123',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
          },
        },
        env
      );

      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        aglitAccess: {
          workspaceId: 'aglref_workspace123',
          slug: 'anthropic-aglit',
          displayName: 'Anthropic',
          companyId: 'anthropic.com',
          companyName: 'Anthropic',
          companyLogoUrl: '/remote-access/workspace-branding/logo?workspaceId=aglref_workspace123',
          remoteAccessAllowedEmailPatterns: ['*@anthropic.com'],
          primaryAssistantAgentId: 'aglref_workspace123-anthropic-lucas-agent',
          primaryAssistantName: 'Claude Workspace Assistant',
          primaryAssistantShortDescription: 'Use Anthropic workspace tools and tasks.',
          primaryAssistantExamplePhrases: ['Review this policy', 'Draft a safer prompt'],
        },
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('prefers the owner device tunnel over a stale scoped tunnel for published workspaces', async () => {
    const env = createEnv();
    await seedSharedWorkspaceDevice(env, {
      deviceId: 'device-shared',
      tunnelUrl: 'https://stale-scoped-tunnel.example.com',
      ownerUserId: 'google_owner_workspace',
    });
    await env.USER_TUNNELS.put(
      'google_owner_workspace',
      JSON.stringify({
        userId: 'google_owner_workspace',
        enabled: true,
        devices: [
          {
            deviceId: 'device-shared',
            deviceName: 'Shared Demo Mac',
            tunnelUrl: 'https://fresh-owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-04-07T00:00:00.000Z',
          },
        ],
      })
    );
    await seedPublishedWorkspaceReference(env);
    await seedWorkspaceSubdomain(env);

    const proxiedAuthUrls: string[] = [];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');
      if (url.includes('/chats/auth')) {
        proxiedAuthUrls.push(url);
        return new Response(
          JSON.stringify({
            authenticated: false,
            authMode: 'email',
            requiresApiKey: false,
            requiresEmail: true,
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

    try {
      const app = createApp();
      const response = await app.request(
        'https://app.aglit.ai/remote-access/workspaces/api/chats/auth?deviceId=device-shared&workspaceId=aglref_workspace123',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
          },
        },
        env
      );

      expect(response.status).toBe(401);
      expect(proxiedAuthUrls).toHaveLength(1);
      expect(proxiedAuthUrls[0]).toContain('https://fresh-owner-tunnel.example.com');
      expect(proxiedAuthUrls[0]).not.toContain('https://stale-scoped-tunnel.example.com');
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

  it('uses local KV device-session mapping for explicit auth-device switch', async () => {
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
    expect(forwardedRemoteSessionHeader).toBe(targetWinToken);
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
