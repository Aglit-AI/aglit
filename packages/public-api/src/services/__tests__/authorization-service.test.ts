import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { webcrypto } from 'crypto';
import type { User } from '@aglit-ai/types';
import { AuthorizationService } from '../authorization-service';
import { createInMemoryKV } from '../../worker/__tests__/helpers/in-memory-kv';

const globalWithCrypto = globalThis as typeof globalThis & { crypto?: Crypto };
if (!globalWithCrypto.crypto) {
  globalWithCrypto.crypto = webcrypto as unknown as Crypto;
}

describe('AuthorizationService', () => {
  let kv: ReturnType<typeof createInMemoryKV>;
  let service: AuthorizationService;

  const signingKey = 'test-session-hmac-key';

  beforeEach(() => {
    kv = createInMemoryKV();
    service = new AuthorizationService(kv as any, { sessionSigningKey: signingKey });
    jest.restoreAllMocks();
  });

  it('creates signed cookies and validates them without a session KV record', async () => {
    const user = { id: 'user-1', email: 'user@example.com' } as User;
    const session = await service.createSession(user);
    const cookieValue = service.toSessionCookieValue(session);
    expect(cookieValue.startsWith('s1.')).toBe(true);
    expect(await kv.get(`session:${session.sessionId}`, 'text')).toBeNull();

    const validated = await service.validateSession(cookieValue);
    expect(validated?.userId).toBe('user-1');
    expect(validated?.csrfToken).toBe(session.csrfToken);
  });

  it('rejects opaque legacy session cookies', async () => {
    const getSpy = jest.spyOn(kv, 'get');
    await kv.put(
      'session:session-cache-test',
      JSON.stringify({
        sessionId: 'session-cache-test',
        userId: 'user-1',
        email: 'user@example.com',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        isValid: true,
        csrfToken: 'csrf-token',
      })
    );

    await expect(service.validateSession('session-cache-test')).resolves.toBeNull();
    expect(getSpy).not.toHaveBeenCalledWith('session:session-cache-test', expect.anything());
  });

  it('validates signed session cookies without reading the session KV record', async () => {
    const user = { id: 'user-1', email: 'user@example.com' } as User;
    const session = await service.createSession(user);
    const cookieValue = service.toSessionCookieValue(session);
    expect(cookieValue.startsWith('s1.')).toBe(true);

    const getSpy = jest.spyOn(kv, 'get');
    const validated = await service.validateSession(cookieValue);
    expect(validated?.userId).toBe('user-1');
    expect(validated?.csrfToken).toBe(session.csrfToken);
    expect(getSpy).not.toHaveBeenCalledWith(`session:${session.sessionId}`, expect.anything());
  });

  it('rejects a tampered signed session cookie', async () => {
    const user = { id: 'user-1', email: 'user@example.com' } as User;
    const session = await service.createSession(user);
    const cookieValue = service.toSessionCookieValue(session);
    const tampered = `${cookieValue.slice(0, -1)}${cookieValue.endsWith('a') ? 'b' : 'a'}`;

    await expect(service.validateSession(tampered)).resolves.toBeNull();
  });

  it('rejects a signed session cookie after logout revoke', async () => {
    const user = { id: 'user-1', email: 'user@example.com' } as User;
    const session = await service.createSession(user);
    const cookieValue = service.toSessionCookieValue(session);
    await service.invalidateSession(session.sessionId);

    await expect(service.validateSession(cookieValue)).resolves.toBeNull();
  });

  it('rejects a stolen HMAC cookie after logout even if another isolate cached the session', async () => {
    const user = { id: 'user-1', email: 'user@example.com' } as User;
    const session = await service.createSession(user);
    const cookieValue = service.toSessionCookieValue(session);
    const store = new Map<string, string>();
    const previousCaches = (globalThis as { caches?: unknown }).caches;
    (globalThis as unknown as { caches?: { default: unknown } }).caches = {
      default: {
        match: async (request: Request) => {
          const value = store.get(new URL(request.url).pathname);
          return value == null ? undefined : new Response(value);
        },
        put: async (request: Request, response: Response) => {
          store.set(new URL(request.url).pathname, await response.text());
        },
        delete: async (request: Request) => store.delete(new URL(request.url).pathname),
      },
    };
    try {
      await service.validateSession(cookieValue);
      await service.invalidateSession(session.sessionId);
      await expect(service.validateSession(cookieValue)).resolves.toBeNull();
    } finally {
      if (previousCaches === undefined) {
        delete (globalThis as { caches?: unknown }).caches;
      } else {
        (globalThis as { caches?: unknown }).caches = previousCaches;
      }
    }
  });

  it('revokes HMAC cookies when logout receives the signed cookie value', async () => {
    const user = { id: 'user-1', email: 'user@example.com' } as User;
    const session = await service.createSession(user);
    const cookieValue = service.toSessionCookieValue(session);
    await service.invalidateSession(cookieValue);

    await expect(service.validateSession(cookieValue)).resolves.toBeNull();
  });

  it('stores and reads OAuth tokens under the inner session id when given a signed cookie', async () => {
    const user = { id: 'user-1', email: 'user@example.com' } as User;
    const session = await service.createSession(user);
    const cookieValue = service.toSessionCookieValue(session);
    await service.storeSessionTokens(cookieValue, {
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      expiresInSeconds: 60,
    });

    await expect(service.getSessionTokens(session.sessionId)).resolves.toMatchObject({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
    });
    await expect(service.getSessionTokens(cookieValue)).resolves.toMatchObject({
      accessToken: 'access-token',
    });
  });

  it('skips origin revoke KV when the shared Cache API already has a not-revoked entry', async () => {
    const user = { id: 'user-1', email: 'user@example.com' } as User;
    const session = await service.createSession(user);
    const cookieValue = service.toSessionCookieValue(session);
    const store = new Map<string, string>();
    const previousCaches = (globalThis as { caches?: unknown }).caches;
    (globalThis as unknown as { caches?: { default: unknown } }).caches = {
      default: {
        match: async (request: Request) => {
          const value = store.get(new URL(request.url).pathname);
          return value == null ? undefined : new Response(value);
        },
        put: async (request: Request, response: Response) => {
          store.set(new URL(request.url).pathname, await response.text());
        },
        delete: async (request: Request) => store.delete(new URL(request.url).pathname),
      },
    };
    try {
      const writerKv = createInMemoryKV();
      const writer = new AuthorizationService(writerKv as any, { sessionSigningKey: signingKey });
      await writer.validateSession(cookieValue);
      const readerKv = createInMemoryKV();
      const reader = new AuthorizationService(readerKv as any, { sessionSigningKey: signingKey });
      const getSpy = jest.spyOn(readerKv, 'get');
      const validated = await reader.validateSession(cookieValue);
      expect(validated?.userId).toBe('user-1');
      expect(getSpy).not.toHaveBeenCalled();
    } finally {
      if (previousCaches === undefined) {
        delete (globalThis as { caches?: unknown }).caches;
      } else {
        (globalThis as { caches?: unknown }).caches = previousCaches;
      }
    }
  });

  it('reuses the isolate session cache for repeated validations', async () => {
    const user = { id: 'user-1', email: 'user@example.com' } as User;
    const session = await service.createSession(user);
    const cookieValue = service.toSessionCookieValue(session);
    await service.validateSession(cookieValue);
    const getSpy = jest.spyOn(kv, 'get');
    const validated = await service.validateSession(cookieValue);

    expect(validated?.userId).toBe('user-1');
    expect(getSpy.mock.calls.every(([key]) => String(key).startsWith('session-revoke:'))).toBe(
      true
    );
  });

  it('surfaces revoke-store failures when the caller requires an authoritative result', async () => {
    const user = { id: 'user-1', email: 'user@example.com' } as User;
    const session = await service.createSession(user);
    const cookieValue = service.toSessionCookieValue(session);
    const isolatedKv = createInMemoryKV();
    const isolated = new AuthorizationService(isolatedKv as any, { sessionSigningKey: signingKey });
    jest.spyOn(isolatedKv, 'get').mockRejectedValueOnce(new Error('temporary KV failure'));

    await expect(
      isolated.validateSession(cookieValue, { throwOnUnavailable: true })
    ).rejects.toThrow('temporary KV failure');
  });

  it('returns null for unsigned cookies without consulting session KV', async () => {
    const getSpy = jest.spyOn(kv, 'get');
    await expect(service.validateSession('opaque-legacy-cookie')).resolves.toBeNull();
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('does not treat an unrevoked actor session id as missing', async () => {
    const { token } = await service.createSpoofToken({
      actorUserId: 'employee-1',
      actorEmail: 'allen@aglit.ai',
      actorSessionId: 'never-issued-session',
      subjectUserId: 'subject-1',
      subjectEmail: 'customer@example.com',
    });

    const validated = await service.validateSpoofToken(token);
    expect(validated?.actorSessionId).toBe('never-issued-session');
  });

  it('keeps spoof tokens valid when the bound actor session is not revoked', async () => {
    const actor = await service.createSession({
      id: 'employee-1',
      email: 'allen@aglit.ai',
    } as User);

    const { token } = await service.createSpoofToken({
      actorUserId: 'employee-1',
      actorEmail: 'allen@aglit.ai',
      actorSessionId: actor.sessionId,
      subjectUserId: 'subject-1',
      subjectEmail: 'customer@example.com',
    });

    const validated = await service.validateSpoofToken(token);
    expect(validated?.actorEmail).toBe('allen@aglit.ai');
    expect(validated?.actorSessionId).toBe(actor.sessionId);
  });

  it('invalidates spoof tokens when the bound actor session is revoked', async () => {
    const actor = await service.createSession({
      id: 'employee-1',
      email: 'allen@aglit.ai',
    } as User);
    const { token } = await service.createSpoofToken({
      actorUserId: 'employee-1',
      actorEmail: 'allen@aglit.ai',
      actorSessionId: actor.sessionId,
      subjectUserId: 'subject-1',
      subjectEmail: 'customer@example.com',
    });
    await service.invalidateSession(actor.sessionId);

    await expect(service.validateSpoofToken(token)).resolves.toBeNull();
  });

  it('rejects expired signed session cookies', async () => {
    const user = { id: 'user-1', email: 'user@example.com' } as User;
    const session = await service.createSession(user);
    const expired = {
      ...session,
      createdAt: new Date(Date.now() - 120_000).toISOString(),
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    };
    const cookieValue = service.toSessionCookieValue(expired);

    await expect(service.validateSession(cookieValue)).resolves.toBeNull();
  });

  it('extracts session and csrf cookies', () => {
    const sessionId = service.extractSessionFromCookie(
      'foo=bar; aglit_session_id=session-789; other=1'
    );
    const csrf = service.extractCsrfFromCookie('aglit_csrf_token=token%3D; other=1');

    expect(sessionId).toBe('session-789');
    expect(csrf).toBe('token=');
  });

  it('builds secure cookie options without defaults', () => {
    const options = service.getSecureCookieOptions({
      secure: false,
      sameSite: 'Strict',
      maxAgeSeconds: 60,
      domain: 'example.com',
      httpOnly: false,
    });

    expect(options).toContain('SameSite=Strict');
    expect(options).toContain('Max-Age=60');
    expect(options).toContain('Domain=example.com');
    expect(options).toContain('Path=/');
    expect(options).not.toContain('Secure');
    expect(options).not.toContain('HttpOnly');
  });

  it('defaults cookie options to secure HttpOnly with Lax same-site', () => {
    const options = service.getSecureCookieOptions();

    expect(options).toContain('HttpOnly');
    expect(options).toContain('Secure');
    expect(options).toContain('SameSite=Lax');
    expect(options).toContain('Path=/');
  });

  it('validates CSRF tokens strictly', () => {
    expect(service.validateCsrfToken('token', 'token')).toBe(true);
    expect(service.validateCsrfToken('token', 'other')).toBe(false);
    expect(service.validateCsrfToken('', 'token')).toBe(false);
    expect(service.validateCsrfToken('token', '')).toBe(false);
  });

  it('stores and loads session token records', async () => {
    await service.storeSessionTokens('session-abc', {
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresInSeconds: 60,
    });

    const record = await service.getSessionTokens('session-abc');
    expect(record?.accessToken).toBe('access');
    expect(record?.refreshToken).toBe('refresh');
    expect(record?.expiresAt).toBeDefined();
  });

  it('removes invalid session token records', async () => {
    await kv.put('session-token:bad', 'not-json');

    const record = await service.getSessionTokens('bad');
    expect(record).toBeNull();
    const stored = await kv.get('session-token:bad', 'text');
    expect(stored).toBeNull();
  });

  it('stores hashed rotating refresh credentials for email sessions', async () => {
    const issued = await service.createEmailSessionRefreshToken({
      id: 'email-user-1',
      email: 'Email.User@Example.com',
    });

    expect(issued.refreshToken).toMatch(/^aglit_email_refresh_[a-f0-9]{64}$/);
    expect(await kv.get(`email-session-refresh:${issued.refreshToken}`, 'text')).toBeNull();

    const rotated = await service.rotateEmailSessionRefreshToken(issued.refreshToken);
    expect(rotated).toMatchObject({
      record: { userId: 'email-user-1', email: 'email.user@example.com' },
    });
    expect(rotated?.refreshToken).not.toBe(issued.refreshToken);
    await expect(service.rotateEmailSessionRefreshToken(issued.refreshToken)).resolves.toBeNull();
    await expect(
      service.rotateEmailSessionRefreshToken(rotated?.refreshToken ?? '')
    ).resolves.toMatchObject({
      record: { userId: 'email-user-1', email: 'email.user@example.com' },
    });

    const revocable = await service.createEmailSessionRefreshToken({
      id: 'email-user-1',
      email: 'email.user@example.com',
    });
    await service.invalidateEmailSessionRefreshToken(revocable.refreshToken);
    await expect(
      service.rotateEmailSessionRefreshToken(revocable.refreshToken)
    ).resolves.toBeNull();
  });

  it('uses Gmail profile as identity fallback for Gmail-scoped Google tokens', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        emailAddress: 'allen@aglit.ai',
      })
    );

    const userInfo = await service.verifyGoogleGmailAccessToken('gmail-access-token');

    expect(userInfo).toEqual({
      id: 'allen@aglit.ai',
      email: 'allen@aglit.ai',
      verified_email: true,
      given_name: '',
      family_name: '',
      picture: '',
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://gmail.googleapis.com/gmail/v1/users/me/profile',
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        headers: { Authorization: 'Bearer gmail-access-token' },
      })
    );
  });

  it('verifies Google ID tokens without requesting Google API access scopes', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        aud: 'login-client-id',
        sub: 'google-user-1',
        email: 'user@example.com',
        email_verified: 'true',
        given_name: 'Test',
        family_name: 'User',
        picture: 'https://example.com/user.png',
        exp: Math.floor(Date.now() / 1000) + 60,
      })
    );

    const userInfo = await service.verifyGoogleLoginIdentityToken('id-token', ['login-client-id']);

    expect(userInfo).toEqual({
      id: 'google-user-1',
      email: 'user@example.com',
      verified_email: true,
      given_name: 'Test',
      family_name: 'User',
      picture: 'https://example.com/user.png',
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://oauth2.googleapis.com/tokeninfo?id_token=id-token',
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it('rejects Google ID tokens for unexpected login clients', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        aud: 'other-client-id',
        sub: 'google-user-1',
        email: 'user@example.com',
        email_verified: true,
        exp: Math.floor(Date.now() / 1000) + 60,
      })
    );

    await expect(
      service.verifyGoogleLoginIdentityToken('id-token', ['login-client-id'])
    ).resolves.toBeNull();
  });

  it('creates an X OAuth 1.0a request token and auth URL', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('oauth_token=req-token&oauth_token_secret=req-secret', {
        status: 200,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      })
    );

    const result = await service.createXRequestToken(
      'http://localhost:6173/oauth/callback',
      'consumer-key',
      'consumer-secret'
    );

    expect(result).toEqual({
      oauthToken: 'req-token',
      oauthTokenSecret: 'req-secret',
      authUrl: 'https://api.x.com/oauth/authenticate?oauth_token=req-token',
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.x.com/oauth/request_token',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: expect.stringContaining('OAuth '),
        }),
      })
    );
  });

  it('exchanges an X OAuth 1.0a request token for user info', async () => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          'oauth_token=access-token&oauth_token_secret=access-secret&user_id=12345&screen_name=allenx',
          {
            status: 200,
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id_str: '12345',
            name: 'Allen Wang',
            screen_name: 'allenx',
            email: 'allen@example.com',
            profile_image_url_https: 'https://img.example.com/x.jpg',
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        )
      );

    const result = await service.exchangeXOAuth1RequestToken(
      'request-token',
      'verifier-123',
      'request-secret',
      'consumer-key',
      'consumer-secret'
    );

    expect(result).toEqual({
      accessToken: 'access-token',
      accessTokenSecret: 'access-secret',
      userInfo: {
        id: '12345',
        name: 'Allen Wang',
        username: 'allenx',
        confirmed_email: 'allen@example.com',
        profile_image_url: 'https://img.example.com/x.jpg',
      },
    });
    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      'https://api.x.com/1.1/account/verify_credentials.json?include_email=true&skip_status=true&include_entities=false',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: expect.stringContaining('OAuth '),
        }),
      })
    );
  });
});
