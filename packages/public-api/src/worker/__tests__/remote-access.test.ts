import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { zipSync } from 'fflate';
import app from '../user-management-worker';

type InMemoryKV = ReturnType<typeof createInMemoryKV>;

type StoredValue = {
  value: string | ArrayBuffer;
  metadata?: Record<string, unknown>;
};

type CryptoLike = { randomUUID: () => string };

const cloneArrayBuffer = (buffer: ArrayBuffer): ArrayBuffer => {
  const clone = buffer.slice(0);
  return clone;
};

const stringFromValue = (value: string | ArrayBuffer): string =>
  typeof value === 'string' ? value : Buffer.from(value).toString('utf-8');

const arrayBufferFromValue = (value: string | ArrayBuffer): ArrayBuffer =>
  typeof value === 'string'
    ? Uint8Array.from(Buffer.from(value, 'utf-8')).buffer
    : cloneArrayBuffer(value);

const createInMemoryKV = () => {
  const store = new Map<string, StoredValue>();

  return {
    store,
    async get(key: string, type?: 'text' | 'json' | 'arrayBuffer'): Promise<any | null> {
      const entry = store.get(key);
      if (!entry) {
        return null;
      }
      if (type === 'arrayBuffer') {
        return arrayBufferFromValue(entry.value);
      }
      if (type === 'json') {
        return JSON.parse(stringFromValue(entry.value));
      }
      return stringFromValue(entry.value);
    },
    async getWithMetadata<T = unknown>(
      key: string,
      type?: 'text' | 'arrayBuffer'
    ): Promise<{ value: any; metadata: T | null } | null> {
      const entry = store.get(key);
      if (!entry) {
        return null;
      }
      const value =
        type === 'arrayBuffer' ? arrayBufferFromValue(entry.value) : stringFromValue(entry.value);
      return {
        value,
        metadata: (entry.metadata as T | undefined) ?? null,
      };
    },
    async put(
      key: string,
      value: string | ArrayBuffer,
      options?: { metadata?: Record<string, unknown> }
    ): Promise<void> {
      store.set(key, {
        value: value instanceof ArrayBuffer ? cloneArrayBuffer(value) : value,
        metadata: options?.metadata,
      });
    },
    async delete(key: string): Promise<void> {
      store.delete(key);
    },
    async list({ prefix }: { prefix?: string } = {}): Promise<{ keys: Array<{ name: string }> }> {
      const keys = Array.from(store.keys()).filter(key =>
        prefix ? key.startsWith(prefix) : true
      );
      return { keys: keys.map(name => ({ name })) };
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
  let userRegistry: InMemoryKV;
  let tunnelRegistry: InMemoryKV;
  let subscriptionRegistry: InMemoryKV;
  let emailToUserIdRegistry: InMemoryKV;
  let agentStore: InMemoryKV;
  let randomUuidSpy: jest.SpiedFunction<CryptoLike['randomUUID']> | undefined;

  const baseHeaders = {
    'Content-Type': 'application/json',
    Cookie: 'aglit_session_id=session-123; aglit_csrf_token=csrf-token',
    'X-AGLIT-CSRF': 'csrf-token',
  };

  const createEnv = () => ({
    USER_REGISTRY: userRegistry,
    USER_TUNNELS: tunnelRegistry,
    USER_SESSIONS: createInMemoryKV(),
    SUBSCRIPTION_REGISTRY: subscriptionRegistry,
    EMAIL_TO_USER_ID: emailToUserIdRegistry,
    ENTERPRISE_SEATS: createInMemoryKV(),
    AGENT_STORE: agentStore,
    ENVIRONMENT: 'test',
    GOOGLE_CLIENT_ID: 'client',
    GOOGLE_CLIENT_SECRET: 'secret',
    DOMAIN_NAME: 'example.aglit.ai',
    STRIPE_SECRET_KEY: 'sk_test_dummy',
  });

  beforeEach(() => {
    userRegistry = createInMemoryKV();
    tunnelRegistry = createInMemoryKV();
    subscriptionRegistry = createInMemoryKV();
    emailToUserIdRegistry = createInMemoryKV();
    agentStore = createInMemoryKV();
    currentUserId = 'user-123';
    randomUuidSpy?.mockRestore();
    const cryptoRef = (globalThis as unknown as { crypto: CryptoLike }).crypto;
    randomUuidSpy = jest.spyOn(cryptoRef, 'randomUUID').mockReturnValue('public-uuid-123');
    jest.clearAllMocks();
  });

  it('stores tunnel data under the authenticated user id when registering remote access', async () => {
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
    const stored = await tunnelRegistry.get(currentUserId);
    expect(stored).not.toBeNull();

    const record = JSON.parse((stored as string) ?? '{}');
    expect(record.userId).toBe('user-123');
    expect(record.tunnelUrl).toBe('https://example.trycloudflare.com');
    expect(record.enabled).toBe(true);
  });

  it('removes tunnel data when remote access is disabled', async () => {
    await tunnelRegistry.put(
      currentUserId,
      JSON.stringify({
        userId: currentUserId,
        tunnelUrl: 'https://example.trycloudflare.com',
        enabled: true,
      })
    );

    const response = await app.request(
      '/me/remote-access',
      {
        method: 'DELETE',
        headers: baseHeaders,
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const stored = await tunnelRegistry.get(currentUserId);
    expect(stored).toBeNull();
  });
});

describe('Agent archive publishing', () => {
  let userRegistry: InMemoryKV;
  let agentStore: InMemoryKV;
  let subscriptionRegistry: InMemoryKV;
  let emailToUserIdRegistry: InMemoryKV;
  let randomUuidSpy: jest.SpiedFunction<CryptoLike['randomUUID']> | undefined;

  const binaryHeaders = {
    'Content-Type': 'application/zip',
    Cookie: 'aglit_session_id=session-123; aglit_csrf_token=csrf-token',
    'X-AGLIT-CSRF': 'csrf-token',
  };

  const createEnv = () => ({
    USER_REGISTRY: userRegistry,
    USER_TUNNELS: createInMemoryKV(),
    USER_SESSIONS: createInMemoryKV(),
    SUBSCRIPTION_REGISTRY: subscriptionRegistry,
    EMAIL_TO_USER_ID: emailToUserIdRegistry,
    ENTERPRISE_SEATS: createInMemoryKV(),
    AGENT_STORE: agentStore,
    ENVIRONMENT: 'test',
    GOOGLE_CLIENT_ID: 'client',
    GOOGLE_CLIENT_SECRET: 'secret',
    DOMAIN_NAME: 'example.aglit.ai',
    STRIPE_SECRET_KEY: 'sk_test_dummy',
  });

  beforeEach(() => {
    userRegistry = createInMemoryKV();
    agentStore = createInMemoryKV();
    subscriptionRegistry = createInMemoryKV();
    emailToUserIdRegistry = createInMemoryKV();
    currentUserId = 'user-123';
    randomUuidSpy?.mockRestore();
    const cryptoRef = (globalThis as unknown as { crypto: CryptoLike }).crypto;
    randomUuidSpy = jest.spyOn(cryptoRef, 'randomUUID').mockReturnValue('public-uuid-123');
    jest.clearAllMocks();
  });

  const sampleArchive = (): ArrayBuffer => {
    const archive = zipSync({
      'README.txt': new TextEncoder().encode('agent archive test'),
    });
    return Uint8Array.from(archive).buffer;
  };

  it('stores uploaded agent archives under the authenticated user', async () => {
    const archive = sampleArchive();
    const response = await app.request(
      '/me/agents/agent-42',
      {
        method: 'PUT',
        headers: { ...binaryHeaders, 'Content-Length': `${archive.byteLength}` },
        body: archive,
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { publicAgentId?: string };
    expect(payload.publicAgentId).toBe('public-uuid-123');
    const stored = await agentStore.getWithMetadata(
      'agent-archive:user-123:public-uuid-123',
      'arrayBuffer'
    );
    expect(stored).not.toBeNull();
    expect(new Uint8Array((stored?.value as ArrayBuffer) ?? new ArrayBuffer(0))).toEqual(
      new Uint8Array(archive)
    );
    const metadata = (stored?.metadata ?? {}) as Record<string, unknown>;
    expect(metadata.filename).toBe('agent-42.zip');
  });

  it('rejects publishing archives for different users', async () => {
    const archive = sampleArchive();
    const response = await app.request(
      '/someone-else/agents/agent-42',
      {
        method: 'PUT',
        headers: binaryHeaders,
        body: archive,
      },
      createEnv()
    );

    expect(response.status).toBe(403);
    const stored = await agentStore.getWithMetadata(
      'agent-archive:user-123:public-uuid-123',
      'arrayBuffer'
    );
    expect(stored).toBeNull();
  });

  it('downloads previously published agent archives', async () => {
    const archive = sampleArchive();
    const publishResponse = await app.request(
      '/me/agents/download-agent',
      {
        method: 'PUT',
        headers: binaryHeaders,
        body: archive,
      },
      createEnv()
    );
    const publishPayload = (await publishResponse.json()) as { publicAgentId?: string };
    expect(publishPayload.publicAgentId).toBe('public-uuid-123');

    const response = await app.request(
      `/me/agents/${publishPayload.publicAgentId}`,
      {
        method: 'GET',
        headers: {
          Cookie: binaryHeaders.Cookie,
        },
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    const payload = new Uint8Array(await response.arrayBuffer());
    expect(payload).toEqual(new Uint8Array(archive));
  });

  it('deletes agent archives for the authenticated user', async () => {
    const archive = sampleArchive();
    const publishResponse = await app.request(
      '/me/agents/delete-agent',
      {
        method: 'PUT',
        headers: binaryHeaders,
        body: archive,
      },
      createEnv()
    );
    const publishPayload = (await publishResponse.json()) as { publicAgentId?: string };
    expect(publishPayload.publicAgentId).toBe('public-uuid-123');

    const response = await app.request(
      `/me/agents/${publishPayload.publicAgentId}`,
      {
        method: 'DELETE',
        headers: binaryHeaders,
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const stored = await agentStore.getWithMetadata(
      'agent-archive:user-123:public-uuid-123',
      'arrayBuffer'
    );
    expect(stored).toBeNull();
  });
});
