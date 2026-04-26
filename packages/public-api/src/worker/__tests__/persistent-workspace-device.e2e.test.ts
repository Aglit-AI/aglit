import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Hono } from 'hono';
import { UserInformationService } from '../../core/services/user-information-service';
import { AuthorizationService } from '../../services/authorization-service';
import { createWorkspaceManagementWorkerDependencies } from '../user-management-worker';
import { createWorkspaceManagementWorker } from '../workspace-management-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';
import { createInMemoryR2 } from './helpers/in-memory-r2';

type MockGoogleUser = {
  id: string;
  email: string;
  given_name?: string;
  family_name?: string;
};

const authState: {
  bearerUser: MockGoogleUser | null;
} = {
  bearerUser: null,
};

const mockAuthService = {
  getSessionCookieName: jest.fn(() => 'aglit_session_id'),
  getCsrfCookieName: jest.fn(() => 'aglit_csrf_token'),
  getCsrfCookieOptions: jest.fn(() => 'Path=/; HttpOnly'),
  getSecureCookieOptions: jest.fn(() => 'Path=/; HttpOnly'),
  extractSessionFromCookie: jest.fn(() => null),
  validateSession: jest.fn(async () => null),
  validateCsrfToken: jest.fn(() => true),
  verifyGoogleToken: jest.fn(async () => authState.bearerUser),
  invalidateSession: jest.fn(async () => true),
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
  AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_HOST_URL: 'https://host-agent.test',
  AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_HOST_ID: 'host-agent-test',
  AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_COMPANIES: '',
  AGLIT_EXPERIMENTAL_PERSISTENT_WORKSPACE_TUNNEL_URL: 'https://remote.example.test',
});

const putCompanyDynamicWorkspaceConfig = async (
  env: ReturnType<typeof createEnv>,
  companyId: string
): Promise<void> => {
  await env.SCOPED_REMOTE_DEVICES.put(
    `workspace-device-config:company:${encodeURIComponent(companyId)}`,
    JSON.stringify({
      companyId,
      enabled: true,
      deviceMode: 'dynamic_vm',
      guestImage: 'ubuntu-desktop-stable',
      autoCreateOnFirstAccess: true,
      tunnelBaseUrl: 'https://remote.example.test',
      createdAt: '2026-04-24T21:00:00.000Z',
      updatedAt: '2026-04-24T21:00:00.000Z',
    })
  );
};

const putWorkspaceDynamicWorkspaceConfig = async (
  env: ReturnType<typeof createEnv>,
  workspaceId: string,
  companyId: string
): Promise<void> => {
  await env.SCOPED_REMOTE_DEVICES.put(
    `device-allocation-config:workspace:${encodeURIComponent(workspaceId)}`,
    JSON.stringify({
      workspaceId,
      companyId,
      enabled: true,
      deviceMode: 'dynamic_vm',
      guestImage: 'ubuntu-desktop-stable',
      autoCreateOnFirstAccess: true,
      tunnelBaseUrl: 'https://remote.example.test',
      createdAt: '2026-04-24T21:00:00.000Z',
      updatedAt: '2026-04-24T21:00:00.000Z',
    })
  );
};

const putCompanyMembership = async (
  env: ReturnType<typeof createEnv>,
  membership: {
    userId: string;
    userEmail: string;
    scopeType: 'company' | 'organization' | 'team';
    scopeId: string;
    companyId: string;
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
  }
): Promise<void> => {
  const nowIso = new Date().toISOString();
  const record = {
    id: user.id,
    userId: user.userId ?? `${user.id}-public`,
    email: user.email,
    firstName: 'Test',
    lastName: 'User',
    createdAt: nowIso,
    updatedAt: nowIso,
    provider: 'google',
    plan: 'Free',
    planExpirationDate: new Date('2099-01-01T00:00:00.000Z').getTime(),
  };

  await Promise.all([
    env.USER_REGISTRY.put(`user:${user.id}`, JSON.stringify(record)),
    env.USER_REGISTRY.put(`user_public:${record.userId}`, user.id),
    env.EMAIL_TO_USER_ID.put(user.email, user.id),
  ]);
};

describe('persistent workspace device flow', () => {
  const workspaceApp = new Hono();
  workspaceApp.use('*', async (c, next) => {
    const ctx = c as any;
    ctx.set(
      'userService',
      new UserInformationService(ctx.env.USER_REGISTRY, ctx.env.EMAIL_TO_USER_ID)
    );
    ctx.set('authService', new AuthorizationService(ctx.env.USER_SESSIONS));
    await next();
  });
  workspaceApp.route(
    '/',
    createWorkspaceManagementWorker(createWorkspaceManagementWorkerDependencies())
  );
  const executionCtx = {
    waitUntil: () => undefined,
    passThroughOnException: () => undefined,
    props: {},
  };

  beforeEach(() => {
    authState.bearerUser = {
      id: 'user-123',
      email: 'user@aglit-test.local',
      given_name: 'Test',
      family_name: 'User',
    };
    jest.restoreAllMocks();
  });

  it('routes only the targeted workspace through the VM-backed device path', async () => {
    const env = createEnv();
    authState.bearerUser = {
      id: 'user-123',
      email: 'user@aglit.ai',
      given_name: 'Test',
      family_name: 'User',
    };
    await putWorkspaceDynamicWorkspaceConfig(
      env,
      'aglref_5c380cb04542b8c3a1d56ae108cd7c7d',
      'aglit.ai'
    );
    await putUserRecord(env, { id: 'user-123', email: 'user@aglit.ai' });
    await putCompanyMembership(env, {
      userId: 'user-123',
      userEmail: 'user@aglit.ai',
      scopeType: 'company',
      scopeId: 'aglit.ai',
      companyId: 'aglit.ai',
      role: 'member',
    });

    const withoutWorkspaceResponse = await workspaceApp.request(
      'https://example.test/me/workspaces?companyId=aglit.ai',
      {
        headers: { Authorization: 'Bearer test-token' },
      },
      env,
      executionCtx
    );
    expect(withoutWorkspaceResponse.status).toBe(200);
    const withoutWorkspacePayload = (await withoutWorkspaceResponse.json()) as {
      routingTarget?: { targetType?: string; backingType?: string | null };
    };
    expect(withoutWorkspacePayload.routingTarget?.targetType).toBe('physical_device');
    expect(withoutWorkspacePayload.routingTarget?.backingType ?? 'host_machine').toBe(
      'host_machine'
    );

    const withWorkspaceResponse = await workspaceApp.request(
      'https://example.test/me/workspaces?companyId=aglit.ai&workspaceId=aglref_5c380cb04542b8c3a1d56ae108cd7c7d',
      {
        headers: { Authorization: 'Bearer test-token' },
      },
      env,
      executionCtx
    );
    expect(withWorkspaceResponse.status).toBe(200);
    const withWorkspacePayload = (await withWorkspaceResponse.json()) as {
      routingTarget?: {
        targetType?: string;
        backingType?: string | null;
        deviceId?: string | null;
      };
    };
    expect(withWorkspacePayload.routingTarget?.targetType).toBe('physical_device');
    expect(withWorkspacePayload.routingTarget?.backingType).toBe('persistent_vm');
    expect(withWorkspacePayload.routingTarget?.deviceId).toContain('vm-device:aglit.ai:user_123');
  });

  it('allocates and starts a persistent workspace for the experimental company', async () => {
    const env = createEnv();
    await putCompanyDynamicWorkspaceConfig(env, 'aglit-test.local');
    await putUserRecord(env, { id: 'user-123', email: 'user@aglit-test.local' });
    await putCompanyMembership(env, {
      userId: 'user-123',
      userEmail: 'user@aglit-test.local',
      scopeType: 'company',
      scopeId: 'aglit-test.local',
      companyId: 'aglit-test.local',
      role: 'member',
    });

    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url === 'https://host-agent.test/v1/workspaces' && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              workspaceId: 'ws_user_123',
              vmExternalId: 'vm_ws_user_123',
              state: 'stopped',
              persistentDiskPath: '/var/lib/aglit/workspaces/ws_user_123/disk.qcow2',
              connectionInfo: null,
              updatedAt: '2026-04-24T21:00:00.000Z',
            }),
            { status: 201 }
          );
        }
        if (
          url === 'https://host-agent.test/v1/workspaces/ws_user_123/start' &&
          init?.method === 'POST'
        ) {
          return new Response(
            JSON.stringify({
              workspaceId: 'ws_user_123',
              vmExternalId: 'vm_ws_user_123',
              state: 'running',
              persistentDiskPath: '/var/lib/aglit/workspaces/ws_user_123/disk.qcow2',
              connectionInfo: {
                workspaceId: 'ws_user_123',
                protocol: 'novnc',
                url: 'https://remote.example.test/workspaces/ws_user_123',
                token: 'token-123',
                expiresAt: '2099-01-01T00:00:00.000Z',
                agentApiBaseUrl: 'https://remote.example.test/runtime',
              },
              updatedAt: '2026-04-24T21:00:01.000Z',
            }),
            { status: 200 }
          );
        }
        if (url === 'https://host-agent.test/v1/workspaces/ws_user_123') {
          return new Response(
            JSON.stringify({
              workspaceId: 'ws_user_123',
              vmExternalId: 'vm_ws_user_123',
              state: 'running',
              persistentDiskPath: '/var/lib/aglit/workspaces/ws_user_123/disk.qcow2',
              connectionInfo: {
                workspaceId: 'ws_user_123',
                protocol: 'novnc',
                url: 'https://remote.example.test/workspaces/ws_user_123',
                token: 'token-123',
                expiresAt: '2099-01-01T00:00:00.000Z',
                agentApiBaseUrl: 'https://remote.example.test/runtime',
              },
              updatedAt: '2026-04-24T21:00:01.000Z',
            }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });

    const ensureResponse = await workspaceApp.fetch(
      new Request(
        'https://example.test/me/workspaces/persistent-device/ensure?scopeType=company&scopeId=aglit-test.local',
        {
          method: 'POST',
          headers: { Authorization: 'Bearer bearer-token' },
        }
      ),
      env,
      executionCtx as never
    );
    expect(ensureResponse.status).toBe(200);
    const ensurePayload = (await ensureResponse.json()) as {
      success: boolean;
      allocated: boolean;
      started: boolean;
      workspace: { state: string; workspaceId: string };
      routingTarget?: {
        targetType?: string;
        backingType?: string;
        vmExternalId?: string | null;
        deviceId?: string | null;
      };
    };
    expect(ensurePayload.success).toBe(true);
    expect(ensurePayload.allocated).toBe(true);
    expect(ensurePayload.started).toBe(true);
    expect(ensurePayload.workspace.workspaceId).toBe('ws_user_123');
    expect(ensurePayload.workspace.state).toBe('running');
    expect(ensurePayload.routingTarget?.targetType).toBe('physical_device');
    expect(ensurePayload.routingTarget?.backingType).toBe('persistent_vm');
    expect(ensurePayload.routingTarget?.vmExternalId).toBe('vm_ws_user_123');
    expect(ensurePayload.routingTarget?.deviceId).toContain('vm-device:aglit-test.local:user_123');

    const scopedDeviceRecord = await env.SCOPED_REMOTE_DEVICES.get(
      'workspace-device:scope:company:aglit-test.local:device:vm-device:aglit-test.local:user_123'
    );
    expect(scopedDeviceRecord).toBeTruthy();
    expect(JSON.parse(scopedDeviceRecord as string)).toEqual(
      expect.objectContaining({
        deviceId: 'vm-device:aglit-test.local:user_123',
        tunnelUrl: 'https://remote.example.test',
        scopeType: 'company',
        scopeId: 'aglit-test.local',
      })
    );

    const connectionResponse = await workspaceApp.fetch(
      new Request(
        'https://example.test/me/workspaces/persistent-device/connection?scopeType=company&scopeId=aglit-test.local',
        {
          method: 'GET',
          headers: { Authorization: 'Bearer bearer-token' },
        }
      ),
      env,
      executionCtx as never
    );
    expect(connectionResponse.status).toBe(200);
    const connectionPayload = (await connectionResponse.json()) as {
      success: boolean;
      connectionInfo?: { protocol?: string; url?: string };
      routingTarget?: { targetType?: string; backingType?: string; state?: string | null };
    };
    expect(connectionPayload.success).toBe(true);
    expect(connectionPayload.connectionInfo?.protocol).toBe('novnc');
    expect(connectionPayload.connectionInfo?.url).toContain('ws_user_123');
    expect(connectionPayload.routingTarget?.targetType).toBe('physical_device');
    expect(connectionPayload.routingTarget?.backingType).toBe('persistent_vm');
    expect(connectionPayload.routingTarget?.state).toBe('running');

    const currentResponse = await workspaceApp.fetch(
      new Request(
        'https://example.test/me/workspaces/persistent-device?scopeType=company&scopeId=aglit-test.local',
        {
          method: 'GET',
          headers: { Authorization: 'Bearer bearer-token' },
        }
      ),
      env,
      executionCtx as never
    );
    expect(currentResponse.status).toBe(200);
    const currentPayload = (await currentResponse.json()) as {
      success: boolean;
      workspace?: { workspaceId?: string };
      routingTarget?: {
        targetType?: string;
        backingType?: string;
        workspaceId?: string | null;
        deviceId?: string | null;
      };
    };
    expect(currentPayload.success).toBe(true);
    expect(currentPayload.workspace?.workspaceId).toBe('ws_user_123');
    expect(currentPayload.routingTarget?.targetType).toBe('physical_device');
    expect(currentPayload.routingTarget?.backingType).toBe('persistent_vm');
    expect(currentPayload.routingTarget?.workspaceId).toBe('ws_user_123');
    expect(currentPayload.routingTarget?.deviceId).toContain('vm-device:aglit-test.local:user_123');

    fetchMock.mockRestore();
  });

  it('rejects non-experimental companies', async () => {
    const env = createEnv();
    await putUserRecord(env, { id: 'user-123', email: 'allen@aglit.ai' });
    await putCompanyMembership(env, {
      userId: 'user-123',
      userEmail: 'allen@aglit.ai',
      scopeType: 'company',
      scopeId: 'meridian.ai',
      companyId: 'meridian.ai',
      role: 'member',
    });
    authState.bearerUser = {
      id: 'user-123',
      email: 'allen@aglit.ai',
      given_name: 'Test',
      family_name: 'User',
    };

    const response = await workspaceApp.fetch(
      new Request(
        'https://example.test/me/workspaces/persistent-device/ensure?scopeType=company&scopeId=meridian.ai',
        {
          method: 'POST',
          headers: { Authorization: 'Bearer bearer-token' },
        }
      ),
      env,
      executionCtx as never
    );

    expect(response.status).toBe(403);
  });
});
