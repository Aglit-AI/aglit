import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { webcrypto } from 'crypto';
import app from '../user-management-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';
import { createInMemoryR2 } from './helpers/in-memory-r2';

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
  AGLIT_ARTIFACTS: createInMemoryR2(),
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
  GOOGLE_OAUTH_REFRESH_TOKEN: 'gmail-refresh-token',
  GOOGLE_OAUTH_FROM_EMAIL: 'no-reply@aglit.ai',
  DOMAIN_NAME: 'example.aglit.ai',
  STRIPE_SECRET_KEY: 'sk_test_dummy',
  STRIPE_PRO_PRICE_ID: 'stripe-pro',
  STRIPE_BUSINESS_PRICE_ID: 'stripe-business',
  STRIPE_ENTERPRISE_PRICE_ID: 'stripe-enterprise',
  STRIPE_WEBHOOK_SECRET: 'stripe-webhook',
});

const sessionCookie = 'aglit_session_id=session-123; aglit_csrf_token=csrf-token';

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

  it('prefers bearer tokens over session cookies when present', async () => {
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
    expect(mockAuthService.validateSession).not.toHaveBeenCalled();
    const payload = (await response.json()) as { user?: { email?: string; id?: string } };
    expect(payload.user?.email).toBe('bearer@example.com');
    expect(payload.user?.id).toBe('google_google-42');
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
        agentEmailBoxes?: Array<{ agentId?: string; actualEmail?: string; emailAlias?: string }>;
      }>;
      registrations?: Array<{
        agentEmailBoxes?: Array<{ agentId?: string; actualEmail?: string; emailAlias?: string }>;
      }>;
    };
    const listedDevice = listPayload.devices?.find(device =>
      device.agentEmailBoxes?.some(box => box.actualEmail === 'lucas-device@aglit.ai')
    );
    const listedRegistration = listPayload.registrations?.find(registration =>
      registration.agentEmailBoxes?.some(box => box.actualEmail === 'lucas-device@aglit.ai')
    );
    expect(listedDevice?.agentEmailBoxes).toEqual([
      {
        agentId: 'aglit-lucas-agent',
        actualEmail: 'lucas-device@aglit.ai',
        emailAlias: 'lucas@aglit.ai',
      },
    ]);
    expect(listedRegistration?.agentEmailBoxes).toEqual([
      {
        agentId: 'aglit-lucas-agent',
        actualEmail: 'lucas-device@aglit.ai',
        emailAlias: 'lucas@aglit.ai',
      },
    ]);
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

  it('creates a user with the Google OAuth code flow and sets auth cookies', async () => {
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
          redirectUri: 'http://localhost:6173/auth/callback',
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
      };
      expect(payload.user?.id).toBe('google_existing-1');
      expect(payload.user?.email).toBe('linked@example.com');
      expect(mockAuthService.createSession).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'google_existing-1', email: 'linked@example.com' })
      );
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
        body: JSON.stringify({ refreshToken: 'stale-token' }),
      },
      createEnv()
    );

    expect(response.status).toBe(401);
    const payload = (await response.json()) as { message?: string };
    expect(payload.message).toBe('Invalid or expired refresh token');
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
        body: JSON.stringify({ refreshToken: 'refresh-token', userEmail: 'user@example.com' }),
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

  it('rejects aglit reference uploads for non-admin users', async () => {
    authState.bearerUser = {
      id: 'google-300',
      email: 'member@aglit.ai',
      given_name: 'Member',
      family_name: 'User',
    };

    const env = createEnv();
    await putCompanyMembership(env, {
      userId: 'google_google-300',
      userEmail: 'member@aglit.ai',
      scopeType: 'organization',
      scopeId: 'Default',
      companyId: 'aglit.ai',
      organizationId: 'Default',
      role: 'member',
    });

    const response = await app.request(
      '/me/workspaces',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          scopeType: 'company',
          scopeId: 'aglit.ai',
          sourceType: 'package',
          source: 'package:@aglit-ai/aglit-workspace',
          slug: 'aglit-workspace',
          displayName: 'Aglit Aglit',
        }),
      },
      env
    );

    expect(response.status).toBe(403);
    const payload = (await response.json()) as { error?: string; success?: boolean };
    expect(payload.success).toBe(false);
    expect(payload.error).toContain('company_admin');
  });

  it('allows aglit reference uploads for company admins', async () => {
    authState.bearerUser = {
      id: 'google-301',
      email: 'builder@aglit.ai',
      given_name: 'Builder',
      family_name: 'Aglit',
    };

    const env = createEnv();
    await putCompanyMembership(env, {
      userId: 'google_google-301',
      userEmail: 'builder@aglit.ai',
      scopeType: 'company',
      scopeId: 'aglit.ai',
      companyId: 'aglit.ai',
      role: 'company_admin',
    });
    const createResponse = await app.request(
      '/me/workspaces',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          scopeType: 'company',
          scopeId: 'aglit.ai',
          sourceType: 'package',
          source: 'package:@aglit-ai/aglit-workspace',
          slug: 'aglit-workspace',
          displayName: 'Aglit Aglit',
          idPrefix: 'importcf676e1914_',
          version: '1.0.0',
        }),
      },
      env
    );

    expect(createResponse.status).toBe(201);
    const createPayload = (await createResponse.json()) as {
      success?: boolean;
      reference?: {
        id?: string;
        scopeType?: string;
        scopeId?: string;
        source?: string;
        slug?: string;
      };
    };
    expect(createPayload.success).toBe(true);
    expect(createPayload.reference?.scopeType).toBe('company');
    expect(createPayload.reference?.scopeId).toBe('aglit.ai');
    expect(createPayload.reference?.slug).toBe('aglit-workspace');
    expect(createPayload.reference?.source).toBe('package:@aglit-ai/aglit-workspace');
    expect(createPayload.reference?.id).toBeTruthy();

    const listResponse = await app.request(
      '/me/workspaces?scopeType=company&scopeId=aglit.ai',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );

    expect(listResponse.status).toBe(200);
    const listPayload = (await listResponse.json()) as {
      success?: boolean;
      references?: Array<{ id: string; slug?: string; scopeType?: string; scopeId?: string }>;
    };
    expect(listPayload.success).toBe(true);
    expect(listPayload.references?.some(reference => reference.slug === 'aglit-workspace')).toBe(
      true
    );
  });

  it('allows artifact uploads only for admins of the matching scope', async () => {
    const env = createEnv();
    await env.USER_REGISTRY.put(
      'aglit-company:meridian.ai',
      JSON.stringify({
        domain: 'meridian.ai',
        firstSeenAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
      })
    );
    const metadataHeader = Buffer.from(
      JSON.stringify({
        slug: 'meridian-aglit',
        displayName: 'Meridian Aglit',
        version: '1.0.0',
        metadata: {
          companyId: 'meridian.ai',
          organizationId: 'org-meridian',
          teamId: 'team-meridian',
        },
      }),
      'utf8'
    ).toString('base64');

    authState.bearerUser = {
      id: 'google-311',
      email: 'allen@aglit.ai',
      given_name: 'Org',
      family_name: 'Admin',
    };
    await putUserRecord(env, {
      id: 'google_google-311',
      email: 'allen@aglit.ai',
      plan: 'Pro',
      subscriptionID: 'sub_orgadmin',
    });
    await putCompanyMembership(env, {
      userId: 'google_google-311',
      userEmail: 'allen@aglit.ai',
      scopeType: 'organization',
      scopeId: 'org-meridian',
      companyId: 'meridian.ai',
      organizationId: 'org-meridian',
      role: 'organization_admin',
    });

    const orgUpload = await app.request(
      '/me/workspaces/meridian_org/artifact?scopeType=organization&scopeId=org-meridian',
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/zip',
          'X-Aglit-Reference-Metadata': metadataHeader,
        },
        body: Buffer.from('fake-zip-payload'),
      },
      env
    );
    expect(orgUpload.status).toBe(201);
    const orgPayload = (await orgUpload.json()) as {
      success?: boolean;
      reference?: { sourceType?: string; source?: string };
    };
    expect(orgPayload.success).toBe(true);
    expect(orgPayload.reference?.sourceType).toBe('zip_url');
    expect(orgPayload.reference?.source).toContain(
      '/artifact?scopeType=organization&scopeId=org-meridian'
    );

    authState.bearerUser = {
      id: 'google-312',
      email: 'allen@aglit.ai',
      given_name: 'Team',
      family_name: 'Admin',
    };
    await putUserRecord(env, {
      id: 'google_google-312',
      email: 'allen@aglit.ai',
      plan: 'Business',
      subscriptionID: 'sub_teamadmin',
    });
    await putCompanyMembership(env, {
      userId: 'google_google-312',
      userEmail: 'allen@aglit.ai',
      scopeType: 'team',
      scopeId: 'team-meridian',
      companyId: 'meridian.ai',
      organizationId: 'org-meridian',
      teamId: 'team-meridian',
      role: 'team_admin',
    });

    const forbiddenOrgUpload = await app.request(
      '/me/workspaces/meridian_org_denied/artifact?scopeType=organization&scopeId=org-meridian',
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/zip',
          'X-Aglit-Reference-Metadata': metadataHeader,
        },
        body: Buffer.from('fake-zip-payload'),
      },
      env
    );
    expect(forbiddenOrgUpload.status).toBe(403);

    const teamUpload = await app.request(
      '/me/workspaces/meridian_team/artifact?scopeType=team&scopeId=team-meridian',
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/zip',
          'X-Aglit-Reference-Metadata': metadataHeader,
        },
        body: Buffer.from('fake-zip-payload'),
      },
      env
    );
    expect(teamUpload.status).toBe(201);
  });

  it('rejects scoped aglit artifact uploads for free non-employees and allows allen@aglit.ai', async () => {
    const env = createEnv();
    await env.USER_REGISTRY.put(
      'aglit-company:meridian.ai',
      JSON.stringify({
        domain: 'meridian.ai',
        firstSeenAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
      })
    );

    const metadataHeader = Buffer.from(
      JSON.stringify({
        slug: 'meridian-aglit',
        displayName: 'Meridian Aglit',
        version: '1.0.0',
        metadata: {
          companyId: 'meridian.ai',
        },
      }),
      'utf8'
    ).toString('base64');

    authState.bearerUser = {
      id: 'google-313',
      email: 'allen@aglit.ai',
      given_name: 'Free',
      family_name: 'Admin',
    };
    await putUserRecord(env, {
      id: 'google_google-313',
      email: 'allen@aglit.ai',
      plan: 'Free',
    });
    await putCompanyMembership(env, {
      userId: 'google_google-313',
      userEmail: 'allen@aglit.ai',
      scopeType: 'company',
      scopeId: 'meridian.ai',
      companyId: 'meridian.ai',
      role: 'company_admin',
    });

    const freeUpload = await app.request(
      '/me/workspaces/meridian_free/artifact?scopeType=company&scopeId=meridian.ai',
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/zip',
          'X-Aglit-Reference-Metadata': metadataHeader,
        },
        body: Buffer.from('fake-zip-payload'),
      },
      env
    );
    expect(freeUpload.status).toBe(403);
    const freePayload = (await freeUpload.json()) as { success?: boolean; error?: string };
    expect(freePayload.success).toBe(false);
    expect(freePayload.error).toContain('paid subscription');

    authState.bearerUser = {
      id: 'google-314',
      email: 'allen@aglit.ai',
      given_name: 'Employee',
      family_name: 'Aglit',
    };
    await putCompanyMembership(env, {
      userId: 'google_google-314',
      userEmail: 'allen@aglit.ai',
      scopeType: 'company',
      scopeId: 'meridian.ai',
      companyId: 'meridian.ai',
      role: 'company_admin',
    });

    const employeeUpload = await app.request(
      '/me/workspaces/meridian_employee/artifact?scopeType=company&scopeId=meridian.ai',
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/zip',
          'X-Aglit-Reference-Metadata': metadataHeader,
        },
        body: Buffer.from('fake-zip-payload'),
      },
      env
    );
    expect(employeeUpload.status).toBe(201);
  });

  it('enforces exact company, organization, and team read scopes for references and artifacts', async () => {
    const env = createEnv();
    const nowIso = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'aglit-company:meridian.ai',
      JSON.stringify({
        domain: 'meridian.ai',
        firstSeenAt: nowIso,
        lastSeenAt: nowIso,
      })
    );

    await env.USER_REGISTRY.put(
      'aglit-reference:company:meridian.ai:company_meridian',
      JSON.stringify({
        id: 'company_meridian',
        scopeType: 'company',
        scopeId: 'meridian.ai',
        sourceType: 'zip_url',
        source:
          'https://app.aglit.ai/api/users/me/workspaces/company_meridian/artifact?scopeType=company&scopeId=meridian.ai',
        slug: 'meridian-company',
        displayName: 'Meridian Company',
        enabled: true,
        ownerUserId: 'google_owner',
        createdAt: nowIso,
        updatedAt: nowIso,
        artifactKey: 'aglit-artifact/company/meridian.ai/company.zip',
        artifactSha256: 'company-sha',
        artifactSizeBytes: 12,
        metadata: {
          companyId: 'meridian.ai',
        },
      })
    );
    await env.AGLIT_ARTIFACTS?.put(
      'aglit-artifact/company/meridian.ai/company.zip',
      Uint8Array.from(Buffer.from('company-zip')).buffer,
      {
        httpMetadata: {
          contentType: 'application/zip',
        },
      }
    );

    await env.USER_REGISTRY.put(
      'aglit-reference:organization:org-meridian:org_meridian',
      JSON.stringify({
        id: 'org_meridian',
        scopeType: 'organization',
        scopeId: 'org-meridian',
        sourceType: 'zip_url',
        source:
          'https://app.aglit.ai/api/users/me/workspaces/org_meridian/artifact?scopeType=organization&scopeId=org-meridian',
        slug: 'meridian-org',
        displayName: 'Meridian Org',
        enabled: true,
        ownerUserId: 'google_owner',
        createdAt: nowIso,
        updatedAt: nowIso,
        artifactKey: 'aglit-artifact/organization/org-meridian/org.zip',
        artifactSha256: 'org-sha',
        artifactSizeBytes: 8,
        metadata: {
          companyId: 'meridian.ai',
          organizationId: 'org-meridian',
        },
      })
    );
    await env.AGLIT_ARTIFACTS?.put(
      'aglit-artifact/organization/org-meridian/org.zip',
      Uint8Array.from(Buffer.from('org-zip')).buffer,
      {
        httpMetadata: {
          contentType: 'application/zip',
        },
      }
    );

    await env.USER_REGISTRY.put(
      'aglit-reference:team:team-alpha:team_alpha',
      JSON.stringify({
        id: 'team_alpha',
        scopeType: 'team',
        scopeId: 'team-alpha',
        sourceType: 'zip_url',
        source:
          'https://app.aglit.ai/api/users/me/workspaces/team_alpha/artifact?scopeType=team&scopeId=team-alpha',
        slug: 'meridian-team-alpha',
        displayName: 'Meridian Team Alpha',
        enabled: true,
        ownerUserId: 'google_owner',
        createdAt: nowIso,
        updatedAt: nowIso,
        artifactKey: 'aglit-artifact/team/team-alpha/team-alpha.zip',
        artifactSha256: 'team-alpha-sha',
        artifactSizeBytes: 12,
        metadata: {
          companyId: 'meridian.ai',
          organizationId: 'org-meridian',
          teamId: 'team-alpha',
        },
      })
    );
    await env.AGLIT_ARTIFACTS?.put(
      'aglit-artifact/team/team-alpha/team-alpha.zip',
      Uint8Array.from(Buffer.from('team-alpha')).buffer,
      {
        httpMetadata: {
          contentType: 'application/zip',
        },
      }
    );

    await env.USER_REGISTRY.put(
      'aglit-reference:team:team-beta:team_beta',
      JSON.stringify({
        id: 'team_beta',
        scopeType: 'team',
        scopeId: 'team-beta',
        sourceType: 'zip_url',
        source:
          'https://app.aglit.ai/api/users/me/workspaces/team_beta/artifact?scopeType=team&scopeId=team-beta',
        slug: 'meridian-team-beta',
        displayName: 'Meridian Team Beta',
        enabled: true,
        ownerUserId: 'google_owner',
        createdAt: nowIso,
        updatedAt: nowIso,
        artifactKey: 'aglit-artifact/team/team-beta/team-beta.zip',
        artifactSha256: 'team-beta-sha',
        artifactSizeBytes: 11,
        metadata: {
          companyId: 'meridian.ai',
          organizationId: 'org-meridian',
          teamId: 'team-beta',
        },
      })
    );
    await env.AGLIT_ARTIFACTS?.put(
      'aglit-artifact/team/team-beta/team-beta.zip',
      Uint8Array.from(Buffer.from('team-beta')).buffer,
      {
        httpMetadata: {
          contentType: 'application/zip',
        },
      }
    );

    authState.bearerUser = {
      id: 'google-320',
      email: 'allen@aglit.ai',
      given_name: 'Company',
      family_name: 'Admin',
    };
    await putCompanyMembership(env, {
      userId: 'google_google-320',
      userEmail: 'allen@aglit.ai',
      scopeType: 'company',
      scopeId: 'meridian.ai',
      companyId: 'meridian.ai',
      role: 'company_admin',
    });
    const companyRead = await app.request(
      '/me/workspaces?scopeType=company&scopeId=meridian.ai',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(companyRead.status).toBe(200);
    const companyArtifactRead = await app.request(
      '/me/workspaces/company_meridian/artifact?scopeType=company&scopeId=meridian.ai',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(companyArtifactRead.status).toBe(200);
    const companyOrgDenied = await app.request(
      '/me/workspaces?scopeType=organization&scopeId=org-meridian',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(companyOrgDenied.status).toBe(403);
    const companyTeamDenied = await app.request(
      '/me/workspaces?scopeType=team&scopeId=team-alpha',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(companyTeamDenied.status).toBe(403);

    authState.bearerUser = {
      id: 'google-321',
      email: 'allen@aglit.ai',
      given_name: 'Org',
      family_name: 'Member',
    };
    await putCompanyMembership(env, {
      userId: 'google_google-321',
      userEmail: 'allen@aglit.ai',
      scopeType: 'organization',
      scopeId: 'org-meridian',
      companyId: 'meridian.ai',
      organizationId: 'org-meridian',
      role: 'member',
    });
    const orgRead = await app.request(
      '/me/workspaces?scopeType=organization&scopeId=org-meridian',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(orgRead.status).toBe(200);
    const orgArtifactRead = await app.request(
      '/me/workspaces/org_meridian/artifact?scopeType=organization&scopeId=org-meridian',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(orgArtifactRead.status).toBe(200);
    const orgCompanyDenied = await app.request(
      '/me/workspaces?scopeType=company&scopeId=meridian.ai',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(orgCompanyDenied.status).toBe(403);
    const orgTeamDenied = await app.request(
      '/me/workspaces?scopeType=team&scopeId=team-alpha',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(orgTeamDenied.status).toBe(403);
    const siblingOrgDenied = await app.request(
      '/me/workspaces?scopeType=organization&scopeId=org-other',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(siblingOrgDenied.status).toBe(403);

    authState.bearerUser = {
      id: 'google-322',
      email: 'allen@aglit.ai',
      given_name: 'Team',
      family_name: 'Member',
    };
    await putCompanyMembership(env, {
      userId: 'google_google-322',
      userEmail: 'allen@aglit.ai',
      scopeType: 'team',
      scopeId: 'team-alpha',
      companyId: 'meridian.ai',
      organizationId: 'org-meridian',
      teamId: 'team-alpha',
      role: 'member',
    });
    const teamRead = await app.request(
      '/me/workspaces?scopeType=team&scopeId=team-alpha',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(teamRead.status).toBe(200);
    const teamArtifactRead = await app.request(
      '/me/workspaces/team_alpha/artifact?scopeType=team&scopeId=team-alpha',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(teamArtifactRead.status).toBe(200);
    const siblingTeamDenied = await app.request(
      '/me/workspaces?scopeType=team&scopeId=team-beta',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(siblingTeamDenied.status).toBe(403);
    const teamOrgDenied = await app.request(
      '/me/workspaces?scopeType=organization&scopeId=org-meridian',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(teamOrgDenied.status).toBe(403);
    const teamCompanyDenied = await app.request(
      '/me/workspaces?scopeType=company&scopeId=meridian.ai',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(teamCompanyDenied.status).toBe(403);

    authState.bearerUser = {
      id: 'google-323',
      email: 'outsider@example.com',
      given_name: 'Outside',
      family_name: 'User',
    };
    const outsiderCompanyDenied = await app.request(
      '/me/workspaces?scopeType=company&scopeId=meridian.ai',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(outsiderCompanyDenied.status).toBe(403);
    const outsiderArtifactDenied = await app.request(
      '/me/workspaces/team_alpha/artifact?scopeType=team&scopeId=team-alpha',
      {
        method: 'GET',
        headers: { Authorization: 'Bearer bearer-token' },
      },
      env
    );
    expect(outsiderArtifactDenied.status).toBe(403);
  });

  it('guards scoped reference update, refresh, and delete by matching admin role', async () => {
    const env = createEnv();
    const nowIso = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'aglit-company:meridian.ai',
      JSON.stringify({
        domain: 'meridian.ai',
        firstSeenAt: nowIso,
        lastSeenAt: nowIso,
      })
    );
    await env.USER_REGISTRY.put(
      'aglit-reference:organization:org-meridian:mutation_guard',
      JSON.stringify({
        id: 'mutation_guard',
        scopeType: 'organization',
        scopeId: 'org-meridian',
        sourceType: 'package',
        source: 'package:@meridian/agent-pack',
        slug: 'meridian-org-pack',
        displayName: 'Meridian Org Pack',
        enabled: true,
        ownerUserId: 'google_owner',
        createdAt: nowIso,
        updatedAt: nowIso,
        metadata: {
          companyId: 'meridian.ai',
          organizationId: 'org-meridian',
        },
      })
    );

    authState.bearerUser = {
      id: 'google-330',
      email: 'allen@aglit.ai',
      given_name: 'Team',
      family_name: 'Admin',
    };
    await putCompanyMembership(env, {
      userId: 'google_google-330',
      userEmail: 'allen@aglit.ai',
      scopeType: 'team',
      scopeId: 'team-alpha',
      companyId: 'meridian.ai',
      organizationId: 'org-meridian',
      teamId: 'team-alpha',
      role: 'team_admin',
    });

    const deniedUpdate = await app.request(
      '/me/workspaces/mutation_guard',
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          scopeType: 'organization',
          scopeId: 'org-meridian',
          displayName: 'Denied Update',
          metadata: {
            companyId: 'meridian.ai',
            organizationId: 'org-meridian',
          },
        }),
      },
      env
    );
    expect(deniedUpdate.status).toBe(403);

    const deniedRefresh = await app.request(
      '/me/workspaces/mutation_guard/refresh',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          scopeType: 'organization',
          scopeId: 'org-meridian',
          metadata: {
            companyId: 'meridian.ai',
            organizationId: 'org-meridian',
          },
        }),
      },
      env
    );
    expect(deniedRefresh.status).toBe(403);

    const deniedDelete = await app.request(
      '/me/workspaces/mutation_guard?scopeType=organization&scopeId=org-meridian',
      {
        method: 'DELETE',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );
    expect(deniedDelete.status).toBe(403);

    authState.bearerUser = {
      id: 'google-331',
      email: 'allen@aglit.ai',
      given_name: 'Org',
      family_name: 'Admin',
    };
    await putCompanyMembership(env, {
      userId: 'google_google-331',
      userEmail: 'allen@aglit.ai',
      scopeType: 'organization',
      scopeId: 'org-meridian',
      companyId: 'meridian.ai',
      organizationId: 'org-meridian',
      role: 'organization_admin',
    });

    const allowedUpdate = await app.request(
      '/me/workspaces/mutation_guard',
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          scopeType: 'organization',
          scopeId: 'org-meridian',
          displayName: 'Allowed Update',
          metadata: {
            companyId: 'meridian.ai',
            organizationId: 'org-meridian',
          },
        }),
      },
      env
    );
    expect(allowedUpdate.status).toBe(200);

    const allowedRefresh = await app.request(
      '/me/workspaces/mutation_guard/refresh',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          scopeType: 'organization',
          scopeId: 'org-meridian',
          metadata: {
            companyId: 'meridian.ai',
            organizationId: 'org-meridian',
          },
        }),
      },
      env
    );
    expect(allowedRefresh.status).toBe(200);

    const allowedDelete = await app.request(
      '/me/workspaces/mutation_guard?scopeType=organization&scopeId=org-meridian',
      {
        method: 'DELETE',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );
    expect(allowedDelete.status).toBe(200);
  });

  it('rejects company-scoped aglit reads when the email domain does not match', async () => {
    authState.bearerUser = {
      id: 'google-302',
      email: 'outside@example.com',
      given_name: 'Outside',
      family_name: 'User',
    };

    const env = createEnv();
    const nowIso = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'aglit-reference:company:aglit.ai:company_guard',
      JSON.stringify({
        id: 'company_guard',
        scopeType: 'company',
        scopeId: 'aglit.ai',
        sourceType: 'package',
        source: 'package:@aglit-ai/aglit-workspace',
        slug: 'aglit-workspace',
        displayName: 'Aglit Aglit',
        enabled: true,
        ownerUserId: 'google_301',
        createdAt: nowIso,
        updatedAt: nowIso,
      })
    );

    const scopedListResponse = await app.request(
      '/me/workspaces?scopeType=company&scopeId=aglit.ai',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );
    expect(scopedListResponse.status).toBe(403);
    const scopedListPayload = (await scopedListResponse.json()) as {
      success?: boolean;
      error?: string;
    };
    expect(scopedListPayload.success).toBe(false);
    expect(scopedListPayload.error).toContain('not authorized');

    const effectiveResponse = await app.request(
      '/me/workspaces?companyId=aglit.ai',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );
    expect(effectiveResponse.status).toBe(403);
    const effectivePayload = (await effectiveResponse.json()) as {
      success?: boolean;
      error?: string;
    };
    expect(effectivePayload.success).toBe(false);
    expect(effectivePayload.error).toContain('not authorized');
  });

  it('allows company-scoped aglit reads for allen@aglit.ai without scoped membership', async () => {
    authState.bearerUser = {
      id: 'google-302b',
      email: 'allen@aglit.ai',
      given_name: 'Staff',
      family_name: 'Aglit',
    };

    const env = createEnv();
    const nowIso = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'aglit-company:meridian.ai',
      JSON.stringify({
        domain: 'meridian.ai',
        firstSeenAt: nowIso,
        lastSeenAt: nowIso,
      })
    );
    await env.USER_REGISTRY.put(
      'aglit-reference:company:meridian.ai:meridian_support',
      JSON.stringify({
        id: 'meridian_support',
        scopeType: 'company',
        scopeId: 'meridian.ai',
        sourceType: 'package',
        source: 'package:@meridian/agent-pack',
        slug: 'meridian-agent-pack',
        displayName: 'Meridian Agent Pack',
        enabled: true,
        ownerUserId: 'google_301',
        createdAt: nowIso,
        updatedAt: nowIso,
        artifactKey: 'artifacts/company/meridian.ai/meridian_support.zip',
        artifactSha256: 'abc123',
        artifactSizeBytes: 5,
      })
    );
    await env.AGLIT_ARTIFACTS.put(
      'artifacts/company/meridian.ai/meridian_support.zip',
      new Uint8Array([1, 2, 3, 4, 5]).buffer
    );

    const scopedListResponse = await app.request(
      '/me/workspaces?scopeType=company&scopeId=meridian.ai',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );
    expect(scopedListResponse.status).toBe(200);
    const scopedListPayload = (await scopedListResponse.json()) as {
      success?: boolean;
      references?: Array<{ id?: string }>;
    };
    expect(scopedListPayload.success).toBe(true);
    expect(
      scopedListPayload.references?.some(reference => reference.id === 'meridian_support')
    ).toBe(true);

    const artifactResponse = await app.request(
      '/me/workspaces/meridian_support/artifact?scopeType=company&scopeId=meridian.ai',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );
    expect(artifactResponse.status).toBe(200);
  });

  it('allows company-scoped aglit reads for company admins', async () => {
    authState.bearerUser = {
      id: 'google-303',
      email: 'allen@aglit.ai',
      given_name: 'Builder',
      family_name: 'Acme',
    };

    const env = createEnv();
    const nowIso = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'aglit-company:acme.com',
      JSON.stringify({
        domain: 'acme.com',
        firstSeenAt: nowIso,
        lastSeenAt: nowIso,
      })
    );
    await putCompanyMembership(env, {
      userId: 'google_google-303',
      userEmail: 'allen@aglit.ai',
      scopeType: 'company',
      scopeId: 'acme.com',
      companyId: 'acme.com',
      role: 'company_admin',
    });
    await env.USER_REGISTRY.put(
      'aglit-reference:company:acme.com:company_match',
      JSON.stringify({
        id: 'company_match',
        scopeType: 'company',
        scopeId: 'acme.com',
        sourceType: 'package',
        source: 'package:@acme/agent-pack',
        slug: 'acme-agent-pack',
        displayName: 'Acme Agent Pack',
        enabled: true,
        ownerUserId: 'google_303',
        createdAt: nowIso,
        updatedAt: nowIso,
      })
    );

    const scopedListResponse = await app.request(
      '/me/workspaces?scopeType=company&scopeId=acme.com',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );
    expect(scopedListResponse.status).toBe(200);
    const scopedListPayload = (await scopedListResponse.json()) as {
      success?: boolean;
      references?: Array<{ id?: string; scopeId?: string }>;
    };
    expect(scopedListPayload.success).toBe(true);
    expect(
      scopedListPayload.references?.some(
        reference => reference.id === 'company_match' && reference.scopeId === 'acme.com'
      )
    ).toBe(true);

    const effectiveResponse = await app.request(
      '/me/workspaces?companyId=acme.com',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );
    expect(effectiveResponse.status).toBe(200);
    const effectivePayload = (await effectiveResponse.json()) as {
      success?: boolean;
      effectiveReferences?: Array<{ id?: string; scopeId?: string }>;
    };
    expect(effectivePayload.success).toBe(true);
    expect(
      effectivePayload.effectiveReferences?.some(
        reference => reference.id === 'company_match' && reference.scopeId === 'acme.com'
      )
    ).toBe(true);
  });

  it('returns scoped aglit audit history with actor user id/email', async () => {
    authState.bearerUser = {
      id: 'google-304',
      email: 'allen@aglit.ai',
      given_name: 'Builder',
      family_name: 'Aglit',
    };

    const env = createEnv();
    const createResponse = await app.request(
      '/me/workspaces',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          scopeType: 'company',
          scopeId: 'aglit.ai',
          sourceType: 'package',
          source: 'package:@aglit-ai/aglit-workspace',
          slug: 'aglit-audit-pack',
          displayName: 'Aglit Audit Pack',
        }),
      },
      env
    );
    expect(createResponse.status).toBe(201);
    const created = (await createResponse.json()) as {
      reference?: { id?: string };
    };
    const workspaceId = created.reference?.id;
    expect(workspaceId).toBeTruthy();
    if (!workspaceId) {
      return;
    }

    const updateResponse = await app.request(
      `/me/workspaces/${encodeURIComponent(workspaceId)}`,
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          scopeType: 'company',
          scopeId: 'aglit.ai',
          displayName: 'Aglit Audit Pack Updated',
        }),
      },
      env
    );
    expect(updateResponse.status).toBe(200);

    const historyResponse = await app.request(
      `/me/workspaces/${encodeURIComponent(workspaceId)}/history?scopeType=company&scopeId=aglit.ai`,
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );
    expect(historyResponse.status).toBe(200);
    const historyPayload = (await historyResponse.json()) as {
      success?: boolean;
      history?: Array<{
        action?: string;
        actorUserId?: string;
        actorEmail?: string;
      }>;
    };
    expect(historyPayload.success).toBe(true);
    expect(Array.isArray(historyPayload.history)).toBe(true);
    expect(historyPayload.history?.some(entry => entry.action === 'created')).toBe(true);
    expect(historyPayload.history?.some(entry => entry.action === 'updated')).toBe(true);
    expect(
      historyPayload.history?.every(
        entry =>
          typeof entry.actorUserId === 'string' &&
          entry.actorUserId.length > 0 &&
          entry.actorEmail === 'allen@aglit.ai'
      )
    ).toBe(true);
  });

  it('allows allen@aglit.ai to create company-scoped aglit references without scoped admin membership', async () => {
    authState.bearerUser = {
      id: 'google-304b',
      email: 'allen@aglit.ai',
      given_name: 'Support',
      family_name: 'Aglit',
    };

    const env = createEnv();
    const createResponse = await app.request(
      '/me/workspaces',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer bearer-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          scopeType: 'company',
          scopeId: 'aglit.ai',
          sourceType: 'package',
          source: 'package:@aglit-ai/aglit-workspace',
          slug: 'aglit-support-pack',
          displayName: 'Aglit Support Pack',
        }),
      },
      env
    );

    expect(createResponse.status).toBe(201);
    const createPayload = (await createResponse.json()) as {
      success?: boolean;
      reference?: { id?: string; scopeType?: string; scopeId?: string };
    };
    expect(createPayload.success).toBe(true);
    expect(typeof createPayload.reference?.id).toBe('string');
    expect(createPayload.reference?.scopeType).toBe('company');
    expect(createPayload.reference?.scopeId).toBe('aglit.ai');
  });

  it('guards scoped aglit audit history by company domain access', async () => {
    authState.bearerUser = {
      id: 'google-305',
      email: 'outside@example.com',
      given_name: 'Outside',
      family_name: 'User',
    };

    const env = createEnv();
    const nowIso = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'aglit-reference:company:aglit.ai:history_guard',
      JSON.stringify({
        id: 'history_guard',
        scopeType: 'company',
        scopeId: 'aglit.ai',
        sourceType: 'package',
        source: 'package:@aglit-ai/aglit-workspace',
        slug: 'aglit-history-guard',
        displayName: 'Aglit History Guard',
        enabled: true,
        ownerUserId: 'google_301',
        createdAt: nowIso,
        updatedAt: nowIso,
        auditLog: [
          {
            id: 'agraud_seed',
            timestamp: nowIso,
            action: 'created',
            summary: 'Created scoped aglit reference.',
            changedFields: ['created'],
            actorUserId: 'google_301',
            actorEmail: 'builder@aglit.ai',
          },
        ],
      })
    );

    const historyResponse = await app.request(
      '/me/workspaces/history_guard/history?scopeType=company&scopeId=aglit.ai',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer bearer-token',
        },
      },
      env
    );
    expect(historyResponse.status).toBe(403);
    const historyPayload = (await historyResponse.json()) as { success?: boolean; error?: string };
    expect(historyPayload.success).toBe(false);
    expect(historyPayload.error).toContain('not authorized');
  });
});
