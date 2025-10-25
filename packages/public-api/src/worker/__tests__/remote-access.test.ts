import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import app from '../user-management-worker';

type InMemoryKV = ReturnType<typeof createInMemoryKV>;

const createInMemoryKV = () => {
  const store = new Map<string, string>();

  return {
    store,
    async get(key: string): Promise<string | null> {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string): Promise<void> {
      store.set(key, value);
    },
    async delete(key: string): Promise<void> {
      store.delete(key);
    },
    async list(): Promise<{ keys: Array<{ name: string }> }> {
      return { keys: Array.from(store.keys()).map(name => ({ name })) };
    },
  };
};

let currentUserId = 'user-123';

jest.mock('../../services/authorization-service', () => {
  return {
    AuthorizationService: jest.fn().mockImplementation(() => ({
      getSessionCookieName: () => 'aglit_session_id',
      getCsrfCookieName: () => 'aglit_csrf_token',
      getCsrfCookieOptions: () => 'Path=/; HttpOnly',
      getSecureCookieOptions: () => 'Path=/; HttpOnly; Secure',
      extractSessionFromCookie: () => 'session-123',
      extractCsrfFromCookie: () => 'csrf-token',
      validateCsrfToken: (
        expected: string | null | undefined,
        provided: string | null | undefined
      ) => Boolean(expected) && expected === provided,
      async validateSession() {
        return {
          sessionId: 'session-123',
          userId: currentUserId,
          email: 'user@example.com',
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          isValid: true,
          csrfToken: 'csrf-token',
        };
      },
      async invalidateSession() {
        return true;
      },
      async verifyGoogleToken() {
        return null;
      },
      async exchangeCodeForToken() {
        return null;
      },
      async refreshAccessToken() {
        return null;
      },
      async storeSessionTokens() {
        return;
      },
      async getSessionTokens() {
        return null;
      },
    })),
  };
});

describe('Remote access tunnel registration', () => {
  let kv: InMemoryKV;

  const baseHeaders = {
    'Content-Type': 'application/json',
    Cookie: 'aglit_session_id=session-123; aglit_csrf_token=csrf-token',
    'X-AGLIT-CSRF': 'csrf-token',
  };

  const createEnv = () => ({
    USER_REGISTRY: kv,
    ENVIRONMENT: 'test',
    GOOGLE_CLIENT_ID: 'client',
    GOOGLE_CLIENT_SECRET: 'secret',
    DOMAIN_NAME: 'example.aglit.ai',
  });

  beforeEach(() => {
    kv = createInMemoryKV();
    currentUserId = 'user-123';
    jest.clearAllMocks();
  });

  it('rejects tunnel creation when the route userId does not match the authenticated user', async () => {
    const response = await app.request(
      '/default-user/remote-access',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({ tunnelUrl: 'https://example.trycloudflare.com', enabled: true }),
      },
      createEnv()
    );

    expect(response.status).toBe(403);
    const stored = await kv.get('user-tunnel:user-123');
    expect(stored).toBeNull();
    const defaultUserEntry = await kv.get('user-tunnel:default-user');
    expect(defaultUserEntry).toBeNull();
  });

  it('stores tunnel data under the authenticated user id', async () => {
    const response = await app.request(
      '/user-123/remote-access',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({ tunnelUrl: 'https://example.trycloudflare.com', enabled: true }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const stored = await kv.get('user-tunnel:user-123');
    expect(stored).not.toBeNull();

    const record = JSON.parse(stored ?? '{}');
    expect(record.userId).toBe('user-123');
    expect(record.tunnelUrl).toBe('https://example.trycloudflare.com');
    expect(record.enabled).toBe(true);

    const defaultUserEntry = await kv.get('user-tunnel:default-user');
    expect(defaultUserEntry).toBeNull();
  });

  it('allows using the me alias while still storing under the authenticated user id', async () => {
    const response = await app.request(
      '/me/remote-access',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({ tunnelUrl: 'https://example.trycloudflare.com', enabled: true }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const stored = await kv.get('user-tunnel:user-123');
    expect(stored).not.toBeNull();
  });
});
