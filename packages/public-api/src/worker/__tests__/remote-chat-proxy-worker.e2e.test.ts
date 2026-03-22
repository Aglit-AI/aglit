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
  ENVIRONMENT: 'test',
  GOOGLE_CLIENT_ID: 'client',
  GOOGLE_CLIENT_SECRET: 'secret',
  DEV_ALLOWED_ORIGINS: 'http://localhost:6173',
});

const createProdEnv = () => ({
  ...createEnv(),
  ENVIRONMENT: 'production',
});

const createApp = () => {
  const app = new Hono();
  applyRemoteChatRoutes(app, { standalone: true });
  return app;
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

  it('applies spoofEmail query for @aglit.ai actors when proxying remote user API requests', async () => {
    const env = createEnv();
    await env.USER_REGISTRY.put(
      'user:aglit_emp_1',
      JSON.stringify({
        id: 'aglit_emp_1',
        userId: 'public-aglit-1',
        email: 'allen@aglit.ai',
        firstName: 'Allen',
        lastName: 'Aglit',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('allen@aglit.ai', 'aglit_emp_1');
    await env.USER_TUNNELS.put(
      'aglit_emp_1',
      JSON.stringify({
        userId: 'aglit_emp_1',
        tunnelUrl: 'https://tunnel.example.com',
        enabled: true,
      })
    );
    authState.session = {
      sessionId: 'session-emp-1',
      userId: 'aglit_emp_1',
      email: 'allen@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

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
      expect(headers.get('x-aglit-user-email')).toBe('allen@aglit.ai');
      expect(headers.get('x-aglit-user-id')).toBe('aglit_emp_1');

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const app = createApp();
    const response = await app.request(
      '/remote-access/user/api/chats/active?agentId=agent-1&spoofEmail=allen@aglit.ai',
      {
        method: 'GET',
        headers: {
          Cookie: 'aglit_session_id=session-emp-1',
          Accept: 'application/json',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    fetchSpy.mockRestore();
  });

  it('ignores spoofEmail query for non-@aglit.ai actors', async () => {
    const env = createEnv();
    await env.USER_REGISTRY.put(
      'user:user_1',
      JSON.stringify({
        id: 'user_1',
        userId: 'public-user-1',
        email: 'user@example.com',
        firstName: 'User',
        lastName: 'One',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'user_1');
    await env.USER_TUNNELS.put(
      'user_1',
      JSON.stringify({
        userId: 'user_1',
        tunnelUrl: 'https://tunnel.example.com',
        enabled: true,
      })
    );
    authState.session = {
      sessionId: 'session-user-1',
      userId: 'user_1',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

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
      expect(headers.get('x-aglit-user-email')).toBe('user@example.com');

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const app = createApp();
    const response = await app.request(
      '/remote-access/user/api/chats/active?agentId=agent-1&spoofEmail=allen@aglit.ai',
      {
        method: 'GET',
        headers: {
          Cookie: 'aglit_session_id=session-user-1',
          Accept: 'application/json',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    fetchSpy.mockRestore();
  });

  it('applies spoofEmail from referer query for @aglit.ai actors', async () => {
    const env = createEnv();
    await env.USER_REGISTRY.put(
      'user:aglit_emp_2',
      JSON.stringify({
        id: 'aglit_emp_2',
        userId: 'public-aglit-2',
        email: 'demo@aglit.ai',
        firstName: 'Demo',
        lastName: 'Aglit',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('demo@aglit.ai', 'aglit_emp_2');
    await env.USER_TUNNELS.put(
      'aglit_emp_2',
      JSON.stringify({
        userId: 'aglit_emp_2',
        tunnelUrl: 'https://tunnel.example.com',
        enabled: true,
      })
    );
    authState.session = {
      sessionId: 'session-emp-2',
      userId: 'aglit_emp_2',
      email: 'demo@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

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
      expect(headers.get('x-aglit-user-email')).toBe('allen@aglit.ai');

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
          Cookie: 'aglit_session_id=session-emp-2',
          Referer: 'https://app.aglit.ai/remote-access/user?spoofEmail=allen@aglit.ai',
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
    expect(agentFetchOrigins.some(url => url.includes('https://win-tunnel.example.com'))).toBe(
      true
    );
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
