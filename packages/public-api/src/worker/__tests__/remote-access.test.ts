import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createHash, createPublicKey, verify } from 'crypto';
import { Hono } from 'hono';
import { zipSync } from 'fflate';
import userManagementApp from '../user-management-worker';
import { createInMemoryKV, type InMemoryKV } from './helpers/in-memory-kv';

type CryptoLike = { randomUUID: () => string };
type RemoteWorkerIdentityClaims = {
  email: string;
  userId: string | null;
  authMode: string;
};

function verifyRemoteWorkerEmailIdentityForTest(
  req: {
    headers: Record<string, string | undefined>;
  },
  email: string
): { ok: boolean; message?: string } {
  const signature = req.headers['x-aglit-worker-email-signature']?.trim();
  const timestamp = req.headers['x-aglit-worker-email-timestamp']?.trim();
  const nonce = req.headers['x-aglit-worker-email-nonce']?.trim();
  const algorithm = req.headers['x-aglit-worker-email-algorithm']?.trim();
  const version = req.headers['x-aglit-worker-email-version']?.trim();
  const publicKeyMaterial = process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY?.trim();

  if (!signature || !timestamp || !nonce || !algorithm || !version || !publicKeyMaterial) {
    return { ok: false, message: 'missing worker email identity metadata' };
  }

  const payload = [
    'version=v1',
    `email=${email.trim().toLowerCase()}`,
    `timestamp=${timestamp}`,
    `nonce=${nonce}`,
  ].join('\n');

  const publicKey = createPublicKey({
    key: Buffer.from(publicKeyMaterial, 'base64'),
    format: 'der',
    type: 'spki',
  });
  const ok = verify(
    'sha256',
    Buffer.from(payload, 'utf8'),
    publicKey,
    Buffer.from(signature, 'base64')
  );

  return ok ? { ok: true } : { ok: false, message: 'invalid email signature' };
}

function base64UrlEncode(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function canonicalizeJsonText(value: string): string {
  try {
    return JSON.stringify(JSON.parse(value));
  } catch {
    return value;
  }
}

function serializeRequestBody(body: unknown): string {
  if (body == null) {
    return '';
  }
  if (typeof body === 'string') {
    return canonicalizeJsonText(body);
  }
  if (Buffer.isBuffer(body)) {
    return canonicalizeJsonText(body.toString('utf8'));
  }
  if (body instanceof Uint8Array) {
    return canonicalizeJsonText(Buffer.from(body).toString('utf8'));
  }
  return JSON.stringify(body);
}

function verifyRemoteWorkerIdentityForTest(
  req: {
    method: string;
    originalUrl?: string;
    url?: string;
    path?: string;
    body?: unknown;
    headers: Record<string, string | undefined>;
  },
  claims: RemoteWorkerIdentityClaims
): { ok: boolean; message?: string } {
  const signature = req.headers['x-aglit-worker-identity-signature']?.trim();
  const timestamp = req.headers['x-aglit-worker-identity-timestamp']?.trim();
  const nonce = req.headers['x-aglit-worker-identity-nonce']?.trim();
  const algorithm = req.headers['x-aglit-worker-identity-algorithm']?.trim();
  const version = req.headers['x-aglit-worker-identity-version']?.trim();
  const publicKeyMaterial = process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY?.trim();

  if (!signature || !timestamp || !nonce || !algorithm || !version || !publicKeyMaterial) {
    return { ok: false, message: 'missing worker identity metadata' };
  }

  const bodyHash = base64UrlEncode(
    createHash('sha256').update(serializeRequestBody(req.body), 'utf8').digest()
  );
  const payload = [
    'version=v1',
    `method=${req.method.toUpperCase()}`,
    `path=${req.originalUrl || req.url || req.path || '/'}`,
    `email=${claims.email.trim().toLowerCase()}`,
    `userId=${claims.userId ?? ''}`,
    `authMode=${claims.authMode.trim().toLowerCase()}`,
    `timestamp=${timestamp}`,
    `nonce=${nonce}`,
    `bodyHash=${bodyHash}`,
  ].join('\n');

  const publicKey = createPublicKey({
    key: Buffer.from(publicKeyMaterial, 'base64'),
    format: 'der',
    type: 'spki',
  });
  const ok = verify(
    'sha256',
    Buffer.from(payload, 'utf8'),
    publicKey,
    Buffer.from(signature, 'base64')
  );
  return ok ? { ok: true } : { ok: false, message: 'signature verification failed' };
}

let currentUserId = 'user-123';
let currentUserEmail = 'user@example.com';

const app = new Hono();
app.route('/', userManagementApp);

jest.mock('../../services/authorization-service', () => {
  const service = {
    getSessionCookieName: () => 'aglit_session_id',
    getCsrfCookieName: () => 'aglit_csrf_token',
    getCsrfCookieOptions: () => 'Path=/; HttpOnly',
    getSecureCookieOptions: () => 'Path=/; HttpOnly; Secure',
    extractSessionFromCookie: () => 'session-123',
    extractCsrfFromCookie: () => 'csrf-token',
    toSessionCookieValue: (session: { sessionId: string }) => session.sessionId,
    validateCsrfToken: (expected: string | null | undefined, provided: string | null | undefined) =>
      Boolean(expected) && expected === provided,
    async validateSession() {
      return {
        sessionId: 'session-123',
        userId: currentUserId,
        email: currentUserEmail,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        isValid: true,
        csrfToken: 'csrf-token',
      };
    },
    async invalidateSession() {
      return true;
    },
    async verifyGoogleApiAccessToken() {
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
  };
  return {
    AuthorizationService: jest.fn().mockImplementation(() => service),
    createAuthorizationService: jest.fn(() => service),
  };
});

describe('Remote access tunnel registration', () => {
  let userRegistry: InMemoryKV;
  let tunnelRegistry: InMemoryKV;
  let subscriptionRegistry: InMemoryKV;
  let emailToUserIdRegistry: InMemoryKV;
  let agentStore: InMemoryKV;
  let subdomainRegistry: InMemoryKV;
  let scopedRemoteDevicesRegistry: InMemoryKV;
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
    SUBDOMAIN_REGISTRY: subdomainRegistry,
    SUBSCRIPTION_REGISTRY: subscriptionRegistry,
    EMAIL_TO_USER_ID: emailToUserIdRegistry,
    ENTERPRISE_SEATS: createInMemoryKV(),
    AGENT_STORE: agentStore,
    SCOPED_REMOTE_DEVICES: scopedRemoteDevicesRegistry,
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
    subdomainRegistry = createInMemoryKV();
    scopedRemoteDevicesRegistry = createInMemoryKV();
    currentUserId = 'user-123';
    currentUserEmail = 'user@example.com';
    randomUuidSpy?.mockRestore();
    const cryptoRef = (globalThis as unknown as { crypto: CryptoLike }).crypto;
    randomUuidSpy = jest.spyOn(cryptoRef, 'randomUUID').mockReturnValue('public-uuid-123');
    jest.clearAllMocks();
  });

  it('stores remote access data under the authenticated user id without a tunnelUrl field', async () => {
    const response = await app.request(
      '/me/remote-access',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({ enabled: true }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const stored = await tunnelRegistry.get(currentUserId);
    expect(stored).not.toBeNull();

    const record = JSON.parse((stored as string) ?? '{}');
    expect(record.userId).toBe('user-123');
    expect(record.tunnelUrl).toBeUndefined();
    expect(record.enabled).toBe(true);
  });

  it('does not persist caller-supplied tunnelUrl when registering remote access', async () => {
    const response = await app.request(
      '/me/remote-access',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({ tunnelUrl: 'https://api.trycloudflare.com', enabled: true }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const stored = await tunnelRegistry.get(currentUserId);
    const record = JSON.parse((stored as string) ?? '{}');
    expect(record.tunnelUrl).toBeUndefined();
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

describe('Multi-device remote access', () => {
  let userRegistry: InMemoryKV;
  let tunnelRegistry: InMemoryKV;
  let scopedRemoteDevicesRegistry: InMemoryKV;
  let subscriptionRegistry: InMemoryKV;
  let emailToUserIdRegistry: InMemoryKV;
  let agentStore: InMemoryKV;
  let subdomainRegistry: InMemoryKV;

  const baseHeaders = {
    'Content-Type': 'application/json',
    Cookie: 'aglit_session_id=session-123; aglit_csrf_token=csrf-token',
    'X-AGLIT-CSRF': 'csrf-token',
  };

  const createEnv = () => ({
    USER_REGISTRY: userRegistry,
    USER_TUNNELS: tunnelRegistry,
    SCOPED_REMOTE_DEVICES: scopedRemoteDevicesRegistry,
    USER_SESSIONS: createInMemoryKV(),
    SUBDOMAIN_REGISTRY: subdomainRegistry,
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
    scopedRemoteDevicesRegistry = createInMemoryKV();
    subscriptionRegistry = createInMemoryKV();
    emailToUserIdRegistry = createInMemoryKV();
    agentStore = createInMemoryKV();
    subdomainRegistry = createInMemoryKV();
    currentUserId = 'user-123';
    currentUserEmail = 'user@example.com';
    jest.clearAllMocks();
  });

  it('registers a new device via POST /me/devices', async () => {
    const response = await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-abc123',
          deviceName: 'MacBook-Pro',
          enabled: true,
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      success: boolean;
      deviceId: string;
      totalDevices: number;
    };
    expect(json.success).toBe(true);
    expect(json.deviceId).toBe('device-abc123');
    expect(json.totalDevices).toBe(1);

    // Verify stored data
    const stored = await tunnelRegistry.get(currentUserId);
    expect(stored).not.toBeNull();
    const record = JSON.parse(stored as string);
    expect(record.devices).toHaveLength(1);
    expect(record.devices[0].deviceId).toBe('device-abc123');
    expect(record.devices[0].deviceName).toBe('MacBook-Pro');
    expect(record.devices[0].tunnelUrl).toBeUndefined();
    expect(record.devices[0].enabled).toBe(true);
  });

  it('does not mirror personal device registration into scoped remote device KV', async () => {
    currentUserEmail = 'owner@aglit.ai';
    const env = createEnv();

    const response = await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-aglit',
          deviceName: 'Aglit-Mac',
          tunnelUrl: 'https://aglit.trycloudflare.com',
          enabled: true,
        }),
      },
      env
    );

    expect(response.status).toBe(200);

    const stored = await scopedRemoteDevicesRegistry.get(
      'workspace-device:scope:company:aglit.ai:device:device-aglit'
    );
    expect(stored).toBeNull();
  });

  it('does not mirror legacy remote-access registration into scoped remote device KV', async () => {
    currentUserEmail = 'owner@aglit.ai';
    const env = createEnv();

    const response = await app.request(
      '/me/remote-access',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          tunnelUrl: 'https://legacy.trycloudflare.com',
          enabled: true,
        }),
      },
      env
    );

    expect(response.status).toBe(200);

    const stored = await scopedRemoteDevicesRegistry.get(
      'workspace-device:scope:company:aglit.ai:device:legacy'
    );
    expect(stored).toBeNull();
  });

  it('rejects scoped device registration when hierarchy fields are missing', async () => {
    const response = await app.request(
      '/me/devices/scoped',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-shared',
          deviceName: 'Shared-Mac',
          tunnelUrl: 'https://shared.trycloudflare.com',
          scopeType: 'organization',
          scopeId: 'engineering',
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(400);
    const payload = (await response.json()) as { message?: string };
    expect(payload.message).toContain('organization scopes require companyId');
  });

  it('registers a scoped device for a managed team', async () => {
    const env = createEnv();

    await userRegistry.put(
      'company-membership-user:user-123:organization:engineering:organization_admin',
      JSON.stringify({
        id: 'membership-org-admin',
        userId: 'user-123',
        userEmail: 'user@example.com',
        companyId: 'meridian.ai',
        scopeType: 'organization',
        scopeId: 'engineering',
        organizationId: 'engineering',
        role: 'organization_admin',
        createdAt: '2026-03-24T09:00:00.000Z',
        updatedAt: '2026-03-24T09:00:00.000Z',
        createdByUserId: 'system',
        createdByEmail: 'system@aglit.ai',
      })
    );

    const response = await app.request(
      '/me/devices/scoped',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-shared',
          deviceName: 'Shared-Mac',
          tunnelUrl: 'https://shared.trycloudflare.com',
          scopeType: 'team',
          scopeId: 'platform',
          companyId: 'meridian.ai',
          organizationId: 'engineering',
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    const stored = await scopedRemoteDevicesRegistry.get(
      'workspace-device:scope:team:platform:device:device-shared'
    );
    expect(stored).not.toBeNull();
    expect(JSON.parse(stored as string)).toMatchObject({
      deviceId: 'device-shared',
      deviceName: 'Shared-Mac',
      scopeType: 'team',
      scopeId: 'platform',
      companyId: 'meridian.ai',
      organizationId: 'engineering',
      ownerEmail: 'user@example.com',
    });
  });

  it('rejects scoped device registration for non-admin members', async () => {
    const env = createEnv();

    await userRegistry.put(
      'company-membership-user:user-123:team:platform:member',
      JSON.stringify({
        id: 'membership-team-member',
        userId: 'user-123',
        userEmail: 'user@example.com',
        companyId: 'meridian.ai',
        scopeType: 'team',
        scopeId: 'platform',
        organizationId: 'engineering',
        teamId: 'platform',
        role: 'member',
        createdAt: '2026-03-24T09:00:00.000Z',
        updatedAt: '2026-03-24T09:00:00.000Z',
        createdByUserId: 'system',
        createdByEmail: 'system@aglit.ai',
      })
    );

    const response = await app.request(
      '/me/devices/scoped',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-shared',
          deviceName: 'Shared-Mac',
          tunnelUrl: 'https://shared.trycloudflare.com',
          scopeType: 'team',
          scopeId: 'platform',
          companyId: 'meridian.ai',
          organizationId: 'engineering',
        }),
      },
      env
    );

    expect(response.status).toBe(403);
  });

  it('lists the devices shared into an exact scope for a scope admin', async () => {
    const env = createEnv();

    await userRegistry.put(
      'company-membership-user:user-123:organization:engineering:organization_admin',
      JSON.stringify({
        id: 'membership-org-admin',
        userId: 'user-123',
        userEmail: 'user@example.com',
        companyId: 'meridian.ai',
        scopeType: 'organization',
        scopeId: 'engineering',
        organizationId: 'engineering',
        role: 'organization_admin',
        createdAt: '2026-03-24T09:00:00.000Z',
        updatedAt: '2026-03-24T09:00:00.000Z',
      })
    );

    await scopedRemoteDevicesRegistry.put(
      'workspace-device:scope:team:platform:device:device-shared',
      JSON.stringify({
        deviceId: 'device-shared',
        deviceName: 'Shared-Mac',
        enabled: true,
        registeredAt: '2026-03-24T09:00:00.000Z',
        lastUpdated: '2026-03-24T09:00:00.000Z',
        scopeType: 'team',
        scopeId: 'platform',
        companyId: 'meridian.ai',
        organizationId: 'engineering',
        teamId: 'platform',
        ownerEmail: 'allen@aglit.ai',
        registeredByEmail: 'allen@aglit.ai',
        registeredByRole: 'organization_admin',
      })
    );

    const response = await app.request(
      '/me/devices/scoped/scope?scopeType=team&scopeId=platform&companyId=meridian.ai&organizationId=engineering',
      {
        method: 'GET',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      success?: boolean;
      totalDevices?: number;
      devices?: Array<{
        deviceId: string;
        registeredByEmail?: string;
        registeredByRole?: string;
      }>;
    };
    expect(payload.success).toBe(true);
    expect(payload.totalDevices).toBe(1);
    expect(payload.devices).toEqual([
      expect.objectContaining({
        deviceId: 'device-shared',
        registeredByEmail: 'allen@aglit.ai',
        registeredByRole: 'organization_admin',
      }),
    ]);
  });

  it('rejects exact-scope device listing for non-admin members', async () => {
    const env = createEnv();

    await userRegistry.put(
      'company-membership-user:user-123:team:platform:member',
      JSON.stringify({
        id: 'membership-team-member',
        userId: 'user-123',
        userEmail: 'user@example.com',
        companyId: 'meridian.ai',
        scopeType: 'team',
        scopeId: 'platform',
        organizationId: 'engineering',
        teamId: 'platform',
        role: 'member',
        createdAt: '2026-03-24T09:00:00.000Z',
        updatedAt: '2026-03-24T09:00:00.000Z',
      })
    );

    const response = await app.request(
      '/me/devices/scoped/scope?scopeType=team&scopeId=platform&companyId=meridian.ai&organizationId=engineering',
      {
        method: 'GET',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(403);
  });

  it('lists personal and scoped registrations for an exact company scope to aglit employees', async () => {
    currentUserId = 'employee-1';
    currentUserEmail = 'owner@aglit.ai';
    const env = createEnv();

    await userRegistry.put(
      'company-membership-user:user-123:team:platform:member',
      JSON.stringify({
        id: 'membership-team-member',
        userId: 'user-123',
        userEmail: 'allen@aglit.ai',
        companyId: 'meridian.ai',
        scopeType: 'team',
        scopeId: 'platform',
        organizationId: 'engineering',
        teamId: 'platform',
        role: 'member',
        createdAt: '2026-03-24T09:00:00.000Z',
        updatedAt: '2026-03-24T09:00:00.000Z',
      })
    );
    await tunnelRegistry.put(
      'user-123',
      JSON.stringify({
        userId: 'user-123',
        devices: [
          {
            deviceId: 'device-user',
            deviceName: 'Developer Mac',
            tunnelUrl: 'https://developer.trycloudflare.com',
            enabled: true,
            registeredAt: '2026-03-24T10:00:00.000Z',
            lastUpdated: '2026-03-24T10:00:00.000Z',
            lastSeen: '2026-03-24T10:00:00.000Z',
          },
        ],
      })
    );
    await scopedRemoteDevicesRegistry.put(
      'workspace-device:scope:company:meridian.ai:device:device-shared',
      JSON.stringify({
        deviceId: 'device-shared',
        deviceName: 'Shared Demo Desktop',
        enabled: true,
        registeredAt: '2026-03-24T11:00:00.000Z',
        lastUpdated: '2026-03-24T11:00:00.000Z',
        lastSeen: '2026-03-24T11:00:00.000Z',
        scopeType: 'company',
        scopeId: 'meridian.ai',
        companyId: 'meridian.ai',
        ownerUserId: 'user-999',
        ownerEmail: 'allen@aglit.ai',
        registeredByUserId: 'employee-1',
        registeredByEmail: 'owner@aglit.ai',
        registeredByRole: 'aglit_employee',
      })
    );

    const response = await app.request(
      '/me/devices/scoped/scope/registrations?scopeType=company&scopeId=meridian.ai&companyId=meridian.ai',
      {
        method: 'GET',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      success?: boolean;
      totalRegistrations?: number;
      registrations?: Array<{
        deviceId: string;
        registrationType: 'personal' | 'scoped';
        ownerEmail?: string;
        registeredByEmail?: string;
        registeredByRole?: string;
      }>;
    };
    expect(payload.success).toBe(true);
    expect(payload.totalRegistrations).toBe(2);
    expect(payload.registrations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          deviceId: 'device-user',
          registrationType: 'personal',
          ownerEmail: 'allen@aglit.ai',
        }),
        expect.objectContaining({
          deviceId: 'device-shared',
          registrationType: 'scoped',
          ownerEmail: 'allen@aglit.ai',
          registeredByEmail: 'owner@aglit.ai',
          registeredByRole: 'aglit_employee',
        }),
      ])
    );
  });

  it('rejects exact-scope registration listing for non-admin members', async () => {
    const env = createEnv();

    await userRegistry.put(
      'company-membership-user:user-123:team:platform:member',
      JSON.stringify({
        id: 'membership-team-member',
        userId: 'user-123',
        userEmail: 'user@example.com',
        companyId: 'meridian.ai',
        scopeType: 'team',
        scopeId: 'platform',
        organizationId: 'engineering',
        teamId: 'platform',
        role: 'member',
        createdAt: '2026-03-24T09:00:00.000Z',
        updatedAt: '2026-03-24T09:00:00.000Z',
      })
    );

    const response = await app.request(
      '/me/devices/scoped/scope/registrations?scopeType=team&scopeId=platform&companyId=meridian.ai&organizationId=engineering',
      {
        method: 'GET',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(403);
  });

  it('revokes an exact-scope override device via the scope management endpoint', async () => {
    currentUserEmail = 'owner@aglit.ai';
    const env = createEnv();

    await scopedRemoteDevicesRegistry.put(
      'workspace-device:scope:company:meridian.ai:device:device-demo',
      JSON.stringify({
        deviceId: 'device-demo',
        deviceName: 'Demo-Mac',
        enabled: true,
        scopeType: 'company',
        scopeId: 'meridian.ai',
        companyId: 'meridian.ai',
        ownerEmail: 'allen@aglit.ai',
      })
    );

    const response = await app.request(
      '/me/devices/scoped/scope?deviceId=device-demo&scopeType=company&scopeId=meridian.ai',
      {
        method: 'DELETE',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(200);
    await expect(
      scopedRemoteDevicesRegistry.get(
        'workspace-device:scope:company:meridian.ai:device:device-demo'
      )
    ).resolves.toBeNull();
  });

  it('ignores caller-supplied tunnelUrl when registering a device', async () => {
    const response = await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-abc123',
          deviceName: 'MacBook-Pro',
          tunnelUrl: 'https://api.trycloudflare.com',
          enabled: true,
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const stored = await tunnelRegistry.get(currentUserId);
    const record = JSON.parse((stored as string) ?? '{}');
    expect(record.devices[0].tunnelUrl).toBeUndefined();
  });

  it('rejects registering a device id already owned by another user', async () => {
    await scopedRemoteDevicesRegistry.put(
      'workspace-device:global:device:device-abc123',
      JSON.stringify({
        deviceId: 'device-abc123',
        deviceName: 'Other Device',
        enabled: true,
        ownerUserId: 'other-user',
        ownerEmail: 'other@example.com',
      })
    );

    const response = await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-abc123',
          deviceName: 'MacBook-Pro',
          enabled: true,
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(409);
    const stored = await tunnelRegistry.get(currentUserId);
    expect(stored).toBeNull();
  });

  it('updates an existing device when re-registering with same deviceId', async () => {
    // Register first device
    await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-abc123',
          deviceName: 'MacBook-Pro',
          enabled: true,
        }),
      },
      createEnv()
    );

    // Update the same device; the tunnel URL remains derived from the device ID.
    const response = await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-abc123',
          deviceName: 'MacBook-Pro-Updated',
          enabled: true,
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as { success: boolean; totalDevices: number };
    expect(json.success).toBe(true);
    expect(json.totalDevices).toBe(1); // Still only 1 device

    // Verify updated data
    const stored = await tunnelRegistry.get(currentUserId);
    const record = JSON.parse(stored as string);
    expect(record.devices).toHaveLength(1);
    expect(record.devices[0].deviceName).toBe('MacBook-Pro-Updated');
    expect(record.devices[0].tunnelUrl).toBeUndefined();
  });

  it('registers multiple devices for the same user', async () => {
    // Register first device (MacBook)
    await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-mac',
          deviceName: 'MacBook-Pro',
          tunnelUrl: 'https://mac.trycloudflare.com',
          enabled: true,
        }),
      },
      createEnv()
    );

    // Register second device (Windows)
    const response = await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-win',
          deviceName: 'Windows-Desktop',
          tunnelUrl: 'https://win.trycloudflare.com',
          enabled: true,
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as { totalDevices: number };
    expect(json.totalDevices).toBe(2);

    // Verify both devices are stored
    const stored = await tunnelRegistry.get(currentUserId);
    const record = JSON.parse(stored as string);
    expect(record.devices).toHaveLength(2);
    expect(record.devices.map((d: { deviceId: string }) => d.deviceId)).toContain('device-mac');
    expect(record.devices.map((d: { deviceId: string }) => d.deviceId)).toContain('device-win');
  });

  it('preserves shared=true in /me/devices when personal and scoped registrations overlap', async () => {
    const env = createEnv();

    await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-overlap',
          deviceName: 'Allens-MacBook-Pro-2',
          tunnelUrl: 'https://mac.trycloudflare.com',
          enabled: true,
        }),
      },
      env
    );

    await userRegistry.put(
      `company-membership-user:${currentUserId}:company:aglit.ai:member`,
      JSON.stringify({
        id: 'membership-overlap',
        userId: currentUserId,
        userEmail: currentUserEmail,
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
        role: 'member',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdByUserId: currentUserId,
        createdByEmail: currentUserEmail,
      })
    );

    await scopedRemoteDevicesRegistry.put(
      'workspace-device:scope:company:aglit.ai:device:device-overlap',
      JSON.stringify({
        deviceId: 'device-overlap',
        deviceName: 'Allens-MacBook-Pro-2',
        enabled: true,
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
        ownerUserId: currentUserId,
        ownerEmail: currentUserEmail,
        registeredAt: '2026-03-31T00:00:01.000Z',
        lastUpdated: '2026-03-31T00:00:01.000Z',
      })
    );

    const response = await app.request(
      '/me/devices',
      {
        method: 'GET',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      success: boolean;
      devices: Array<{ deviceId: string; shared: boolean }>;
    };
    expect(json.success).toBe(true);
    expect(json.devices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          deviceId: 'device-overlap',
          shared: true,
        }),
      ])
    );
  });

  it('deletes a specific device via DELETE /me/devices/:deviceId', async () => {
    // Register two devices
    const env = createEnv();
    await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-mac',
          deviceName: 'MacBook-Pro',
          tunnelUrl: 'https://mac.trycloudflare.com',
          enabled: true,
        }),
      },
      env
    );
    await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-win',
          deviceName: 'Windows-Desktop',
          tunnelUrl: 'https://win.trycloudflare.com',
          enabled: true,
        }),
      },
      env
    );

    // Delete the MacBook
    const response = await app.request(
      '/me/devices/device-mac',
      {
        method: 'DELETE',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as { success: boolean; remainingDevices: number };
    expect(json.success).toBe(true);
    expect(json.remainingDevices).toBe(1);

    // Verify only Windows device remains
    const stored = await tunnelRegistry.get(currentUserId);
    const record = JSON.parse(stored as string);
    expect(record.devices).toHaveLength(1);
    expect(record.devices[0].deviceId).toBe('device-win');
  });

  it('removes mirrored scoped company devices when deleting a registered device', async () => {
    currentUserEmail = 'owner@aglit.ai';
    const env = createEnv();

    await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-aglit',
          deviceName: 'Aglit-Mac',
          tunnelUrl: 'https://aglit.trycloudflare.com',
          enabled: true,
        }),
      },
      env
    );

    const response = await app.request(
      '/me/devices/device-aglit',
      {
        method: 'DELETE',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(200);
    await expect(
      scopedRemoteDevicesRegistry.get('workspace-device:scope:company:aglit.ai:device:device-aglit')
    ).resolves.toBeNull();
  });

  it('treats deleting a non-existent personal device as already deleted', async () => {
    // Register a device first
    const env = createEnv();
    await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-mac',
          deviceName: 'MacBook-Pro',
          tunnelUrl: 'https://mac.trycloudflare.com',
          enabled: true,
        }),
      },
      env
    );

    // Try to delete non-existent device
    const response = await app.request(
      '/me/devices/device-nonexistent',
      {
        method: 'DELETE',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      success: boolean;
      alreadyDeleted: boolean;
      remainingDevices: number;
    };
    expect(json.success).toBe(true);
    expect(json.alreadyDeleted).toBe(true);
    expect(json.remainingDevices).toBe(1);
  });

  it('does not allow deleting managed demo devices', async () => {
    const env = createEnv();
    const response = await app.request(
      '/me/devices/6ff440cb793a8849',
      {
        method: 'DELETE',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(403);
    const json = (await response.json()) as { error: string; message: string };
    expect(json.error).toBe('Forbidden');
    expect(json.message).toBe('Managed demo devices cannot be deleted');
  });

  it('lists all registered devices via GET /me/devices', async () => {
    // Register two devices
    const env = createEnv();
    await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-mac',
          deviceName: 'MacBook-Pro',
          tunnelUrl: 'https://mac.trycloudflare.com',
          enabled: true,
        }),
      },
      env
    );
    await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-win',
          deviceName: 'Windows-Desktop',
          tunnelUrl: 'https://win.trycloudflare.com',
          enabled: false, // Disabled device
        }),
      },
      env
    );

    const response = await app.request(
      '/me/devices',
      {
        method: 'GET',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      success: boolean;
      devices: Array<{ deviceId: string; deviceName: string; enabled: boolean; shared: boolean }>;
      registrations?: Array<{
        deviceId: string;
        registrationType: 'personal' | 'scoped';
        shared: boolean;
        scopeType?: 'company' | 'organization' | 'team';
        scopeId?: string;
      }>;
      totalDevices: number;
    };
    expect(json.success).toBe(true);
    expect(json.totalDevices).toBe(2);
    // Note: GET /me/devices returns only enabled devices via getEnabledDevices
    expect(json.devices.length).toBeGreaterThanOrEqual(1);
    // Tunnel URLs should not be exposed in the response
    expect(json.devices.every((d: any) => !d.tunnelUrl)).toBe(true);
  });

  it('stitches shared workspace devices into GET /me/devices without duplicating device ids', async () => {
    const env = createEnv();

    await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-personal',
          deviceName: 'MacBook-Pro',
          tunnelUrl: 'https://mac.trycloudflare.com',
          enabled: true,
        }),
      },
      env
    );

    await userRegistry.put(
      'company-membership-user:user-123:team:team-alpha:member',
      JSON.stringify({
        userId: 'user-123',
        userEmail: 'user@example.com',
        companyId: 'meridian.ai',
        scopeType: 'team',
        scopeId: 'team-alpha',
        teamId: 'team-alpha',
        organizationId: 'engineering',
        role: 'member',
        updatedAt: '2026-03-24T09:00:00.000Z',
      })
    );

    await scopedRemoteDevicesRegistry.put(
      'workspace-device:scope:team:team-alpha:device:device-shared',
      JSON.stringify({
        deviceId: 'device-shared',
        deviceName: 'Shared Demo Desktop',
        enabled: true,
        lastSeen: '2026-03-24T12:00:00.000Z',
        lastUpdated: '2026-03-24T12:00:00.000Z',
      })
    );
    await scopedRemoteDevicesRegistry.put(
      'workspace-device:scope:organization:engineering:device:device-shared',
      JSON.stringify({
        deviceId: 'device-shared',
        deviceName: 'Shared Demo Desktop',
        enabled: true,
        lastSeen: '2026-03-24T11:00:00.000Z',
        lastUpdated: '2026-03-24T11:00:00.000Z',
      })
    );
    await scopedRemoteDevicesRegistry.put(
      'workspace-device:scope:company:meridian.ai:device:device-personal',
      JSON.stringify({
        deviceId: 'device-personal',
        deviceName: 'MacBook-Pro shared duplicate',
        enabled: true,
        lastSeen: '2026-03-24T13:00:00.000Z',
        lastUpdated: '2026-03-24T13:00:00.000Z',
      })
    );

    const response = await app.request(
      '/me/devices',
      {
        method: 'GET',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      success: boolean;
      devices: Array<{ deviceId: string; deviceName: string; enabled: boolean; shared: boolean }>;
      registrations?: Array<{
        deviceId: string;
        registrationType: 'personal' | 'scoped';
        shared: boolean;
        scopeType?: 'company' | 'organization' | 'team';
        scopeId?: string;
      }>;
      totalDevices: number;
    };

    expect(json.success).toBe(true);
    expect(json.devices.map(device => device.deviceId)).toEqual(
      expect.arrayContaining(['device-personal', 'device-shared'])
    );
    expect(json.devices.filter(device => device.deviceId === 'device-shared')).toHaveLength(1);
    expect(json.devices.filter(device => device.deviceId === 'device-personal')).toHaveLength(1);
    expect(json.devices.find(device => device.deviceId === 'device-personal')?.deviceName).toBe(
      'MacBook-Pro'
    );
    expect(json.devices.find(device => device.deviceId === 'device-personal')?.shared).toBe(false);
    expect(json.devices.find(device => device.deviceId === 'device-shared')?.shared).toBe(true);
    expect(json.registrations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          deviceId: 'device-personal',
          registrationType: 'personal',
          shared: false,
        }),
        expect.objectContaining({
          deviceId: 'device-shared',
          registrationType: 'scoped',
          shared: true,
          scopeType: 'team',
          scopeId: 'team-alpha',
        }),
        expect.objectContaining({
          deviceId: 'device-shared',
          registrationType: 'scoped',
          shared: true,
          scopeType: 'organization',
          scopeId: 'engineering',
        }),
      ])
    );
    expect(json.totalDevices).toBe(3);
  });

  it('does not expose another aglit user device through implicit company mirroring on first /me/devices fetch', async () => {
    const env = createEnv();

    currentUserId = 'owner-123';
    currentUserEmail = 'owner@aglit.ai';
    await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-aglit',
          deviceName: 'Aglit-Mac',
          tunnelUrl: 'https://aglit.trycloudflare.com',
          enabled: true,
        }),
      },
      env
    );

    currentUserId = 'legal-123';
    currentUserEmail = 'legal@aglit.ai';

    const response = await app.request(
      '/me/devices',
      {
        method: 'GET',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      success: boolean;
      devices: Array<{ deviceId: string; deviceName: string; enabled: boolean }>;
      totalDevices: number;
    };

    expect(json.success).toBe(true);
    expect(json.devices).toEqual([]);
    expect(json.totalDevices).toBe(0);

    await expect(
      userRegistry.get('company-membership-user:legal-123:organization:Default:member')
    ).resolves.toBeNull();
    await expect(
      userRegistry.get('company-membership-user:legal-123:team:Default:member')
    ).resolves.toBeNull();
  });

  it('includes managed registry devices owned by the authenticated user in GET /me/devices', async () => {
    const env = createEnv();
    const fetchSpy = jest.spyOn(globalThis, 'fetch');

    currentUserId = 'email-user-123';
    currentUserEmail = 'allen@aglit.ai';

    const response = await app.request(
      '/me/devices',
      {
        method: 'GET',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      success: boolean;
      devices: Array<{
        deviceId: string;
        deviceName: string;
        shared: boolean;
        isHealthy?: boolean;
      }>;
      totalDevices: number;
    };

    expect(json.success).toBe(true);
    expect(json.devices.map(device => device.deviceId)).toEqual(
      expect.arrayContaining(['6ff440cb793a8849', '7ff0961a4b103a28'])
    );
    expect(json.devices.find(device => device.deviceId === '6ff440cb793a8849')?.shared).toBe(false);
    expect(json.devices.find(device => device.deviceId === '7ff0961a4b103a28')?.shared).toBe(false);
    expect(
      json.devices.find(device => device.deviceId === '6ff440cb793a8849')?.isHealthy
    ).toBeUndefined();
    expect(
      json.devices.find(device => device.deviceId === '7ff0961a4b103a28')?.isHealthy
    ).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(json.totalDevices).toBeGreaterThanOrEqual(2);
    fetchSpy.mockRestore();
  });

  it('prefers live registered specs over managed registry specs in GET /me/devices', async () => {
    const env = createEnv();

    currentUserId = 'email-user-123';
    currentUserEmail = 'allen@aglit.ai';

    const registerResponse = await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: '6ff440cb793a8849',
          deviceName: 'Live Demo Mac',
          platform: 'mac',
          specs: {
            architecture: 'arm64',
            osVersion: '26.2',
            cpuModel: 'Apple M4',
            cpuCores: 12,
            memoryGb: 24,
            storageGb: 512,
            battery: {
              available: true,
              percentage: 87,
              charging: true,
              powerSource: 'AC Power',
            },
          },
          enabled: true,
        }),
      },
      env
    );
    expect(registerResponse.status).toBe(200);

    const storedRecord = JSON.parse((await tunnelRegistry.get(currentUserId)) ?? '{}') as {
      devices?: Array<{ deviceId?: string; managedWorkspaces?: unknown[] }>;
    };
    expect(
      storedRecord.devices?.find(item => item.deviceId === '6ff440cb793a8849')?.managedWorkspaces
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          workspaceId: expect.any(String),
        }),
      ])
    );

    const response = await app.request(
      '/me/devices',
      {
        method: 'GET',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      success: boolean;
      devices: Array<{
        deviceId: string;
        deviceName: string;
        platform?: string;
        specs?: {
          cpuCores?: number;
          memoryGb?: number;
          storageGb?: number;
          battery?: {
            available?: boolean;
            percentage?: number;
            charging?: boolean;
            powerSource?: string;
          };
        };
      }>;
    };

    const device = json.devices.find(item => item.deviceId === '6ff440cb793a8849');
    expect(device).toBeDefined();
    expect(device?.platform).toBe('mac');
    expect(device?.specs).toMatchObject({
      cpuCores: 12,
      memoryGb: 24,
      storageGb: 512,
      battery: {
        available: true,
        percentage: 87,
        charging: true,
        powerSource: 'AC Power',
      },
    });
  });

  it('includes managed registry devices allowed by email pattern in GET /me/devices', async () => {
    const env = createEnv();
    const fetchSpy = jest.spyOn(globalThis, 'fetch');

    currentUserId = 'email-user-demo-viewer';
    currentUserEmail = 'allen@aglit.ai';

    const response = await app.request(
      '/me/devices',
      {
        method: 'GET',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      success: boolean;
      devices: Array<{
        deviceId: string;
        deviceName: string;
        shared: boolean;
        isHealthy?: boolean;
      }>;
      totalDevices: number;
    };

    expect(json.success).toBe(true);
    expect(json.devices.map(device => device.deviceId)).toEqual(
      expect.arrayContaining(['6ff440cb793a8849', '7ff0961a4b103a28'])
    );
    expect(json.devices.find(device => device.deviceId === '6ff440cb793a8849')?.shared).toBe(true);
    expect(json.devices.find(device => device.deviceId === '7ff0961a4b103a28')?.shared).toBe(true);
    expect(
      json.devices.find(device => device.deviceId === '6ff440cb793a8849')?.isHealthy
    ).toBeUndefined();
    expect(
      json.devices.find(device => device.deviceId === '7ff0961a4b103a28')?.isHealthy
    ).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(json.totalDevices).toBeGreaterThanOrEqual(2);
    fetchSpy.mockRestore();
  });

  it('does not use aglit.ai wildcard patterns to expose managed devices in GET /me/devices', async () => {
    const env = createEnv();

    currentUserId = 'aglit-employee-viewer';
    currentUserEmail = 'employee@aglit.ai';

    const response = await app.request(
      '/me/devices',
      {
        method: 'GET',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      success: boolean;
      devices: Array<{
        deviceId: string;
        deviceName: string;
        shared: boolean;
      }>;
    };

    expect(json.success).toBe(true);
    expect(json.devices.map(device => device.deviceId)).not.toEqual(
      expect.arrayContaining(['6ff440cb793a8849', '7ff0961a4b103a28', '17c125cde5b5f413'])
    );
  });

  it('includes all managed registry devices for allen@aglit.ai in GET /me/devices', async () => {
    const env = createEnv();

    currentUserId = 'google_100000000000000000001';
    currentUserEmail = 'allen@aglit.ai';

    const response = await app.request(
      '/me/devices',
      {
        method: 'GET',
        headers: baseHeaders,
      },
      env
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      success: boolean;
      devices: Array<{
        deviceId: string;
        deviceName: string;
        shared: boolean;
        managedWorkspaces?: unknown[];
      }>;
    };

    expect(json.success).toBe(true);
    expect(json.devices.map(device => device.deviceId)).toEqual(
      expect.arrayContaining([
        '6274c588cc041450',
        'ecc0ab8810cb1ebf',
        '6ff440cb793a8849',
        '7ff0961a4b103a28',
        '17c125cde5b5f413',
      ])
    );
    expect(json.devices.map(device => device.deviceId)).not.toContain('fc9035e43a728bf5');
    const agleDevice = json.devices.find(device => device.deviceId === '6274c588cc041450');
    expect(agleDevice?.managedWorkspaces).toEqual([
      expect.objectContaining({
        slug: 'aglit-workspace',
        workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
        companyId: 'aglit.ai',
      }),
    ]);
    const eglitDevice = json.devices.find(device => device.deviceId === 'ecc0ab8810cb1ebf');
    expect(eglitDevice?.managedWorkspaces).toEqual([
      expect.objectContaining({
        slug: 'aglit-workspace',
        workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
        companyId: 'aglit.ai',
        primaryAssistantName: 'Eglit',
      }),
    ]);
    expect(json.devices.find(device => device.deviceId === '6ff440cb793a8849')?.shared).toBe(false);
    expect(
      Array.isArray(
        json.devices.find(device => device.deviceId === '6ff440cb793a8849')?.managedWorkspaces
      )
    ).toBe(true);
  });

  it('filters a stale personal registration for a registry host transport', async () => {
    currentUserId = 'google_100000000000000000001';
    currentUserEmail = 'allen@aglit.ai';
    await tunnelRegistry.put(
      currentUserId,
      JSON.stringify({
        userId: currentUserId,
        devices: [
          {
            deviceId: 'fc9035e43a728bf5',
            deviceName: 'Lucas',
            enabled: true,
            registeredAt: '2026-06-01T00:00:00.000Z',
            lastUpdated: '2026-06-01T00:00:00.000Z',
          },
        ],
      })
    );

    const response = await app.request(
      '/me/devices',
      { method: 'GET', headers: baseHeaders },
      createEnv()
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as { devices: Array<{ deviceId: string }> };
    expect(json.devices.map(device => device.deviceId)).not.toContain('fc9035e43a728bf5');
  });

  it('returns authorized managed device workspaces when dynamic device KV is unavailable', async () => {
    currentUserId = 'google_100000000000000000001';
    currentUserEmail = 'allen@aglit.ai';
    jest.spyOn(tunnelRegistry, 'get').mockRejectedValue(new Error('user tunnel KV unavailable'));
    jest
      .spyOn(scopedRemoteDevicesRegistry, 'get')
      .mockRejectedValue(new Error('scoped device KV unavailable'));

    const response = await app.request(
      '/me/devices',
      {
        method: 'GET',
        headers: baseHeaders,
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      success: boolean;
      devices: Array<{ deviceId: string; managedWorkspaces?: unknown[] }>;
    };
    expect(json.success).toBe(true);
    expect(json.devices.find(device => device.deviceId === '6274c588cc041450')).toEqual(
      expect.objectContaining({
        managedWorkspaces: expect.arrayContaining([
          expect.objectContaining({ workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d' }),
        ]),
      })
    );
  });

  it('migrates legacy single-device record to multi-device format', async () => {
    // Set up legacy single-device record
    await tunnelRegistry.put(
      currentUserId,
      JSON.stringify({
        userId: currentUserId,
        tunnelUrl: 'https://legacy.trycloudflare.com',
        enabled: true,
        registeredAt: '2024-01-01T00:00:00.000Z',
      })
    );

    // Register a new device - should migrate legacy record
    const response = await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-new',
          deviceName: 'New-MacBook',
          tunnelUrl: 'https://new.trycloudflare.com',
          enabled: true,
        }),
      },
      createEnv()
    );

    expect(response.status).toBe(200);

    // Verify both legacy and new devices exist
    const stored = await tunnelRegistry.get(currentUserId);
    const record = JSON.parse(stored as string);
    expect(record.devices).toHaveLength(2);
    expect(record.devices.map((d: { deviceId: string }) => d.deviceId)).toContain('legacy');
    expect(record.devices.map((d: { deviceId: string }) => d.deviceId)).toContain('device-new');
  });

  it('validates required fields for device registration', async () => {
    // Missing deviceId
    let response = await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceName: 'MacBook-Pro',
          tunnelUrl: 'https://test.trycloudflare.com',
        }),
      },
      createEnv()
    );
    expect(response.status).toBe(400);

    // Missing deviceName
    response = await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-123',
          tunnelUrl: 'https://test.trycloudflare.com',
        }),
      },
      createEnv()
    );
    expect(response.status).toBe(400);

    // Missing tunnelUrl is valid because managed device URLs are derived from deviceId.
    response = await app.request(
      '/me/devices',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          deviceId: 'device-123',
          deviceName: 'MacBook-Pro',
        }),
      },
      createEnv()
    );
    expect(response.status).toBe(200);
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
    currentUserEmail = 'user@example.com';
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

describe('Remote user proxy signing behavior', () => {
  let userRegistry: InMemoryKV;
  let tunnelRegistry: InMemoryKV;
  let scopedRemoteDevicesRegistry: InMemoryKV;
  let subscriptionRegistry: InMemoryKV;
  let emailToUserIdRegistry: InMemoryKV;
  let agentStore: InMemoryKV;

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
    SCOPED_REMOTE_DEVICES: scopedRemoteDevicesRegistry,
    ENVIRONMENT: 'test',
    GOOGLE_CLIENT_ID: 'client',
    GOOGLE_CLIENT_SECRET: 'secret',
    DOMAIN_NAME: 'example.aglit.ai',
    STRIPE_SECRET_KEY: 'sk_test_dummy',
  });

  const sha256Hex = async (value: string): Promise<string> => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest))
      .map(byte => byte.toString(16).padStart(2, '0'))
      .join('');
  };

  beforeEach(() => {
    userRegistry = createInMemoryKV();
    tunnelRegistry = createInMemoryKV();
    scopedRemoteDevicesRegistry = createInMemoryKV();
    subscriptionRegistry = createInMemoryKV();
    emailToUserIdRegistry = createInMemoryKV();
    agentStore = createInMemoryKV();
    currentUserId = 'user-123';
    currentUserEmail = 'user@example.com';
    jest.clearAllMocks();
  });

  it('reproduces signature_required when a stale cross-device session is dropped', async () => {
    const env = createEnv();
    await env.USER_TUNNELS.put(
      'user-123',
      JSON.stringify({
        userId: 'user-123',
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
      `remote-session-device:user-123:${staleMacHash}`,
      JSON.stringify({ deviceId: 'device-mac' })
    );

    let forwardedRemoteSession: string | null = null;
    let forwardedNonce: string | null = null;
    let forwardedSignature: string | null = null;
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = typeof input === 'string' ? null : (input as Request);
      const url = typeof input === 'string' ? input : (request?.url ?? '');

      if (
        url.includes('win-tunnel.example.com') &&
        url.includes('/remote-access/user/api/agents')
      ) {
        forwardedRemoteSession =
          request?.headers.get('x-aglit-remote-session') ??
          request?.headers.get('X-Aglit-Remote-Session') ??
          null;
        forwardedNonce =
          request?.headers.get('x-aglit-request-nonce') ??
          request?.headers.get('X-Aglit-Request-Nonce') ??
          null;
        forwardedSignature =
          request?.headers.get('x-aglit-request-signature') ??
          request?.headers.get('X-Aglit-Request-Signature') ??
          null;

        if (forwardedNonce && forwardedSignature) {
          return new Response(JSON.stringify({ agents: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }

        return new Response(
          JSON.stringify({
            authenticated: false,
            requiresTwoFactor: true,
            reason: 'signature_required',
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

    const response = await app.fetch(
      new Request('https://console.aglit.ai/me/agents?deviceId=device-win', {
        method: 'GET',
        headers: new Headers({
          ...baseHeaders,
          'X-Aglit-Remote-Session': staleMacToken,
        }),
      }),
      env
    );

    const payload = (await response.json()) as {
      authenticated?: boolean;
      requiresTwoFactor?: boolean;
      reason?: string;
    };
    expect(forwardedRemoteSession).toBeNull();
    expect(forwardedNonce).toBeNull();
    expect(forwardedSignature).toBeNull();
    expect(response.status).toBe(401);
    expect(payload.reason).toBe('signature_required');
    expect(payload.requiresTwoFactor).toBe(true);
    fetchSpy.mockRestore();
  });

  it('proxies typed tool execution through /me/agents/:agentId/tools/execute', async () => {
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
    const env = {
      ...createEnv(),
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: Buffer.from(new Uint8Array(pkcs8)).toString(
        'base64'
      ),
    };
    await env.USER_TUNNELS.put(
      'user-123',
      JSON.stringify({
        userId: 'user-123',
        enabled: true,
        devices: [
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

    let forwardedBody: any = null;
    let forwardedContentType: string | null = null;
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request =
        typeof input === 'string'
          ? new Request(input, init as RequestInit | undefined)
          : (input as Request);
      const url = request.url;

      if (
        url.includes('win-tunnel.example.com') &&
        url.includes('/remote-access/user/api/agents/root-agent/tools/execute')
      ) {
        forwardedContentType =
          request.headers.get('content-type') ?? request.headers.get('Content-Type') ?? null;
        const bodyText = await request.clone().text();
        forwardedBody = bodyText ? JSON.parse(bodyText) : null;
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            result: {
              content: [
                { type: 'text', text: '{"runId":"run-123","sessionId":"task-task-123-run-123"}' },
              ],
              isError: false,
              _meta: {
                result: {
                  runId: 'run-123',
                  sessionId: 'task-task-123-run-123',
                },
              },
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

    const response = await app.fetch(
      new Request(
        'https://console.aglit.ai/me/agents/root-agent/tools/execute?remoteDeviceId=device-win',
        {
          method: 'POST',
          headers: new Headers(baseHeaders),
          body: JSON.stringify({
            params: {
              name: 'p1_task',
              arguments: {
                action: 'run',
                taskId: 'task-123',
              },
            },
          }),
        }
      ),
      env
    );

    expect(response.status).toBe(200);
    expect(forwardedContentType).toContain('application/json');
    expect(forwardedBody).toEqual({
      params: {
        name: 'p1_task',
        arguments: {
          action: 'run',
          taskId: 'task-123',
        },
      },
    });
    const payload = (await response.json()) as {
      jsonrpc?: string;
      result?: { _meta?: { result?: { runId?: string; sessionId?: string } } };
    };
    expect(payload.jsonrpc).toBe('2.0');
    expect(payload.result?._meta?.result?.runId).toBe('run-123');
    expect(payload.result?._meta?.result?.sessionId).toBe('task-task-123-run-123');
    fetchSpy.mockRestore();
  });

  it('proxies typed tool execution through the shared device owner tunnel', async () => {
    currentUserId = 'viewer-123';
    currentUserEmail = 'developers@aglit.ai';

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
    const env = {
      ...createEnv(),
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: Buffer.from(new Uint8Array(pkcs8)).toString(
        'base64'
      ),
    };
    const spki = await crypto.subtle.exportKey('spki', keyPair.publicKey);
    process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY = Buffer.from(
      new Uint8Array(spki)
    ).toString('base64');

    await env.USER_TUNNELS.put(
      'owner-456',
      JSON.stringify({
        userId: 'owner-456',
        enabled: true,
        devices: [
          {
            deviceId: 'device-win',
            deviceName: 'Windows',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-01-02T00:00:00.000Z',
          },
        ],
      })
    );

    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:aglit.ai:device:device-win',
      JSON.stringify({
        deviceId: 'device-win',
        deviceName: 'Windows',
        tunnelUrl: 'https://owner-tunnel.example.com',
        enabled: true,
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
        ownerUserId: 'owner-456',
        ownerEmail: 'allen@aglit.ai',
      })
    );

    let forwardedUrl: string | null = null;
    let forwardedBody: any = null;
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request =
        typeof input === 'string'
          ? new Request(input, init as RequestInit | undefined)
          : (input as Request);
      const url = request.url;

      if (
        url.includes('owner-tunnel.example.com') &&
        url.includes('/remote-access/user/api/agents/root-agent/tools/execute')
      ) {
        forwardedUrl = url;
        const bodyText = await request.clone().text();
        forwardedBody = bodyText ? JSON.parse(bodyText) : null;
        const parsedUrl = new URL(url);
        const verification = verifyRemoteWorkerIdentityForTest(
          {
            method: request.method,
            originalUrl: `${parsedUrl.pathname}${parsedUrl.search}`,
            url: `${parsedUrl.pathname}${parsedUrl.search}`,
            path: parsedUrl.pathname,
            body: forwardedBody,
            headers: {
              'x-aglit-worker-identity-version':
                request.headers.get('x-aglit-worker-identity-version') ?? undefined,
              'x-aglit-worker-identity-algorithm':
                request.headers.get('x-aglit-worker-identity-algorithm') ?? undefined,
              'x-aglit-worker-identity-timestamp':
                request.headers.get('x-aglit-worker-identity-timestamp') ?? undefined,
              'x-aglit-worker-identity-nonce':
                request.headers.get('x-aglit-worker-identity-nonce') ?? undefined,
              'x-aglit-worker-identity-signature':
                request.headers.get('x-aglit-worker-identity-signature') ?? undefined,
            },
          } as any,
          {
            email: request.headers.get('x-cloudflare-oauth-email') ?? '',
            userId: request.headers.get('x-aglit-user-id') ?? null,
            authMode: request.headers.get('x-aglit-auth-mode') ?? 'oauth',
          }
        );
        expect(verification).toMatchObject({ ok: true });
        const emailVerification = verifyRemoteWorkerEmailIdentityForTest(
          {
            headers: {
              'x-aglit-worker-email-version':
                request.headers.get('x-aglit-worker-email-version') ?? undefined,
              'x-aglit-worker-email-algorithm':
                request.headers.get('x-aglit-worker-email-algorithm') ?? undefined,
              'x-aglit-worker-email-timestamp':
                request.headers.get('x-aglit-worker-email-timestamp') ?? undefined,
              'x-aglit-worker-email-nonce':
                request.headers.get('x-aglit-worker-email-nonce') ?? undefined,
              'x-aglit-worker-email-signature':
                request.headers.get('x-aglit-worker-email-signature') ?? undefined,
            },
          },
          request.headers.get('x-cloudflare-oauth-email') ?? ''
        );
        expect(emailVerification).toMatchObject({ ok: true });
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            result: {
              content: [
                { type: 'text', text: '{"runId":"run-456","sessionId":"task-task-456-run-456"}' },
              ],
              isError: false,
              _meta: {
                result: {
                  runId: 'run-456',
                  sessionId: 'task-task-456-run-456',
                },
              },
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

    const response = await app.fetch(
      new Request(
        'https://console.aglit.ai/me/agents/root-agent/tools/execute?remoteDeviceId=device-win',
        {
          method: 'POST',
          headers: new Headers(baseHeaders),
          body: JSON.stringify({
            params: {
              name: 'p1_task',
              arguments: {
                action: 'run',
                taskId: 'task-456',
              },
            },
          }),
        }
      ),
      env
    );

    expect(response.status).toBe(200);
    expect(forwardedUrl).toContain('owner-tunnel.example.com');
    expect(forwardedBody).toEqual({
      params: {
        name: 'p1_task',
        arguments: {
          action: 'run',
          taskId: 'task-456',
        },
      },
    });
    fetchSpy.mockRestore();
  });

  it('proxies typed tool execution through the shared device owner tunnel when only the device-id fallback can resolve it', async () => {
    currentUserId = 'email_bc296282-9a07-4019-bfcf-ab2a93829d93';
    currentUserEmail = 'developers@aglit.ai';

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
    const env = {
      ...createEnv(),
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: Buffer.from(new Uint8Array(pkcs8)).toString(
        'base64'
      ),
    };
    const spki = await crypto.subtle.exportKey('spki', keyPair.publicKey);
    process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY = Buffer.from(
      new Uint8Array(spki)
    ).toString('base64');

    await env.USER_TUNNELS.put(
      'google_100000000000000000001',
      JSON.stringify({
        userId: 'google_100000000000000000001',
        enabled: true,
        devices: [
          {
            deviceId: '1941d46707f6af42',
            deviceName: 'Allens-MacBook-Pro-2',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-04-01T00:00:00.000Z',
          },
        ],
      })
    );

    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:anthropic.com:device:1941d46707f6af42',
      JSON.stringify({
        deviceId: '1941d46707f6af42',
        deviceName: 'Allens-MacBook-Pro-2',
        tunnelUrl: 'https://owner-tunnel.example.com',
        enabled: true,
        scopeType: 'company',
        scopeId: 'anthropic.com',
        companyId: 'anthropic.com',
        ownerUserId: 'google_100000000000000000001',
        ownerEmail: 'allen@aglit.ai',
      })
    );

    let forwardedUrl: string | null = null;
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request =
        typeof input === 'string'
          ? new Request(input, init as RequestInit | undefined)
          : (input as Request);
      const url = request.url;

      if (
        url.includes('owner-tunnel.example.com') &&
        url.includes('/remote-access/user/api/agents/root-agent/tools/execute')
      ) {
        forwardedUrl = url;
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            result: {
              content: [
                {
                  type: 'text',
                  text: '{"runId":"run-1941","sessionId":"task-task-1941-run-1941"}',
                },
              ],
              isError: false,
              _meta: {
                result: {
                  runId: 'run-1941',
                  sessionId: 'task-task-1941-run-1941',
                },
              },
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

    const response = await app.fetch(
      new Request(
        'https://console.aglit.ai/me/agents/root-agent/tools/execute?remoteDeviceId=1941d46707f6af42',
        {
          method: 'POST',
          headers: new Headers(baseHeaders),
          body: JSON.stringify({
            params: {
              name: 'p1_task',
              arguments: {
                action: 'run',
                taskId: 'task-1941',
              },
            },
          }),
        }
      ),
      env
    );

    expect(response.status).toBe(200);
    expect(forwardedUrl).toContain('owner-tunnel.example.com');
    fetchSpy.mockRestore();
  });

  it('verifies worker identity for typed tool execution even when the JSON body formatting changes', async () => {
    currentUserId = 'email_shared_viewer';
    currentUserEmail = 'developers@aglit.ai';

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
    const env = {
      ...createEnv(),
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: Buffer.from(new Uint8Array(pkcs8)).toString(
        'base64'
      ),
    };
    const spki = await crypto.subtle.exportKey('spki', keyPair.publicKey);
    process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY = Buffer.from(
      new Uint8Array(spki)
    ).toString('base64');

    await env.USER_TUNNELS.put(
      'owner-456',
      JSON.stringify({
        userId: 'owner-456',
        enabled: true,
        devices: [
          {
            deviceId: 'device-win',
            deviceName: 'Windows',
            tunnelUrl: 'https://owner-tunnel.example.com',
            enabled: true,
            updatedAt: '2026-01-02T00:00:00.000Z',
          },
        ],
      })
    );

    await env.SCOPED_REMOTE_DEVICES.put(
      'workspace-device:scope:company:aglit.ai:device:device-win',
      JSON.stringify({
        deviceId: 'device-win',
        deviceName: 'Windows',
        tunnelUrl: 'https://owner-tunnel.example.com',
        enabled: true,
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
        ownerUserId: 'owner-456',
        ownerEmail: 'allen@aglit.ai',
      })
    );

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request =
        typeof input === 'string'
          ? new Request(input, init as RequestInit | undefined)
          : (input as Request);
      const url = request.url;

      if (
        url.includes('owner-tunnel.example.com') &&
        url.includes('/remote-access/user/api/agents/root-agent/tools/execute')
      ) {
        const bodyText = await request.clone().text();
        const parsedBody = bodyText ? JSON.parse(bodyText) : null;
        const parsedUrl = new URL(url);
        const verification = verifyRemoteWorkerIdentityForTest(
          {
            method: request.method,
            originalUrl: `${parsedUrl.pathname}${parsedUrl.search}`,
            url: `${parsedUrl.pathname}${parsedUrl.search}`,
            path: parsedUrl.pathname,
            body: parsedBody,
            headers: {
              'x-aglit-worker-identity-version':
                request.headers.get('x-aglit-worker-identity-version') ?? undefined,
              'x-aglit-worker-identity-algorithm':
                request.headers.get('x-aglit-worker-identity-algorithm') ?? undefined,
              'x-aglit-worker-identity-timestamp':
                request.headers.get('x-aglit-worker-identity-timestamp') ?? undefined,
              'x-aglit-worker-identity-nonce':
                request.headers.get('x-aglit-worker-identity-nonce') ?? undefined,
              'x-aglit-worker-identity-signature':
                request.headers.get('x-aglit-worker-identity-signature') ?? undefined,
            },
          } as any,
          {
            email: request.headers.get('x-cloudflare-oauth-email') ?? '',
            userId: request.headers.get('x-aglit-user-id') ?? null,
            authMode: request.headers.get('x-aglit-auth-mode') ?? 'oauth',
          }
        );
        expect(verification).toMatchObject({ ok: true });
        const emailVerification = verifyRemoteWorkerEmailIdentityForTest(
          {
            headers: {
              'x-aglit-worker-email-version':
                request.headers.get('x-aglit-worker-email-version') ?? undefined,
              'x-aglit-worker-email-algorithm':
                request.headers.get('x-aglit-worker-email-algorithm') ?? undefined,
              'x-aglit-worker-email-timestamp':
                request.headers.get('x-aglit-worker-email-timestamp') ?? undefined,
              'x-aglit-worker-email-nonce':
                request.headers.get('x-aglit-worker-email-nonce') ?? undefined,
              'x-aglit-worker-email-signature':
                request.headers.get('x-aglit-worker-email-signature') ?? undefined,
            },
          },
          request.headers.get('x-cloudflare-oauth-email') ?? ''
        );
        expect(emailVerification).toMatchObject({ ok: true });
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            result: {
              content: [
                { type: 'text', text: '{"runId":"run-456","sessionId":"task-task-456-run-456"}' },
              ],
              isError: false,
              _meta: {
                result: {
                  runId: 'run-456',
                  sessionId: 'task-task-456-run-456',
                },
              },
            },
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
            },
          }
        );
      }

      return new Response('not found', { status: 404 });
    });

    const response = await app.request(
      '/me/agents/root-agent/tools/execute?remoteDeviceId=device-win',
      {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify(
          {
            toolName: 'p1_task',
            arguments: {
              action: 'run',
              taskId: 'task-123',
            },
          },
          null,
          2
        ),
      },
      env
    );

    expect(response.status).toBe(200);
    fetchSpy.mockRestore();
  });
});
