import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { webcrypto } from 'crypto';
import app from '../user-management-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';
import { TeamAccessState } from '../team-access-state';
import type { DurableObjectState } from '@cloudflare/workers-types';

type MockSession = {
  sessionId: string;
  userId: string;
  email: string;
  createdAt: string;
  expiresAt: string;
  isValid: boolean;
  csrfToken: string;
};

type MockGoogleUser = {
  id: string;
  email: string;
  given_name?: string;
  family_name?: string;
  picture?: string;
};

type MockTokenResult = {
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
  scopes?: string[];
  userInfo: MockGoogleUser;
};

type MockFacebookTokenResult = {
  accessToken?: string;
  expiresIn?: number;
  scopes?: string[];
  userInfo?: {
    id: string;
    email?: string;
    name?: string;
    first_name?: string;
    last_name?: string;
  };
};

type MockXTokenResult = {
  accessToken?: string;
  accessTokenSecret?: string;
  refreshToken?: string;
  expiresIn?: number;
  scopes?: string[];
  userInfo?: {
    id: string;
    confirmed_email?: string;
    username?: string;
    name?: string;
  };
};

type MockXRequestTokenResult = {
  oauthToken: string;
  oauthTokenSecret: string;
  authUrl: string;
};

const hashPushToken = async (token: string): Promise<string> => {
  const encoder = new TextEncoder();
  const data = encoder.encode(token);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray
    .slice(0, 16)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
};

const resolveFetchUrl = (input: Parameters<typeof fetch>[0]): string => {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
};

const decodeBase64UrlUtf8 = (value: string): string => {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const paddingLength = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(`${normalized}${'='.repeat(paddingLength)}`, 'base64').toString('utf8');
};

const authState: {
  session: MockSession | null;
  bearerUser: MockGoogleUser | null;
  tokenResult: MockTokenResult | null;
  facebookTokenResult: MockFacebookTokenResult | null;
  xTokenResult: MockXTokenResult | null;
  xRequestTokenResult: MockXRequestTokenResult | null;
  spoofRecord: {
    token: string;
    record: {
      actorUserId: string;
      actorEmail: string;
      actorSessionId?: string | null;
      subjectUserId: string;
      subjectEmail: string;
      subjectFirstName?: string;
      subjectLastName?: string;
      subjectPicture?: string;
      expiresAt: string;
    };
  } | null;
} = {
  session: null,
  bearerUser: null,
  tokenResult: null,
  facebookTokenResult: null,
  xTokenResult: null,
  xRequestTokenResult: null,
  spoofRecord: null,
};

const globalWithCrypto = globalThis as typeof globalThis & {
  crypto?: Crypto;
  atob?: (input: string) => string;
  btoa?: (input: string) => string;
  EmailMessage?: new (
    from: string,
    to: string,
    raw: unknown
  ) => {
    from: string;
    to: string;
    raw: unknown;
  };
};

beforeAll(() => {
  if (!globalWithCrypto.crypto) {
    globalWithCrypto.crypto = webcrypto as unknown as Crypto;
  }
  if (!globalWithCrypto.atob) {
    globalWithCrypto.atob = (input: string) => Buffer.from(input, 'base64').toString('binary');
  }
  if (!globalWithCrypto.btoa) {
    globalWithCrypto.btoa = (input: string) => Buffer.from(input, 'binary').toString('base64');
  }
  if (!globalWithCrypto.EmailMessage) {
    globalWithCrypto.EmailMessage = class {
      from: string;
      to: string;
      raw: unknown;

      constructor(from: string, to: string, raw: unknown) {
        this.from = from;
        this.to = to;
        this.raw = raw;
      }
    };
  }
});

const mockAuthService = {
  getSessionCookieName: jest.fn(() => 'aglit_session_id'),
  getCsrfCookieName: jest.fn(() => 'aglit_csrf_token'),
  getCsrfCookieOptions: jest.fn(() => 'Path=/; HttpOnly'),
  getSecureCookieOptions: jest.fn(() => 'Path=/; HttpOnly'),
  extractSessionFromCookie: jest.fn((cookieHeader?: string | null) => {
    if (!cookieHeader) {
      return null;
    }
    const match = cookieHeader.match(/aglit_session_id=([^;]+)/);
    return match?.[1] ?? null;
  }),
  validateSession: jest.fn(async () => authState.session),
  validateCsrfToken: jest.fn(
    (expected: string | null | undefined, provided: string | null | undefined) =>
      Boolean(expected) && expected === provided
  ),
  verifyGoogleApiAccessToken: jest.fn(async () => authState.bearerUser),
  verifyGoogleLoginIdentityToken: jest.fn(async () => authState.bearerUser),
  invalidateSession: jest.fn(async () => true),
  sessionIsRevoked: jest.fn(async () => false),
  toSessionCookieValue: jest.fn((session: MockSession) => session.sessionId),
  createSession: jest.fn(async () => {
    if (authState.session) {
      return authState.session;
    }
    return {
      sessionId: 'session-123',
      userId: 'user-123',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
  }),
  exchangeCodeForToken: jest.fn(async () => authState.tokenResult),
  exchangeFacebookAuthorizationCode: jest.fn(async () => authState.facebookTokenResult),
  exchangeXAuthorizationCode: jest.fn(async () => authState.xTokenResult),
  createXRequestToken: jest.fn(async () => authState.xRequestTokenResult),
  exchangeXOAuth1RequestToken: jest.fn(async () => authState.xTokenResult),
  verifyAppleIdentityToken: jest.fn(async () => null),
  generateAppleClientSecret: jest.fn(async () => 'secret'),
  exchangeAppleAuthorizationCode: jest.fn(async () => null),
  refreshAppleToken: jest.fn(async () => null),
  refreshXToken: jest.fn(async () => null),
  refreshAccessToken: jest.fn(async () => null),
  createEmailSessionRefreshToken: jest.fn(async () => ({
    refreshToken: 'aglit_email_refresh_test',
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
  })),
  rotateEmailSessionRefreshToken: jest.fn(async () => null),
  invalidateEmailSessionRefreshToken: jest.fn(async () => undefined),
  storeSessionTokens: jest.fn(async () => undefined),
  getSessionTokens: jest.fn(async () => null),
  createSpoofToken: jest.fn(
    async (input: {
      actorUserId: string;
      actorEmail: string;
      actorSessionId?: string | null;
      subjectUserId: string;
      subjectEmail: string;
      subjectFirstName?: string;
      subjectLastName?: string;
      subjectPicture?: string;
    }) => {
      const result = {
        token: 'aglit_spoof_testtoken',
        record: {
          actorUserId: input.actorUserId,
          actorEmail: input.actorEmail,
          actorSessionId: input.actorSessionId ?? null,
          subjectUserId: input.subjectUserId,
          subjectEmail: input.subjectEmail,
          subjectFirstName: input.subjectFirstName,
          subjectLastName: input.subjectLastName,
          subjectPicture: input.subjectPicture,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      };
      authState.spoofRecord = result;
      return result;
    }
  ),
  validateSpoofToken: jest.fn(async (token: string) =>
    authState.spoofRecord?.token === token ? authState.spoofRecord.record : null
  ),
  invalidateSpoofToken: jest.fn(async (token: string) => {
    if (authState.spoofRecord?.token === token) {
      authState.spoofRecord = null;
    }
  }),
};

jest.mock('../../services/authorization-service', () => {
  return {
    AuthorizationService: jest.fn().mockImplementation(() => mockAuthService),
    createAuthorizationService: jest.fn(() => mockAuthService),
  };
});

const createEnv = () => ({
  USER_REGISTRY: createInMemoryKV(),
  SCOPED_REMOTE_DEVICES: createInMemoryKV(),
  USER_TUNNELS: createInMemoryKV(),
  USER_SESSIONS: createInMemoryKV(),
  SUBDOMAIN_REGISTRY: createInMemoryKV(),
  SUBSCRIPTION_REGISTRY: createInMemoryKV(),
  PUSH_DEVICES: createInMemoryKV(),
  EMAIL_TO_USER_ID: createInMemoryKV(),
  ENTERPRISE_SEATS: createInMemoryKV(),
  AGENT_STORE: createInMemoryKV(),
  ENVIRONMENT: 'test',
  GOOGLE_CLIENT_ID: 'client',
  GOOGLE_CLIENT_SECRET: 'secret',
  APPLE_CLIENT_ID: 'apple-client',
  APPLE_BUNDLE_ID: 'ai.aglit.mobile',
  APPLE_TEAM_ID: 'apple-team',
  APPLE_KEY_ID: 'apple-key',
  APPLE_PRIVATE_KEY: 'apple-private',
  FACEBOOK_LOGIN_APP_ID: 'facebook-login-app-id',
  FACEBOOK_LOGIN_APP_SECRET: 'facebook-login-app-secret',
  FACEBOOK_API_APP_ID: 'facebook-api-app-id',
  FACEBOOK_API_APP_SECRET: 'facebook-api-app-secret',
  FACEBOOK_APP_ID: 'facebook-app-id',
  FACEBOOK_APP_SECRET: 'facebook-app-secret',
  X_CLIENT_ID: 'x-client-id',
  X_CLIENT_SECRET: 'x-client-secret',
  X_CONSUMER_KEY: 'x-consumer-key',
  X_CONSUMER_SECRET: 'x-consumer-secret',
  APNS_KEY: 'REDACTED PRIVATE KEY',
  APNS_KEY_ID: 'apns-key-id',
  APNS_TEAM_ID: 'apns-team',
  AGLIT_EMAIL_LOGIN_SIGNING_KEY: 'email-login-signing-secret',
  GOOGLE_GMAIL_SEND_CLIENT_ID: 'gmail-send-client-id',
  GOOGLE_GMAIL_SEND_CLIENT_SECRET: 'gmail-send-client-secret',
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON: JSON.stringify({
    client_email: 'allen@aglit.ai',
    private_key: TEST_GMAIL_SERVICE_ACCOUNT_PRIVATE_KEY,
    token_uri: 'https://oauth2.googleapis.com/token',
  }),
  GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL: 'no-reply@aglit.ai',
  DOMAIN_NAME: 'example.aglit.ai',
  STRIPE_SECRET_KEY: 'sk_test_dummy',
  STRIPE_PRO_PRICE_ID: 'stripe-pro',
  STRIPE_BUSINESS_PRICE_ID: 'stripe-business',
  STRIPE_ENTERPRISE_PRICE_ID: 'stripe-enterprise',
  STRIPE_WEBHOOK_SECRET: 'stripe-webhook',
});

const sessionCookie = 'aglit_session_id=session-123; aglit_csrf_token=csrf-token';

const TEST_GMAIL_SERVICE_ACCOUNT_PRIVATE_KEY = `REDACTED PRIVATE KEY`;

const putCompanyMembership = async (
  env: ReturnType<typeof createEnv>,
  membership: {
    userId: string;
    userEmail: string;
    scopeType: 'company' | 'organization' | 'team';
    scopeId: string;
    companyId: string;
    organizationId?: string;
    teamId?: string;
    role: 'company_admin' | 'organization_admin' | 'team_admin' | 'member';
  }
): Promise<void> => {
  const record = {
    id: `membership-${membership.userId}-${membership.scopeType}-${membership.scopeId}-${membership.role}`,
    ...membership,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await env.USER_REGISTRY.put(
    `company-membership-user:${membership.userId}:${membership.scopeType}:${membership.scopeId}:${membership.role}`,
    JSON.stringify(record)
  );
};

const putUserRecord = async (
  env: ReturnType<typeof createEnv>,
  user: {
    id: string;
    userId?: string;
    email: string;
    firstName?: string;
    lastName?: string;
    provider?: 'google' | 'apple' | 'x';
    plan?: 'Free' | 'Pro' | 'Business' | 'EnterpriseBasic' | 'EnterprisePro';
    planExpirationDate?: number;
    subscriptionID?: string;
    isAutomaticRenewalDisabled?: boolean;
  }
): Promise<void> => {
  const nowIso = new Date().toISOString();
  const record = {
    id: user.id,
    userId: user.userId ?? `${user.id}-public`,
    email: user.email,
    firstName: user.firstName ?? 'Test',
    lastName: user.lastName ?? 'User',
    createdAt: nowIso,
    updatedAt: nowIso,
    provider: user.provider ?? 'google',
    plan: user.plan ?? 'Free',
    planExpirationDate: user.planExpirationDate ?? new Date('2099-01-01T00:00:00.000Z').getTime(),
    ...(user.subscriptionID ? { subscriptionID: user.subscriptionID } : {}),
    ...(typeof user.isAutomaticRenewalDisabled === 'boolean'
      ? { isAutomaticRenewalDisabled: user.isAutomaticRenewalDisabled }
      : {}),
  };

  await Promise.all([
    env.USER_REGISTRY.put(`user:${user.id}`, JSON.stringify(record)),
    env.USER_REGISTRY.put(`user_public:${record.userId}`, user.id),
    env.EMAIL_TO_USER_ID.put(user.email, user.id),
  ]);
};

describe('User management auth routes', () => {
  beforeEach(() => {
    authState.session = null;
    authState.bearerUser = null;
    authState.tokenResult = null;
    authState.facebookTokenResult = null;
    authState.xTokenResult = null;
    authState.xRequestTokenResult = null;
    authState.spoofRecord = null;
    jest.clearAllMocks();
  });

  it.each(['same-origin', 'cross-site', undefined])(
    'establishes a browser socket session only for same-origin verified OAuth (%s)',
    async site => {
      const env = createEnv();
      const now = new Date().toISOString();
      await env.USER_REGISTRY.put(
        'user:google_google-77',
        JSON.stringify({
          id: 'google_google-77',
          userId: 'public-google-77',
          email: 'allen@aglit.ai',
          firstName: 'Meridian',
          lastName: 'Member',
          createdAt: now,
          updatedAt: now,
          provider: 'google',
          plan: 'Free',
          isAutomaticRenewalDisabled: false,
        })
      );
      await env.EMAIL_TO_USER_ID.put('allen@aglit.ai', 'google_google-77');
      authState.bearerUser = { id: 'google-77', email: 'allen@aglit.ai' };
      const response = await app.request(
        'https://console.aglit.ai/me',
        {
          headers: {
            Authorization: 'Bearer verified-token',
            ...(site ? { 'Sec-Fetch-Site': site } : {}),
          },
        },
        env
      );
      expect(response.status).toBe(200);
      if (site === 'same-origin') {
        expect(mockAuthService.createSession).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'google_google-77' })
        );
        expect(response.headers.get('Set-Cookie')).toContain('HttpOnly');
        expect(response.headers.get('Set-Cookie')).toContain('csrf-token');
      } else {
        expect(mockAuthService.createSession).not.toHaveBeenCalled();
      }
    }
  );

  it.each(['same-origin', 'cross-site', undefined])(
    'restores a cookie from a verified session header only for same-origin browsers (%s)',
    async site => {
      authState.session = {
        sessionId: 'restored-session',
        userId: 'user-123',
        email: 'user@example.com',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        isValid: true,
        csrfToken: 'csrf-token',
      };
      const response = await app.request(
        'https://console.aglit.ai/me',
        {
          headers: {
            'x-aglit-public-chat-session': 'restored-session',
            ...(site ? { 'Sec-Fetch-Site': site } : {}),
          },
        },
        createEnv()
      );
      expect(response.status).toBe(200);
      expect(mockAuthService.createSession).not.toHaveBeenCalled();
      const cookies = response.headers.get('Set-Cookie') || '';
      if (site === 'same-origin') {
        expect(cookies).toContain('aglit_session_id=restored-session');
        expect(cookies).toContain('HttpOnly');
      } else {
        expect(cookies).not.toContain('aglit_session_id=');
      }
    }
  );

  it('rejects requests without authentication', async () => {
    const response = await app.request('/me', { method: 'GET' }, createEnv());

    expect(response.status).toBe(401);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('Unauthorized');
  });

  it('accepts session cookies for safe requests', async () => {
    authState.session = {
      sessionId: 'session-123',
      userId: 'user-123',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const response = await app.request(
      '/me',
      {
        method: 'GET',
        headers: { Cookie: sessionCookie },
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { user?: { email?: string; id?: string } };
    expect(payload.user?.email).toBe('user@example.com');
    expect(payload.user?.id).toBe('user-123');
  });

  it('returns a retryable response instead of 401 when session verification is unavailable', async () => {
    mockAuthService.validateSession.mockRejectedValueOnce(new Error('temporary KV failure'));

    const response = await app.request(
      '/me',
      {
        method: 'GET',
        headers: { Cookie: sessionCookie },
      },
      createEnv()
    );

    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('1');
    const payload = (await response.json()) as { code?: string };
    expect(payload.code).toBe('auth_service_unavailable');
    expect(mockAuthService.validateSession).toHaveBeenCalledWith('session-123', {
      throwOnUnavailable: true,
    });
  });

  it('accepts mobile public session headers with CSRF for safe requests', async () => {
    authState.session = {
      sessionId: 'session-123',
      userId: 'user-123',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const response = await app.request(
      '/me',
      {
        method: 'GET',
        headers: {
          'x-aglit-public-chat-session': 'session-123',
          'X-AGLIT-CSRF': 'csrf-token',
        },
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    expect(mockAuthService.validateSession).toHaveBeenCalledWith('session-123', {
      throwOnUnavailable: true,
    });
    const payload = (await response.json()) as { user?: { email?: string; id?: string } };
    expect(payload.user?.email).toBe('user@example.com');
    expect(payload.user?.id).toBe('user-123');
  });

  it('accepts mobile public session headers without CSRF for safe requests', async () => {
    authState.session = {
      sessionId: 'session-123',
      userId: 'user-123',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const response = await app.request(
      '/me',
      {
        method: 'GET',
        headers: {
          'x-aglit-public-chat-session': 'session-123',
        },
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    expect(mockAuthService.validateSession).toHaveBeenCalledWith('session-123', {
      throwOnUnavailable: true,
    });
    const payload = (await response.json()) as { user?: { email?: string; id?: string } };
    expect(payload.user?.email).toBe('user@example.com');
    expect(payload.user?.id).toBe('user-123');
  });

  it('rejects state-changing requests with invalid CSRF token', async () => {
    authState.session = {
      sessionId: 'session-123',
      userId: 'user-123',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const response = await app.request(
      '/me',
      {
        method: 'PUT',
        headers: {
          Cookie: sessionCookie,
          'Content-Type': 'application/json',
          'X-AGLIT-CSRF': 'bad-token',
        },
        body: JSON.stringify({ firstName: 'Test' }),
      },
      createEnv()
    );

    expect(response.status).toBe(403);
    const payload = (await response.json()) as { error?: string; message?: string };
    expect(payload.error).toBe('Forbidden');
    expect(payload.message).toBe('Invalid CSRF token');
  });

  it('rejects state-changing mobile public session headers without CSRF', async () => {
    authState.session = {
      sessionId: 'session-123',
      userId: 'user-123',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const response = await app.request(
      '/me',
      {
        method: 'PUT',
        headers: {
          'x-aglit-public-chat-session': 'session-123',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ firstName: 'Test' }),
      },
      createEnv()
    );

    expect(response.status).toBe(403);
    const payload = (await response.json()) as { error?: string; message?: string };
    expect(payload.error).toBe('Forbidden');
    expect(payload.message).toBe('Invalid CSRF token');
  });

  it('rejects state-changing requests without a CSRF token', async () => {
    authState.session = {
      sessionId: 'session-123',
      userId: 'user-123',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const response = await app.request(
      '/me',
      {
        method: 'PUT',
        headers: {
          Cookie: sessionCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ firstName: 'Test' }),
      },
      createEnv()
    );

    expect(response.status).toBe(403);
    const payload = (await response.json()) as { error?: string; message?: string };
    expect(payload.error).toBe('Forbidden');
    expect(payload.message).toBe('Invalid CSRF token');
  });

  it('prefers a validated consolidated session over an optional bearer token', async () => {
    authState.session = {
      sessionId: 'session-123',
      userId: 'user-123',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    authState.bearerUser = {
      id: 'google-42',
      email: 'bearer@example.com',
      given_name: 'Bearer',
      family_name: 'User',
    };

    const response = await app.request(
      '/me',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
          Cookie: sessionCookie,
        },
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    expect(mockAuthService.validateSession).toHaveBeenCalledWith('session-123', {
      throwOnUnavailable: true,
    });
    expect(mockAuthService.verifyGoogleApiAccessToken).not.toHaveBeenCalled();
    const payload = (await response.json()) as { user?: { email?: string; id?: string } };
    expect(payload.user?.email).toBe('user@example.com');
    expect(payload.user?.id).toBe('user-123');
  });

  it('self-heals an expired bearer token when the consolidated session is valid', async () => {
    authState.session = {
      sessionId: 'session-123',
      userId: 'user-123',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const response = await app.request(
      '/me',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer expired-google-token',
          Cookie: sessionCookie,
        },
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    expect(mockAuthService.verifyGoogleApiAccessToken).not.toHaveBeenCalled();
    const payload = (await response.json()) as { user?: { email?: string } };
    expect(payload.user?.email).toBe('user@example.com');
  });

  it('adds allow-listed company association to /me using email domain and auto-default org', async () => {
    const env = createEnv();
    const now = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'user:google_google-77',
      JSON.stringify({
        id: 'google_google-77',
        userId: 'public-google-77',
        email: 'allen@aglit.ai',
        firstName: 'Meridian',
        lastName: 'Member',
        createdAt: now,
        updatedAt: now,
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('allen@aglit.ai', 'google_google-77');
    await env.USER_REGISTRY.put(
      'aglit-company:meridian.ai',
      JSON.stringify({
        domain: 'meridian.ai',
        firstSeenAt: now,
        lastSeenAt: now,
      })
    );

    authState.bearerUser = {
      id: 'google-77',
      email: 'allen@aglit.ai',
      given_name: 'Meridian',
      family_name: 'Member',
    };

    const response = await app.request(
      '/me',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      user?: {
        company?: {
          companyId?: string;
          companyName?: string;
          organizationId?: string;
        };
      };
    };
    expect(payload.user?.company?.companyId).toBe('meridian.ai');
    expect(payload.user?.company?.companyName).toBe('meridian.ai');
    expect(payload.user?.company?.organizationId).toBeUndefined();

    const defaultOrgMembership = await env.USER_REGISTRY.get(
      'company-membership-user:google_google-77:organization:Default:member'
    );
    const defaultTeamMembership = await env.USER_REGISTRY.get(
      'company-membership-user:google_google-77:team:Default:member'
    );
    expect(defaultOrgMembership).toBeNull();
    expect(defaultTeamMembership).toBeNull();
  });

  it('returns demo eligibility when the user email domain is allow-listed', async () => {
    const env = createEnv();
    const now = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'aglit-company:meridian.ai',
      JSON.stringify({
        domain: 'meridian.ai',
        firstSeenAt: now,
        lastSeenAt: now,
      })
    );

    authState.bearerUser = {
      id: 'google-81',
      email: 'allen@aglit.ai',
      given_name: 'Meridian',
      family_name: 'User',
    };

    const response = await app.request(
      '/me/demo-eligibility',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      success?: boolean;
      eligible?: boolean;
      companyDomain?: string | null;
      companyId?: string;
      companyName?: string;
    };
    expect(payload.success).toBe(true);
    expect(payload.eligible).toBe(true);
    expect(payload.companyDomain).toBe('meridian.ai');
    expect(payload.companyId).toBe('meridian.ai');
    expect(payload.companyName).toBe('meridian.ai');
  });

  it('stores agent email boxes on personal device registration and list responses', async () => {
    const env = createEnv();
    authState.session = {
      sessionId: 'session-123',
      userId: 'user-123',
      email: 'admin@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    await putUserRecord(env, {
      id: 'user-123',
      email: 'admin@aglit.ai',
    });
    await putCompanyMembership(env, {
      userId: 'user-123',
      userEmail: 'admin@aglit.ai',
      scopeType: 'company',
      scopeId: 'aglit.ai',
      companyId: 'aglit.ai',
      role: 'company_admin',
    });

    const response = await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: {
          Cookie: sessionCookie,
          'Content-Type': 'application/json',
          'X-AGLIT-CSRF': 'csrf-token',
        },
        body: JSON.stringify({
          deviceId: 'device-demo-mac',
          deviceName: 'Demo Mac',
          agentEmailBoxes: [
            {
              agentId: 'aglit-lucas-agent',
              actualEmail: 'Lucas-Device@aglit.ai',
              emailAlias: 'lucas@aglit.ai',
            },
          ],
          tunnelUrl: 'https://device-demo-mac.example.test',
          enabled: true,
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      success?: boolean;
      deviceId?: string;
    };
    expect(payload.success).toBe(true);
    expect(payload.deviceId).toBe('device-demo-mac');

    const stored = (await env.USER_TUNNELS.get('user-123', 'json')) as {
      devices?: Array<{
        agentEmailBoxes?: Array<{ agentId?: string; actualEmail?: string; emailAlias?: string }>;
      }>;
    } | null;
    expect(stored?.devices?.[0]?.agentEmailBoxes).toEqual([
      {
        agentId: 'aglit-lucas-agent',
        actualEmail: 'lucas-device@aglit.ai',
        emailAlias: 'lucas@aglit.ai',
      },
    ]);

    const listResponse = await app.request(
      '/me/devices',
      {
        method: 'GET',
        headers: {
          Cookie: sessionCookie,
        },
      },
      env
    );

    expect(listResponse.status).toBe(200);
    const listPayload = (await listResponse.json()) as {
      devices?: Array<{
        deviceId?: string;
        lastDesktopFrameUrl?: string;
        lastDesktopFrameUpdatedAt?: string;
        agentEmailBoxes?: Array<{ agentId?: string; actualEmail?: string; emailAlias?: string }>;
      }>;
    };
    const listedDevice = listPayload.devices?.find(device =>
      device.agentEmailBoxes?.some(box => box.actualEmail === 'lucas-device@aglit.ai')
    );
    expect(listedDevice?.agentEmailBoxes).toEqual([
      {
        agentId: 'aglit-lucas-agent',
        actualEmail: 'lucas-device@aglit.ai',
        emailAlias: 'lucas@aglit.ai',
      },
    ]);
    const latestFrameUrl = new URL(
      listedDevice?.lastDesktopFrameUrl ?? '',
      'https://console.aglit.ai'
    );
    expect(latestFrameUrl.pathname).toBe(
      '/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png'
    );
    expect(latestFrameUrl.searchParams.get('agentId')).toBe('root-agent');
    expect(latestFrameUrl.searchParams.get('deviceId')).toBe('device-demo-mac');
    expect(listedDevice?.lastDesktopFrameUpdatedAt).toEqual(expect.any(String));
  });

  it('returns demo ineligible when the user email domain is not allow-listed', async () => {
    authState.bearerUser = {
      id: 'google-82',
      email: 'allen@aglit.ai',
      given_name: 'Unknown',
      family_name: 'User',
    };

    const response = await app.request(
      '/me/demo-eligibility',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      success?: boolean;
      eligible?: boolean;
      companyDomain?: string | null;
    };
    expect(payload.success).toBe(true);
    expect(payload.eligible).toBe(false);
    expect(payload.companyDomain).toBe('unknown-domain.dev');
  });

  it('returns public email demo eligibility for allow-listed company domains', async () => {
    const env = createEnv();
    const now = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'aglit-company:meridian.ai',
      JSON.stringify({
        domain: 'meridian.ai',
        firstSeenAt: now,
        lastSeenAt: now,
      })
    );

    const response = await app.request(
      '/auth/email/demo-eligibility',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email: 'allen@aglit.ai' }),
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      success?: boolean;
      eligible?: boolean;
      companyDomain?: string | null;
      companyId?: string;
      companyName?: string;
    };
    expect(payload.success).toBe(true);
    expect(payload.eligible).toBe(true);
    expect(payload.companyDomain).toBe('meridian.ai');
    expect(payload.companyId).toBe('meridian.ai');
    expect(payload.companyName).toBe('meridian.ai');
  });

  it('returns public email demo ineligibility for unknown company domains', async () => {
    const response = await app.request(
      '/auth/email/demo-eligibility',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email: 'allen@aglit.ai' }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      success?: boolean;
      eligible?: boolean;
      companyDomain?: string | null;
    };
    expect(payload.success).toBe(true);
    expect(payload.eligible).toBe(false);
    expect(payload.companyDomain).toBe('unknown-domain.dev');
  });

  it('keeps organizationId optional and includes it only when membership provides it', async () => {
    const env = createEnv();
    const now = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'user:google_google-91',
      JSON.stringify({
        id: 'google_google-91',
        userId: 'public-google-91',
        email: 'allen@aglit.ai',
        firstName: 'Team',
        lastName: 'Lead',
        createdAt: now,
        updatedAt: now,
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('allen@aglit.ai', 'google_google-91');
    await env.USER_REGISTRY.put(
      'aglit-company:meridian.ai',
      JSON.stringify({
        domain: 'meridian.ai',
        firstSeenAt: now,
        lastSeenAt: now,
      })
    );
    await env.USER_REGISTRY.put(
      'company-membership-user:google_google-91:team:team-alpha:member',
      JSON.stringify({
        userId: 'google_google-91',
        companyId: 'meridian.ai',
        organizationId: 'org-meridian',
        teamId: 'team-alpha',
        role: 'member',
        updatedAt: now,
      })
    );

    authState.bearerUser = {
      id: 'google-91',
      email: 'allen@aglit.ai',
      given_name: 'Team',
      family_name: 'Lead',
    };

    const response = await app.request(
      '/me',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      user?: { company?: { organizationId?: string } };
    };
    expect(payload.user?.company?.organizationId).toBe('org-meridian');
  });

  it('returns aglit.ai as associated company from built-in allow-list', async () => {
    const env = createEnv();
    const now = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'user:google_google-500',
      JSON.stringify({
        id: 'google_google-500',
        userId: 'public-google-500',
        email: 'staff@aglit.ai',
        firstName: 'Aglit',
        lastName: 'Staff',
        createdAt: now,
        updatedAt: now,
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('staff@aglit.ai', 'google_google-500');

    authState.bearerUser = {
      id: 'google-500',
      email: 'staff@aglit.ai',
      given_name: 'Aglit',
      family_name: 'Staff',
    };

    const response = await app.request(
      '/me',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      user?: { company?: { companyId?: string; organizationId?: string } };
    };
    expect(payload.user?.company?.companyId).toBe('aglit.ai');
    expect(payload.user?.company?.organizationId).toBeUndefined();
  });

  it('rejects bearer tokens that fail validation', async () => {
    const response = await app.request(
      '/me',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bad-token',
        },
      },
      createEnv()
    );

    expect(response.status).toBe(401);
    const payload = (await response.json()) as { message?: string };
    expect(payload.message).toBe('Invalid or expired Google access token');
  });

  it('rejects cookies with invalid sessions', async () => {
    const response = await app.request(
      '/me',
      {
        method: 'GET',
        headers: { Cookie: sessionCookie },
      },
      createEnv()
    );

    expect(response.status).toBe(401);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe('Unauthorized');
  });

  it('clears auth cookies on logout', async () => {
    authState.session = {
      sessionId: 'session-123',
      userId: 'user-123',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const response = await app.request(
      '/me/logout',
      {
        method: 'POST',
        headers: {
          Cookie: sessionCookie,
          'Content-Type': 'application/json',
          'X-AGLIT-CSRF': 'csrf-token',
        },
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const setCookies =
      (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ??
      (response.headers.get('set-cookie') ? [response.headers.get('set-cookie') as string] : []);
    const allCookies = setCookies.join(' ');
    expect(allCookies).toContain('aglit_session_id=');
    expect(allCookies).toContain('aglit_csrf_token=');
    expect(allCookies).toContain('aglit_access_token=');
    expect(allCookies).toContain('aglit_refresh_token=');
    expect(allCookies).toContain('aglit_access_token_expires_at=');
  });

  it('rejects google OAuth callbacks with unexpected redirect origins', async () => {
    const response = await app.request(
      '/create-with-oauth',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'google',
          authorizationCode: 'code',
          redirectUri: 'https://evil.example.com/callback',
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(401);
    const payload = (await response.json()) as { message?: string };
    expect(payload.message).toBe('Invalid redirect origin');
  });

  it('creates a Google login session from a native identity token without Google API scopes', async () => {
    authState.bearerUser = {
      id: 'google-native-123',
      email: 'native-login@example.com',
      given_name: 'Native',
      family_name: 'Login',
      picture: 'https://example.com/avatar.png',
    };
    authState.session = {
      sessionId: 'session-google-native',
      userId: 'google_google-native-123',
      email: 'native-login@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const response = await app.request(
      '/create-with-oauth',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'google',
          loginIdentityToken: 'native-id-token',
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(201);
    expect(mockAuthService.verifyGoogleLoginIdentityToken).toHaveBeenCalledWith('native-id-token', [
      'client',
    ]);
    expect(mockAuthService.verifyGoogleApiAccessToken).not.toHaveBeenCalled();
    const payload = (await response.json()) as {
      user?: { email?: string; provider?: string };
      scopes?: string[];
    };
    expect(payload.user?.email).toBe('native-login@example.com');
    expect(payload.user?.provider).toBe('google');
    expect(payload.scopes).toEqual(['openid', 'email', 'profile']);
  });

  it('keeps Google provider refresh credentials separate from native app session refresh', async () => {
    const env = createEnv();
    const nowIso = new Date().toISOString();
    const email = 'native-existing-login@example.com';
    const userId = 'google_google-native-existing-123';
    const publicUserId = 'native-existing-public-id';

    await Promise.all([
      env.USER_REGISTRY.put(
        'user:' + userId,
        JSON.stringify({
          id: userId,
          userId: publicUserId,
          email,
          firstName: 'Existing',
          lastName: 'Native',
          createdAt: nowIso,
          updatedAt: nowIso,
          provider: 'google',
          plan: 'Free',
          planExpirationDate: new Date('2099-01-01T00:00:00.000Z').getTime(),
          googleRefreshToken: 'stale-google-refresh-token',
          googleAccessToken: 'stale-google-access-token',
          googleAccessTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        })
      ),
      env.USER_REGISTRY.put('user_public:' + publicUserId, userId),
      env.EMAIL_TO_USER_ID.put(email, userId),
    ]);

    authState.bearerUser = {
      id: 'google-native-existing-123',
      email,
      given_name: 'Existing',
      family_name: 'Native',
    };
    authState.session = {
      sessionId: 'session-google-native-existing',
      userId,
      email,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const response = await app.request(
      '/create-with-oauth',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'google',
          loginIdentityToken: 'native-existing-id-token',
        }),
      },
      env
    );

    expect(response.status).toBe(201);
    const payload = (await response.json()) as {
      accessToken?: string;
      refreshToken?: string;
      sessionId?: string;
      csrfToken?: string;
      user?: { email?: string };
    };
    expect(payload.user?.email).toBe(email);
    expect(payload.sessionId).toBe('session-google-native-existing');
    expect(payload.csrfToken).toBe('csrf-token');
    expect(payload.accessToken).toBeUndefined();
    expect(payload.refreshToken).toBe('aglit_email_refresh_test');
    expect(mockAuthService.storeSessionTokens).toHaveBeenCalledWith(
      'session-google-native-existing',
      expect.objectContaining({
        accessToken: undefined,
        refreshToken: 'aglit_email_refresh_test',
        expiresInSeconds: undefined,
      })
    );

    const persistedUser = await env.USER_REGISTRY.get('user:' + userId, 'json');
    expect(persistedUser?.googleRefreshToken).toBe('stale-google-refresh-token');
  });

  it('allows mobile Google native identity token audiences from configured OAuth clients', async () => {
    authState.bearerUser = {
      id: 'google-native-mobile-123',
      email: 'native-mobile-login@example.com',
      given_name: 'Native',
      family_name: 'Mobile',
    };
    authState.session = {
      sessionId: 'session-google-native-mobile',
      userId: 'google_google-native-mobile-123',
      email: 'native-mobile-login@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };
    const env = createEnv();
    (env as any).GOOGLE_LOGIN_IOS_CLIENT_ID = 'login-ios-client';
    (env as any).GOOGLE_LOGIN_ANDROID_CLIENT_ID = 'login-android-client';

    const response = await app.request(
      '/create-with-oauth',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'google',
          loginIdentityToken: 'native-mobile-id-token',
        }),
      },
      env
    );

    expect(response.status).toBe(201);
    expect(mockAuthService.verifyGoogleLoginIdentityToken).toHaveBeenCalledWith(
      'native-mobile-id-token',
      ['login-ios-client', 'login-android-client']
    );
    const payload = (await response.json()) as { refreshToken?: string };
    expect(payload.refreshToken).toBe('aglit_email_refresh_test');
    expect(mockAuthService.storeSessionTokens).toHaveBeenCalledWith(
      'session-google-native-mobile',
      expect.objectContaining({ refreshToken: 'aglit_email_refresh_test' })
    );
  });

  it('exchanges meta oauth code for graph token via public route', async () => {
    authState.facebookTokenResult = {
      accessToken: 'fb-access-token',
      expiresIn: 5184000,
      scopes: ['email', 'public_profile'],
      userInfo: {
        id: 'fb-user-123',
        email: 'facebook@example.com',
        name: 'Face Book',
        first_name: 'Face',
        last_name: 'Book',
      },
    };

    const response = await app.request(
      '/oauth/meta/exchange',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'facebook',
          authorizationCode: 'fb-auth-code',
          redirectUri: 'http://localhost:49217/oauth/facebook/callback',
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      accessToken?: string;
      user?: { email?: string };
      scopes?: string[];
    };
    expect(payload.accessToken).toBe('fb-access-token');
    expect(payload.user?.email).toBe('facebook@example.com');
    expect(payload.scopes).toEqual(expect.arrayContaining(['email', 'public_profile']));
  });

  it('requires identity token for Apple Sign In', async () => {
    const response = await app.request(
      '/create-with-oauth',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'apple',
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(400);
    const payload = (await response.json()) as { message?: string };
    expect(payload.message).toBe('identityToken is required for Apple Sign In');
  });

  it('rejects invalid Apple identity tokens', async () => {
    mockAuthService.verifyAppleIdentityToken.mockResolvedValueOnce(null);

    const response = await app.request(
      '/create-with-oauth',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'apple',
          identityToken: 'bad-token',
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(401);
    const payload = (await response.json()) as { message?: string };
    expect(payload.message).toBe('Invalid Apple identity token');
  });

  it('creates a user from the production Google OAuth callback and sets auth cookies', async () => {
    authState.tokenResult = {
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      expiresIn: 3600,
      userInfo: {
        id: 'google-123',
        email: 'google@example.com',
        given_name: 'Gwen',
        family_name: 'User',
      },
    };
    authState.session = {
      sessionId: 'session-999',
      userId: 'google_google-123',
      email: 'google@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const env = createEnv();
    (env as any).GOOGLE_LOGIN_CLIENT_ID = 'login-client';
    (env as any).GOOGLE_LOGIN_CLIENT_SECRET = 'login-secret';
    const executionCtx: ExecutionContext = {
      waitUntil: async (promise: Promise<unknown>) => promise,
      passThroughOnException: () => {},
      props: {},
    };

    const response = await app.request(
      '/create-with-oauth',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'google',
          authorizationCode: 'auth-code',
          redirectUri: 'https://console.aglit.ai/oauth/callback',
          oauthClientId: 'client',
        }),
      },
      env,
      executionCtx
    );

    expect(response.status).toBe(201);
    const payload = (await response.json()) as { user?: { email?: string }; sessionId?: string };
    expect(payload.user?.email).toBe('google@example.com');
    expect(payload.sessionId).toBe('session-999');

    const setCookies =
      (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ??
      (response.headers.get('set-cookie') ? [response.headers.get('set-cookie') as string] : []);
    const allCookies = setCookies.join(' ');
    expect(allCookies).toContain('aglit_session_id=session-999');
    expect(allCookies).toContain('aglit_csrf_token=');
    expect(allCookies).toContain('aglit_access_token=');
    expect(allCookies).toContain('aglit_refresh_token=');
    expect(allCookies).toContain('aglit_access_token_expires_at=');

    const storedUser = await env.USER_REGISTRY.get('user:google_google-123', 'json');
    expect(storedUser?.email).toBe('google@example.com');
    expect(storedUser?.googleRefreshToken).toBe('refresh-token');
    expect(mockAuthService.exchangeCodeForToken).toHaveBeenCalledWith(
      'auth-code',
      'client',
      'secret',
      'https://console.aglit.ai/oauth/callback'
    );
  });

  it('uses the requested Google credential source when client ids overlap', async () => {
    authState.tokenResult = {
      accessToken: 'gmail-access-token',
      refreshToken: 'gmail-refresh-token',
      expiresIn: 3600,
      userInfo: {
        id: 'google-gmail-123',
        email: 'allen@aglit.ai',
        given_name: 'Demo',
        family_name: 'Aglit',
      },
    };
    authState.session = {
      sessionId: 'session-gmail',
      userId: 'google_google-gmail-123',
      email: 'allen@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const env = createEnv();
    env.GOOGLE_CLIENT_ID = 'shared-client';
    env.GOOGLE_CLIENT_SECRET = 'workspace-secret';
    env.GOOGLE_GMAIL_SEND_CLIENT_ID = 'shared-client';
    env.GOOGLE_GMAIL_SEND_CLIENT_SECRET = 'gmail-secret';

    const response = await app.request(
      '/create-with-oauth',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'google',
          authorizationCode: 'gmail-auth-code',
          redirectUri: 'http://localhost:49117/oauth/google/callback',
          oauthClientId: 'shared-client',
          oauthCredentialSource: 'gmail_send',
        }),
      },
      env
    );

    expect(response.status).toBe(201);
    expect(mockAuthService.exchangeCodeForToken).toHaveBeenCalledWith(
      'gmail-auth-code',
      'shared-client',
      'gmail-secret',
      'http://localhost:49117/oauth/google/callback'
    );
  });

  it('prefers Gmail credentials for overlapping Google client ids when no source is supplied', async () => {
    authState.tokenResult = {
      accessToken: 'gmail-access-token',
      refreshToken: 'gmail-refresh-token',
      expiresIn: 3600,
      userInfo: {
        id: 'google-gmail-fallback-123',
        email: 'allen@aglit.ai',
        given_name: 'Demo',
        family_name: 'Aglit',
      },
    };
    authState.session = {
      sessionId: 'session-gmail-fallback',
      userId: 'google_google-gmail-fallback-123',
      email: 'allen@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const env = createEnv();
    env.GOOGLE_CLIENT_ID = 'shared-client';
    env.GOOGLE_CLIENT_SECRET = 'workspace-secret';
    env.GOOGLE_GMAIL_SEND_CLIENT_ID = 'shared-client';
    env.GOOGLE_GMAIL_SEND_CLIENT_SECRET = 'gmail-secret';

    const response = await app.request(
      '/create-with-oauth',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'google',
          authorizationCode: 'gmail-auth-code',
          redirectUri: 'http://localhost:49117/oauth/google/callback',
          oauthClientId: 'shared-client',
        }),
      },
      env
    );

    expect(response.status).toBe(201);
    expect(mockAuthService.exchangeCodeForToken).toHaveBeenCalledWith(
      'gmail-auth-code',
      'shared-client',
      'gmail-secret',
      'http://localhost:49117/oauth/google/callback'
    );
  });

  it.each([
    ['app-review@aglit.ai', true],
    ['no-device@aglit.ai', false],
  ])(
    'authenticates fixed review account %s with the intended device inventory',
    async (email, hasDevices) => {
      const states = new Map<string, TeamAccessState>();
      const env = {
        ...createEnv(),
        ENVIRONMENT: 'production',
        TEAM_ACCESS_STATE: {
          idFromName: (name: string) => name,
          get: (name: string) => {
            if (!states.has(name)) {
              const values = new Map<string, unknown>();
              states.set(
                name,
                new TeamAccessState({
                  storage: {
                    transaction: async (callback: (store: unknown) => unknown) =>
                      callback({
                        get: async (key: string) => structuredClone(values.get(key)),
                        put: async (key: string, value: unknown) =>
                          values.set(key, structuredClone(value)),
                      }),
                  },
                } as unknown as DurableObjectState)
              );
            }
            return {
              fetch: (url: string, init: RequestInit) =>
                states.get(name)!.fetch(new Request(url, init)),
            };
          },
        },
      };
      await env.SCOPED_REMOTE_DEVICES.put(
        'workspace-device:index:scope:company:aglit.ai:devices',
        JSON.stringify({
          devices: [
            {
              deviceId: 'shared-company-device',
              deviceName: 'Company shared device',
              enabled: true,
              scopeType: 'company',
              scopeId: 'aglit.ai',
              companyId: 'aglit.ai',
            },
            {
              deviceId: '9ebc83c5d85d7b0e',
              deviceName: 'Restricted managed employee',
              enabled: true,
              scopeType: 'company',
              scopeId: 'aglit.ai',
              companyId: 'aglit.ai',
            },
          ],
        })
      );
      const request = await app.request(
        '/auth/email/request-code',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        },
        env
      );
      expect(request.status).toBe(200);
      expect(((await request.json()) as { delivery?: string }).delivery).toBe(
        'app-review-fixed-code'
      );

      const invalid = await app.request(
        '/auth/email/verify-code',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, code: '000000' }),
        },
        env
      );
      expect(invalid.status).toBe(401);

      const verified = await app.request(
        '/auth/email/verify-code',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, code: '894567' }),
        },
        env
      );
      expect(verified.status).toBe(201);
      const verifiedPayload = (await verified.json()) as { user: { id: string; email: string } };
      expect(verifiedPayload.user.email).toBe(email);

      authState.session = {
        sessionId: 'session-123',
        userId: verifiedPayload.user.id,
        email,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        isValid: true,
        csrfToken: 'csrf-token',
      };
      const listed = await app.request(
        '/me/devices',
        { method: 'GET', headers: { Cookie: sessionCookie } },
        env
      );
      expect(listed.status).toBe(200);
      const inventory = (await listed.json()) as { devices?: Array<{ deviceId: string }> };
      expect(Array.isArray(inventory.devices)).toBe(true);
      expect((inventory.devices?.length ?? 0) > 0).toBe(hasDevices);
      expect(inventory.devices?.some(device => device.deviceId === '9ebc83c5d85d7b0e')).toBe(false);
      if (hasDevices) {
        expect(inventory.devices?.map(device => device.deviceId)).toEqual(
          expect.arrayContaining(['591197d57223499c', '7ff0961a4b103a28', '6ff440cb793a8849'])
        );
      }
    }
  );

  it('does not accept a non-review email with the fixed code', async () => {
    const env = { ...createEnv(), ENVIRONMENT: 'production' };
    const verified = await app.request(
      '/auth/email/verify-code',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'unlisted-review@example.com', code: '894567' }),
      },
      env
    );
    expect(verified.status).toBe(401);
  });

  it('requests an email login code and links verification to an existing user by email', async () => {
    const env = createEnv();
    await putUserRecord(env, {
      id: 'google_existing-1',
      userId: 'public-existing-1',
      email: 'linked@example.com',
      firstName: 'Linked',
      lastName: 'User',
      provider: 'google',
    });

    let sentRawMime = '';
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = resolveFetchUrl(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'gmail-access-token' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
        const payload = JSON.parse(String(init?.body ?? '{}')) as { raw?: string };
        sentRawMime = payload.raw ? decodeBase64UrlUtf8(payload.raw) : '';
        return new Response(JSON.stringify({ id: 'gmail-message-1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      throw new Error(`Unexpected fetch URL in test: ${url}`);
    });

    try {
      const requestCodeResponse = await app.request(
        '/auth/email/request-code',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'Linked@Example.com ' }),
        },
        env
      );

      expect(requestCodeResponse.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(sentRawMime).toContain('From: no-reply@aglit.ai');
      expect(sentRawMime).toContain('To: linked@example.com');
      expect(sentRawMime).toContain('Your Aglit AI sign in code');
      expect(sentRawMime).toContain('Expires in 5 minutes');
      const codeMatch = sentRawMime.match(/Aglit AI sign in code:\s*(\d{6})/);
      expect(codeMatch).toBeTruthy();

      const verifyCodeResponse = await app.request(
        '/auth/email/verify-code',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'linked@example.com',
            code: codeMatch?.[1],
          }),
        },
        env
      );

      expect(verifyCodeResponse.status).toBe(201);
      const payload = (await verifyCodeResponse.json()) as {
        user?: { id?: string; email?: string };
        refreshToken?: string;
      };
      expect(payload.user?.id).toBe('google_existing-1');
      expect(payload.user?.email).toBe('linked@example.com');
      expect(payload.refreshToken).toBe('aglit_email_refresh_test');
      expect(mockAuthService.createSession).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'google_existing-1', email: 'linked@example.com' })
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('returns a sanitized service error and clears the email login challenge when delivery fails', async () => {
    const env = createEnv();
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = resolveFetchUrl(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(
          JSON.stringify({
            error: 'invalid_grant',
            error_description: 'Token has been expired or revoked.',
          }),
          {
            status: 400,
            headers: { 'content-type': 'application/json' },
          }
        );
      }

      throw new Error(`Unexpected fetch URL in test: ${url}`);
    });

    try {
      const requestCodeResponse = await app.request(
        'http://localhost/auth/email/request-code',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'LocalDebug@Example.com ' }),
        },
        env
      );

      expect(requestCodeResponse.status).toBe(503);
      const requestPayload = (await requestCodeResponse.json()) as {
        error?: string;
        message?: string;
        reason?: string;
      };
      expect(requestPayload).toEqual({
        error: 'Service Unavailable',
        message: 'Email verification is temporarily unavailable. Please try again later.',
        reason: 'email_login_delivery_unavailable',
      });
      expect(JSON.stringify(requestPayload)).not.toContain('invalid_grant');

      const verifyCodeResponse = await app.request(
        'http://localhost/auth/email/verify-code',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'localdebug@example.com',
            code: '123456',
          }),
        },
        env
      );

      expect(verifyCodeResponse.status).toBe(401);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('links Google OAuth sign-in to an account first created via email code', async () => {
    const env = createEnv();

    let sentRawMime = '';
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = resolveFetchUrl(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'gmail-access-token' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
        const payload = JSON.parse(String(init?.body ?? '{}')) as { raw?: string };
        sentRawMime = payload.raw ? decodeBase64UrlUtf8(payload.raw) : '';
        return new Response(JSON.stringify({ id: 'gmail-message-linking' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch URL in test: ${url}`);
    });

    try {
      const requestCodeResponse = await app.request(
        '/auth/email/request-code',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'bridge@example.com' }),
        },
        env
      );
      expect(requestCodeResponse.status).toBe(200);
      const codeMatch = sentRawMime.match(/Aglit AI sign in code:\s*(\d{6})/);
      expect(codeMatch).toBeTruthy();

      const verifyCodeResponse = await app.request(
        '/auth/email/verify-code',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'bridge@example.com',
            code: codeMatch?.[1],
          }),
        },
        env
      );
      expect(verifyCodeResponse.status).toBe(201);
      const verifiedPayload = (await verifyCodeResponse.json()) as {
        user?: { id?: string; email?: string };
      };
      const linkedUserId = verifiedPayload.user?.id;
      expect(linkedUserId).toBeTruthy();
      expect(verifiedPayload.user?.email).toBe('bridge@example.com');

      authState.tokenResult = {
        accessToken: 'oauth-access-token',
        refreshToken: 'oauth-refresh-token',
        expiresIn: 3600,
        userInfo: {
          id: 'google-bridge-123',
          email: 'bridge@example.com',
          given_name: 'Bridge',
          family_name: 'User',
        },
      };

      const oauthResponse = await app.request(
        '/create-with-oauth',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: 'google',
            authorizationCode: 'auth-code',
            redirectUri: 'http://localhost:6173/auth/callback',
            oauthClientId: 'client',
          }),
        },
        env
      );
      expect(oauthResponse.status).toBe(201);
      const oauthPayload = (await oauthResponse.json()) as {
        user?: { id?: string; email?: string };
      };
      expect(oauthPayload.user?.id).toBe(linkedUserId);
      expect(oauthPayload.user?.email).toBe('bridge@example.com');

      const persistedUser = linkedUserId
        ? await env.USER_REGISTRY.get(`user:${linkedUserId}`, 'json')
        : null;
      expect(persistedUser?.googleRefreshToken).toBe('oauth-refresh-token');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('enforces verification retry limits for email login codes', async () => {
    const env = createEnv();
    let sentRawMime = '';
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = resolveFetchUrl(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'gmail-access-token' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
        const payload = JSON.parse(String(init?.body ?? '{}')) as { raw?: string };
        sentRawMime = payload.raw ? decodeBase64UrlUtf8(payload.raw) : '';
        return new Response(JSON.stringify({ id: 'gmail-message-2' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      throw new Error(`Unexpected fetch URL in test: ${url}`);
    });

    try {
      const requestCodeResponse = await app.request(
        '/auth/email/request-code',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'retry@example.com' }),
        },
        env
      );
      expect(requestCodeResponse.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      const codeMatch = sentRawMime.match(/Aglit AI sign in code:\s*(\d{6})/);
      expect(codeMatch).toBeTruthy();
      const validCode = codeMatch?.[1] as string;

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const invalidResponse = await app.request(
          '/auth/email/verify-code',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'retry@example.com', code: '000000' }),
          },
          env
        );
        expect(invalidResponse.status).toBe(401);
      }

      const finalAttemptResponse = await app.request(
        '/auth/email/verify-code',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'retry@example.com', code: validCode }),
        },
        env
      );
      expect(finalAttemptResponse.status).toBe(401);
      expect(mockAuthService.createSession).not.toHaveBeenCalledWith(
        expect.objectContaining({ email: 'retry@example.com' })
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('creates a user with facebook oauth code flow', async () => {
    authState.facebookTokenResult = {
      accessToken: 'fb-login-token',
      expiresIn: 3600,
      scopes: ['email', 'public_profile'],
      userInfo: {
        id: 'facebook-111',
        email: 'fb-login@example.com',
        first_name: 'Face',
        last_name: 'Book',
      },
    };
    authState.session = {
      sessionId: 'session-fb-1',
      userId: 'facebook_facebook-111',
      email: 'fb-login@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const env = createEnv();
    const response = await app.request(
      '/create-with-oauth',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'facebook',
          authorizationCode: 'fb-auth-code',
          redirectUri: 'http://localhost:49217/oauth/facebook/callback',
        }),
      },
      env
    );

    expect(response.status).toBe(201);
    const payload = (await response.json()) as {
      user?: { email?: string; provider?: string };
      accessToken?: string;
    };
    expect(payload.user?.email).toBe('fb-login@example.com');
    expect(payload.user?.provider).toBe('facebook');
    expect(payload.accessToken).toBe('fb-login-token');

    const storedUser = await env.USER_REGISTRY.get('user:facebook_facebook-111', 'json');
    expect(storedUser?.facebookAccessToken).toBe('fb-login-token');
  });

  it('creates a user with x oauth code flow', async () => {
    authState.xTokenResult = {
      accessToken: 'x-login-token',
      refreshToken: 'x-refresh-token',
      expiresIn: 7200,
      scopes: ['users.read', 'users.email', 'offline.access'],
      userInfo: {
        id: 'x-111',
        confirmed_email: 'x-login@example.com',
        username: 'xlogin',
        name: 'X Login',
      },
    };
    authState.session = {
      sessionId: 'session-x-1',
      userId: 'x_x-111',
      email: 'x-login@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const env = createEnv();
    const executionCtx: ExecutionContext = {
      waitUntil: async (promise: Promise<unknown>) => promise,
      passThroughOnException: () => {},
      props: {},
    };
    const response = await app.request(
      '/create-with-oauth',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'x',
          authorizationCode: 'x-auth-code',
          redirectUri: 'http://localhost:6173/oauth/callback',
          codeVerifier: 'verifier-123',
        }),
      },
      env,
      executionCtx
    );

    expect(response.status).toBe(201);
    const payload = (await response.json()) as {
      user?: { email?: string; provider?: string };
      accessToken?: string;
      refreshToken?: string;
    };
    expect(payload.user?.email).toBe('x-login@example.com');
    expect(payload.user?.provider).toBe('x');
    expect(payload.accessToken).toBe('x-login-token');
    expect(payload.refreshToken).toBe('x-refresh-token');

    const storedUser = await env.USER_REGISTRY.get('user:x_x-111', 'json');
    expect(storedUser?.xAccessToken).toBe('x-login-token');
    expect(storedUser?.xRefreshToken).toBe('x-refresh-token');
    expect(storedUser?.xUsername).toBe('xlogin');
  });

  it('creates an x request token for allowed callback origins', async () => {
    authState.xRequestTokenResult = {
      oauthToken: 'request-token-1',
      oauthTokenSecret: 'request-secret-1',
      authUrl: 'https://api.x.com/oauth/authenticate?oauth_token=request-token-1',
    };

    const response = await app.request(
      '/oauth/x/request-token?callbackUrl=http%3A%2F%2Flocalhost%3A6173%2Foauth%2Fcallback',
      { method: 'GET' },
      createEnv()
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      oauthToken?: string;
      oauthTokenSecret?: string;
      authUrl?: string;
    };
    expect(payload).toEqual(authState.xRequestTokenResult);
    expect(mockAuthService.createXRequestToken).toHaveBeenCalledWith(
      'http://localhost:6173/oauth/callback',
      'x-consumer-key',
      'x-consumer-secret'
    );
  });

  it('creates a user with x oauth 1.0a request-token flow', async () => {
    authState.xTokenResult = {
      accessToken: 'x-oauth1-token',
      accessTokenSecret: 'x-oauth1-secret',
      userInfo: {
        id: 'x-222',
        username: 'xoauth1',
        name: 'X OAuth One',
      },
    };
    authState.session = {
      sessionId: 'session-x-2',
      userId: 'x_x-222',
      email: 'x_x-222@users.x.aglit.local',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const env = createEnv();
    const executionCtx: ExecutionContext = {
      waitUntil: async (promise: Promise<unknown>) => promise,
      passThroughOnException: () => {},
      props: {},
    };
    const response = await app.request(
      '/create-with-oauth',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'x',
          oauthToken: 'request-token-1',
          oauthVerifier: 'verifier-1',
          oauthTokenSecret: 'request-secret-1',
        }),
      },
      env,
      executionCtx
    );

    expect(response.status).toBe(201);
    const payload = (await response.json()) as {
      user?: { email?: string; provider?: string };
      accessToken?: string;
      refreshToken?: string;
    };
    expect(payload.user?.provider).toBe('x');
    expect(payload.user?.email).toBe('x_x-222@users.x.aglit.local');
    expect(payload.accessToken).toBe('x-oauth1-token');
    expect(payload.refreshToken).toBeUndefined();

    const storedUser = await env.USER_REGISTRY.get('user:x_x-222', 'json');
    expect(storedUser?.xAccessToken).toBe('x-oauth1-token');
    expect(storedUser?.xUsername).toBe('xoauth1');
    expect(mockAuthService.exchangeXOAuth1RequestToken).toHaveBeenCalledWith(
      'request-token-1',
      'verifier-1',
      'request-secret-1',
      'x-consumer-key',
      'x-consumer-secret'
    );
  });

  it('requires refresh tokens for token refresh requests', async () => {
    const response = await app.request(
      '/refresh-token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
      createEnv()
    );

    expect(response.status).toBe(400);
    const payload = (await response.json()) as { message?: string };
    expect(payload.message).toBe('refreshToken is required');
  });

  it('rotates email refresh credentials into a new authenticated session', async () => {
    const env = createEnv();
    const now = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'user:email_email-user-1',
      JSON.stringify({
        id: 'email_email-user-1',
        userId: 'public-email-user-1',
        email: 'email-user@example.com',
        firstName: 'Email',
        lastName: 'User',
        createdAt: now,
        updatedAt: now,
        provider: 'email',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('email-user@example.com', 'email_email-user-1');
    (mockAuthService.rotateEmailSessionRefreshToken as any).mockResolvedValueOnce({
      record: {
        userId: 'email_email-user-1',
        email: 'email-user@example.com',
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      refreshToken: 'aglit_email_refresh_rotated',
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    });

    const response = await app.request(
      '/refresh-token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'email',
          refreshToken: 'aglit_email_refresh_original',
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      success?: boolean;
      sessionId?: string;
      csrfToken?: string;
      refreshToken?: string;
    };
    expect(payload).toMatchObject({
      success: true,
      sessionId: 'session-123',
      csrfToken: 'csrf-token',
      refreshToken: 'aglit_email_refresh_rotated',
    });
    expect(mockAuthService.storeSessionTokens).toHaveBeenCalledWith(
      'session-123',
      expect.objectContaining({ refreshToken: 'aglit_email_refresh_rotated' })
    );
  });

  it('rotates app session refresh credentials independently of the restored provider', async () => {
    const env = createEnv();
    const now = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'user:google_google-user-1',
      JSON.stringify({
        id: 'google_google-user-1',
        userId: 'google-user-1',
        email: 'google-user@example.com',
        firstName: 'Google',
        lastName: 'User',
        createdAt: now,
        updatedAt: now,
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('google-user@example.com', 'google_google-user-1');
    (mockAuthService.rotateEmailSessionRefreshToken as any).mockResolvedValueOnce({
      record: {
        userId: 'google_google-user-1',
        email: 'google-user@example.com',
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      refreshToken: 'aglit_email_refresh_rotated_google',
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    });

    const response = await app.request(
      '/refresh-token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: 'google',
          refreshToken: 'aglit_email_refresh_original_google',
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      refreshToken: 'aglit_email_refresh_rotated_google',
    });
    expect(mockAuthService.refreshAccessToken).not.toHaveBeenCalled();
  });

  it('rejects Apple refresh requests when the private key is missing', async () => {
    const response = await app.request(
      '/refresh-token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: 'apple-refresh', provider: 'apple' }),
      },
      {
        ...createEnv(),
        APPLE_PRIVATE_KEY: '',
      }
    );

    expect(response.status).toBe(503);
    const payload = (await response.json()) as { message?: string };
    expect(payload.message).toBe('Apple Sign In refresh not configured');
  });

  it('rejects refresh requests with invalid refresh tokens', async () => {
    mockAuthService.refreshAccessToken.mockResolvedValueOnce(null);

    const response = await app.request(
      '/refresh-token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: 'stale-token', oauthClientId: 'client' }),
      },
      createEnv()
    );

    expect(response.status).toBe(401);
    const payload = (await response.json()) as { message?: string };
    expect(payload.message).toBe('Invalid or expired refresh token');
  });

  it('uses configured Google credentials for legacy refresh requests without a client ID', async () => {
    mockAuthService.refreshAccessToken.mockResolvedValueOnce(null);

    const response = await app.request(
      '/refresh-token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: 'legacy-refresh-token', provider: 'google' }),
      },
      createEnv()
    );

    expect(response.status).toBe(401);
    expect(mockAuthService.refreshAccessToken).toHaveBeenCalledWith(
      'legacy-refresh-token',
      'client',
      'secret'
    );
    const payload = (await response.json()) as { message?: string };
    expect(payload.message).toBe('Invalid or expired refresh token');
  });

  it('uses configured Google credentials for stale refresh requests with an unknown client ID', async () => {
    mockAuthService.refreshAccessToken.mockResolvedValueOnce(null);

    const response = await app.request(
      '/refresh-token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refreshToken: 'stale-native-client-refresh-token',
          provider: 'google',
          oauthClientId: 'unknown-native-client.apps.googleusercontent.com',
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(401);
    expect(mockAuthService.refreshAccessToken).toHaveBeenCalledWith(
      'stale-native-client-refresh-token',
      'client',
      'secret'
    );
    const payload = (await response.json()) as { message?: string };
    expect(payload.message).toBe('Invalid or expired refresh token');
  });

  it('refreshes Google tokens with the requested configured OAuth client', async () => {
    (mockAuthService.refreshAccessToken as any).mockResolvedValueOnce({
      accessToken: 'new-access-token',
      refreshToken: 'new-refresh-token',
      expiresIn: 3600,
      scopes: ['https://www.googleapis.com/auth/gmail.modify'],
    });

    const env = createEnv();
    (env as any).GOOGLE_LOGIN_CLIENT_ID = 'login-client';
    (env as any).GOOGLE_LOGIN_CLIENT_SECRET = 'login-secret';

    const response = await app.request(
      '/refresh-token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refreshToken: 'refresh-token',
          provider: 'google',
          oauthClientId: 'client',
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(mockAuthService.refreshAccessToken).toHaveBeenCalledWith(
      'refresh-token',
      'client',
      'secret'
    );
  });

  it('accepts push diagnostics without authentication', async () => {
    const response = await app.request(
      '/me/push/diagnostic',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'token-timeout' }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { success?: boolean; received?: boolean };
    expect(payload.success).toBe(true);
    expect(payload.received).toBe(true);
  });

  it('returns 500 for invalid diagnostic payloads', async () => {
    const response = await app.request(
      '/me/push/diagnostic',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{',
      },
      createEnv()
    );

    expect(response.status).toBe(500);
  });

  it('refreshes Apple tokens using stored client IDs', async () => {
    const env = createEnv();
    const now = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'user:apple_123',
      JSON.stringify({
        id: 'apple_123',
        userId: 'public-apple-123',
        email: 'apple@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: now,
        updatedAt: now,
        provider: 'apple',
        appleSignInClientId: 'apple-client-id',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('apple@example.com', 'apple_123');

    mockAuthService.generateAppleClientSecret.mockResolvedValueOnce('client-secret');
    (mockAuthService.refreshAppleToken as any).mockResolvedValueOnce({
      accessToken: 'apple-access',
      expiresIn: 900,
    });

    const response = await app.request(
      '/refresh-token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refreshToken: 'apple-refresh',
          provider: 'apple',
          userEmail: 'apple@example.com',
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { accessToken?: string; success?: boolean };
    expect(payload.accessToken).toBe('apple-access');
    expect(payload.success).toBe(true);
    expect(mockAuthService.generateAppleClientSecret).toHaveBeenCalledWith(
      'apple-team',
      'apple-client-id',
      'apple-key',
      'apple-private'
    );
    expect(mockAuthService.refreshAppleToken).toHaveBeenCalledWith(
      'apple-refresh',
      'apple-client-id',
      'client-secret'
    );
  });

  it('falls back to alternate Apple client IDs and persists the successful match', async () => {
    const env = createEnv();
    const now = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'user:apple_legacy',
      JSON.stringify({
        id: 'apple_legacy',
        userId: 'public-apple-legacy',
        email: 'legacy-apple@example.com',
        firstName: 'Legacy',
        lastName: 'User',
        createdAt: now,
        updatedAt: now,
        provider: 'apple',
        appleRefreshToken: 'apple-refresh',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('legacy-apple@example.com', 'apple_legacy');

    mockAuthService.generateAppleClientSecret
      .mockResolvedValueOnce('client-secret-web')
      .mockResolvedValueOnce('client-secret-mobile');
    (mockAuthService.refreshAppleToken as any).mockResolvedValueOnce(null).mockResolvedValueOnce({
      accessToken: 'apple-access-fallback',
      expiresIn: 900,
    });

    const response = await app.request(
      '/refresh-token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refreshToken: 'apple-refresh',
          provider: 'apple',
          userEmail: 'legacy-apple@example.com',
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { accessToken?: string; success?: boolean };
    expect(payload.accessToken).toBe('apple-access-fallback');
    expect(payload.success).toBe(true);

    expect(mockAuthService.generateAppleClientSecret).toHaveBeenNthCalledWith(
      1,
      'apple-team',
      'apple-client',
      'apple-key',
      'apple-private'
    );
    expect(mockAuthService.generateAppleClientSecret).toHaveBeenNthCalledWith(
      2,
      'apple-team',
      'ai.aglit.mobile',
      'apple-key',
      'apple-private'
    );
    expect(mockAuthService.refreshAppleToken).toHaveBeenNthCalledWith(
      1,
      'apple-refresh',
      'apple-client',
      'client-secret-web'
    );
    expect(mockAuthService.refreshAppleToken).toHaveBeenNthCalledWith(
      2,
      'apple-refresh',
      'ai.aglit.mobile',
      'client-secret-mobile'
    );

    const updatedUser = await env.USER_REGISTRY.get('user:apple_legacy', 'json');
    expect(updatedUser?.appleSignInClientId).toBe('ai.aglit.mobile');
  });

  it('does not persist Apple client ID when refresh token does not match the user record', async () => {
    const env = createEnv();
    const now = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'user:apple_no_bind',
      JSON.stringify({
        id: 'apple_no_bind',
        userId: 'public-apple-no-bind',
        email: 'nobind-apple@example.com',
        firstName: 'No',
        lastName: 'Bind',
        createdAt: now,
        updatedAt: now,
        provider: 'apple',
        appleRefreshToken: 'different-refresh-token',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('nobind-apple@example.com', 'apple_no_bind');

    mockAuthService.generateAppleClientSecret
      .mockResolvedValueOnce('client-secret-web')
      .mockResolvedValueOnce('client-secret-mobile');
    (mockAuthService.refreshAppleToken as any).mockResolvedValueOnce(null).mockResolvedValueOnce({
      accessToken: 'apple-access-fallback',
      expiresIn: 900,
    });

    const response = await app.request(
      '/refresh-token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refreshToken: 'apple-refresh',
          provider: 'apple',
          userEmail: 'nobind-apple@example.com',
        }),
      },
      env
    );

    expect(response.status).toBe(200);

    const updatedUser = await env.USER_REGISTRY.get('user:apple_no_bind', 'json');
    expect(updatedUser?.appleSignInClientId).toBeUndefined();
  });

  it('rejects push sends without authentication', async () => {
    const response = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: { title: 'Hello', body: 'World' } }),
      },
      createEnv()
    );

    expect(response.status).toBe(401);
  });

  it('rejects push sends without CSRF for session auth', async () => {
    authState.session = {
      sessionId: 'session-123',
      userId: 'user-123',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const response = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: {
          Cookie: sessionCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ payload: { title: 'Hello', body: 'World' } }),
      },
      createEnv()
    );

    expect(response.status).toBe(403);
  });

  it('requires payloads for push sends', async () => {
    authState.bearerUser = {
      id: 'google-204',
      email: 'devices5@example.com',
      given_name: 'Send',
      family_name: 'User',
    };

    const response = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      },
      createEnv()
    );

    expect(response.status).toBe(400);
  });

  it('returns empty results when no push devices are registered', async () => {
    authState.bearerUser = {
      id: 'google-205',
      email: 'devices6@example.com',
      given_name: 'Send',
      family_name: 'User',
    };

    const response = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ payload: { title: 'Hello', body: 'World' } }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { sent?: number; results?: unknown[] };
    expect(payload.sent).toBe(0);
    expect(payload.results).toEqual([]);
  });

  it('allows bearer-authenticated push device registration without CSRF', async () => {
    authState.bearerUser = {
      id: 'google-99',
      email: 'push@example.com',
      given_name: 'Push',
      family_name: 'User',
    };

    const env = createEnv();
    const response = await app.request(
      '/me/push/devices',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          pushToken: 'push-token-1',
          deviceLabel: 'iPhone',
          platform: 'ios',
          service: 'apns',
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { deviceId?: string; success?: boolean };
    expect(payload.success).toBe(true);
    expect(payload.deviceId).toBeTruthy();

    const deviceKey = `push-device:google_google-99:${payload.deviceId}`;
    const stored = await env.PUSH_DEVICES.get(deviceKey);
    expect(stored).not.toBeNull();
  });

  it('blocks push device registration without CSRF for session auth', async () => {
    authState.session = {
      sessionId: 'session-123',
      userId: 'user-123',
      email: 'user@example.com',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const response = await app.request(
      '/me/push/devices',
      {
        method: 'POST',
        headers: {
          Cookie: sessionCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          pushToken: 'push-token-2',
          deviceLabel: 'iPhone',
          platform: 'ios',
          service: 'apns',
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(403);
  });

  it('avoids reusing push tokens across users', async () => {
    authState.bearerUser = {
      id: 'google-100',
      email: 'push2@example.com',
      given_name: 'Push',
      family_name: 'User',
    };

    const env = createEnv();
    const tokenHash = await hashPushToken('push-token-3');
    await env.PUSH_DEVICES.put(`push-token:${tokenHash}`, 'other-user:device_existing');

    const cryptoRef = (globalThis as unknown as { crypto?: Crypto }).crypto;
    const randomSpy = cryptoRef
      ? jest.spyOn(cryptoRef, 'getRandomValues').mockImplementation((buffer: any) => {
          const array = buffer as Uint8Array;
          array.fill(1);
          return array;
        })
      : null;

    const response = await app.request(
      '/me/push/devices',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          pushToken: 'push-token-3',
          deviceLabel: 'iPad',
          platform: 'ios',
          service: 'apns',
        }),
      },
      env
    );

    randomSpy?.mockRestore();

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { deviceId?: string };
    expect(payload.deviceId).toBeTruthy();
    expect(payload.deviceId).not.toBe('device_existing');
  });

  it('lists only active push devices for the authenticated user', async () => {
    authState.bearerUser = {
      id: 'google-200',
      email: 'devices@example.com',
      given_name: 'List',
      family_name: 'User',
    };

    const env = createEnv();
    await env.PUSH_DEVICES.put(
      'push-user-devices:google_google-200',
      JSON.stringify(['device-active', 'device-expired'])
    );
    await env.PUSH_DEVICES.put(
      'push-device:google_google-200:device-active',
      JSON.stringify({
        deviceId: 'device-active',
        pushToken: 'token-active',
        platform: 'ios',
        service: 'apns',
        deviceLabel: 'iPhone',
        deviceFingerprint: null,
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
        status: 'active',
      })
    );
    await env.PUSH_DEVICES.put(
      'push-device:google_google-200:device-expired',
      JSON.stringify({
        deviceId: 'device-expired',
        pushToken: 'token-expired',
        platform: 'ios',
        service: 'apns',
        deviceLabel: 'Old iPhone',
        deviceFingerprint: null,
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
        status: 'expired',
      })
    );

    const response = await app.request(
      '/me/push/devices',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { devices?: Array<{ deviceId: string }> };
    expect(payload.devices?.map(device => device.deviceId)).toEqual(['device-active']);
  });

  it('returns 404 when deleting missing push devices', async () => {
    authState.bearerUser = {
      id: 'google-201',
      email: 'devices2@example.com',
      given_name: 'Delete',
      family_name: 'User',
    };

    const response = await app.request(
      '/me/push/devices/device-missing',
      {
        method: 'DELETE',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      createEnv()
    );

    expect(response.status).toBe(404);
  });

  it('deletes push devices and token mappings', async () => {
    authState.bearerUser = {
      id: 'google-202',
      email: 'devices3@example.com',
      given_name: 'Delete',
      family_name: 'User',
    };

    const env = createEnv();
    const tokenHash = await hashPushToken('token-delete');
    await env.PUSH_DEVICES.put(
      'push-device:google_google-202:device-delete',
      JSON.stringify({
        deviceId: 'device-delete',
        pushToken: 'token-delete',
        platform: 'ios',
        service: 'apns',
        deviceLabel: 'iPhone',
        deviceFingerprint: null,
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
        status: 'active',
      })
    );
    await env.PUSH_DEVICES.put(`push-token:${tokenHash}`, 'google_google-202:device-delete');
    await env.PUSH_DEVICES.put(
      'push-user-devices:google_google-202',
      JSON.stringify(['device-delete'])
    );

    const response = await app.request(
      '/me/push/devices/device-delete',
      {
        method: 'DELETE',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    expect(await env.PUSH_DEVICES.get('push-device:google_google-202:device-delete')).toBeNull();
    expect(await env.PUSH_DEVICES.get(`push-token:${tokenHash}`)).toBeNull();
    const list = await env.PUSH_DEVICES.get('push-user-devices:google_google-202');
    expect(list).toBe(JSON.stringify([]));
  });

  it('marks devices as expired when APNs returns 410', async () => {
    authState.bearerUser = {
      id: 'google-203',
      email: 'devices4@example.com',
      given_name: 'Send',
      family_name: 'User',
    };

    const env = createEnv();
    await env.PUSH_DEVICES.put(
      'push-user-devices:google_google-203',
      JSON.stringify(['device-expire'])
    );
    await env.PUSH_DEVICES.put(
      'push-device:google_google-203:device-expire',
      JSON.stringify({
        deviceId: 'device-expire',
        pushToken: 'token-expire',
        platform: 'ios',
        service: 'apns',
        deviceLabel: 'iPhone',
        deviceFingerprint: null,
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
        status: 'active',
      })
    );

    const cryptoRef = (globalThis as unknown as { crypto?: Crypto }).crypto;
    if (!cryptoRef) {
      throw new Error('crypto is not available');
    }
    jest.spyOn(cryptoRef.subtle, 'importKey').mockResolvedValue({} as CryptoKey);
    jest
      .spyOn(cryptoRef.subtle, 'sign')
      .mockResolvedValue(new Uint8Array([1, 2, 3]).buffer as ArrayBuffer);

    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ reason: 'Unregistered' }), {
        status: 410,
        headers: { 'content-type': 'application/json', 'apns-id': 'apns-expired' },
      })
    );

    const response = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          payload: {
            title: 'Hello',
            body: 'World',
          },
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    const updated = await env.PUSH_DEVICES.get(
      'push-device:google_google-203:device-expire',
      'json'
    );
    expect(updated?.status).toBe('expired');
  });

  it('returns refreshed tokens and user info on successful refresh', async () => {
    const env = createEnv();
    const now = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'user:google_123',
      JSON.stringify({
        id: 'google_123',
        userId: 'public-123',
        email: 'user@example.com',
        firstName: 'Test',
        lastName: 'User',
        createdAt: now,
        updatedAt: now,
        provider: 'google',
        plan: 'Free',
        isAutomaticRenewalDisabled: false,
      })
    );
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'google_123');

    (mockAuthService.refreshAccessToken as any).mockResolvedValueOnce({
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      expiresIn: 3600,
    });

    const response = await app.request(
      '/refresh-token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refreshToken: 'refresh-token',
          userEmail: 'user@example.com',
          oauthClientId: 'client',
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      accessToken?: string;
      refreshToken?: string;
      user?: { userId?: string };
    };
    expect(payload.accessToken).toBe('new-access');
    expect(payload.refreshToken).toBe('new-refresh');
    expect(payload.user?.userId).toBe('public-123');
  });

  it('deletes the authenticated user and cleans KV records', async () => {
    const env = createEnv();
    const now = new Date().toISOString();
    const userRecord = {
      id: 'user-123',
      userId: 'public-user-123',
      email: 'user@example.com',
      firstName: 'Test',
      lastName: 'User',
      createdAt: now,
      updatedAt: now,
      provider: 'google',
      plan: 'Free',
      isAutomaticRenewalDisabled: false,
    };

    await env.USER_REGISTRY.put('user:user-123', JSON.stringify(userRecord));
    await env.USER_REGISTRY.put('user_public:public-user-123', 'user-123');
    await env.EMAIL_TO_USER_ID.put('user@example.com', 'user-123');
    await env.USER_TUNNELS.put('user-123', JSON.stringify({ tunnelUrl: 'https://tunnel' }));

    await env.AGENT_STORE.put('agent-archive:user-123:agent-a', 'data-a');
    await env.AGENT_STORE.put('agent-archive:user-123:agent-b', 'data-b');
    await env.AGENT_STORE.put('agent-info:user-123:agent-a', JSON.stringify({}));
    await env.AGENT_STORE.put('agent-index:agent-a', 'user-123');

    authState.session = {
      sessionId: 'session-123',
      userId: 'user-123',
      email: 'user@example.com',
      createdAt: now,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const response = await app.request(
      '/me',
      {
        method: 'DELETE',
        headers: {
          Cookie: sessionCookie,
          'X-AGLIT-CSRF': 'csrf-token',
        },
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      deletedAgentCount?: number;
      remoteAccessRevoked?: boolean;
    };
    expect(payload.deletedAgentCount).toBe(2);
    expect(payload.remoteAccessRevoked).toBe(true);

    expect(await env.USER_REGISTRY.get('user:user-123')).toBeNull();
    expect(await env.USER_REGISTRY.get('user_public:public-user-123')).toBeNull();
    expect(await env.EMAIL_TO_USER_ID.get('user@example.com')).toBeNull();
    expect(await env.USER_TUNNELS.get('user-123')).toBeNull();
    expect(await env.AGENT_STORE.get('agent-archive:user-123:agent-a')).toBeNull();
    expect(await env.AGENT_STORE.get('agent-archive:user-123:agent-b')).toBeNull();
    expect(await env.AGENT_STORE.get('agent-info:user-123:agent-a')).toBeNull();
    expect(await env.AGENT_STORE.get('agent-index:agent-a')).toBeNull();
  });
});
