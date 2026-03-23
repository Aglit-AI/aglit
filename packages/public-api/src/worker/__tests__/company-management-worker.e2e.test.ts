import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { webcrypto } from 'crypto';
import app from '../company-management-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

const authState: {
  bearerUser: { id: string; email: string; given_name?: string; family_name?: string } | null;
} = {
  bearerUser: null,
};

const mockAuthService = {
  verifyGoogleToken: jest.fn(async () => authState.bearerUser),
};

jest.mock('../../services/authorization-service', () => {
  return {
    AuthorizationService: jest.fn().mockImplementation(() => mockAuthService),
  };
});

const globalWithCrypto = globalThis as typeof globalThis & { crypto?: Crypto };

beforeAll(() => {
  if (!globalWithCrypto.crypto) {
    globalWithCrypto.crypto = webcrypto as unknown as Crypto;
  }
});

const createEnv = () => ({
  USER_REGISTRY: createInMemoryKV(),
  EMAIL_TO_USER_ID: createInMemoryKV(),
  USER_SESSIONS: createInMemoryKV(),
  ENVIRONMENT: 'test',
  GOOGLE_CLIENT_ID: 'client',
  GOOGLE_CLIENT_SECRET: 'secret',
});

const authHeaders = () => ({
  Authorization: 'Bearer test-token',
  'Content-Type': 'application/json',
});

const seedUser = async (
  env: ReturnType<typeof createEnv>,
  params: { id: string; userId: string; email: string }
): Promise<void> => {
  const nowIso = new Date().toISOString();
  await env.USER_REGISTRY.put(
    `user:${params.id}`,
    JSON.stringify({
      id: params.id,
      userId: params.userId,
      email: params.email,
      firstName: 'Test',
      lastName: 'User',
      provider: 'google',
      plan: 'Free',
      createdAt: nowIso,
      updatedAt: nowIso,
      planExpirationDate: Date.now() + 60_000,
      isAutomaticRenewalDisabled: false,
    })
  );
  await env.EMAIL_TO_USER_ID.put(params.email, params.id);
};

const allowlistCompany = async (
  env: ReturnType<typeof createEnv>,
  domain: string
): Promise<void> => {
  const nowIso = new Date().toISOString();
  await env.USER_REGISTRY.put(
    `aglit-company:${domain}`,
    JSON.stringify({
      domain,
      firstSeenAt: nowIso,
      lastSeenAt: nowIso,
    })
  );
};

const seedMembership = async (
  env: ReturnType<typeof createEnv>,
  membership: {
    userId: string;
    userEmail: string;
    role: 'company_admin' | 'organization_admin' | 'team_admin' | 'member';
    scopeType: 'company' | 'organization' | 'team';
    scopeId: string;
    companyId: string;
    organizationId?: string;
    teamId?: string;
  }
): Promise<void> => {
  const nowIso = new Date().toISOString();
  const record = {
    id: `membership-${membership.userId}-${membership.scopeType}-${membership.scopeId}-${membership.role}`,
    ...membership,
    createdAt: nowIso,
    updatedAt: nowIso,
    createdByUserId: 'seed-user',
    createdByEmail: 'seed@aglit.ai',
  };
  await env.USER_REGISTRY.put(
    `company-membership-scope:${membership.scopeType}:${membership.scopeId}:${membership.userId}:${membership.role}`,
    JSON.stringify(record)
  );
  await env.USER_REGISTRY.put(
    `company-membership-user:${membership.userId}:${membership.scopeType}:${membership.scopeId}:${membership.role}`,
    JSON.stringify(record)
  );
};

describe('Company management worker', () => {
  beforeEach(() => {
    authState.bearerUser = null;
    jest.clearAllMocks();
  });

  it('requires authentication', async () => {
    const env = createEnv();
    const response = await app.request('/me/roles', { method: 'GET' }, env);
    expect(response.status).toBe(401);
  });

  it('enforces allow-listed company domains for membership writes', async () => {
    const env = createEnv();
    await seedUser(env, {
      id: 'google-admin',
      userId: 'admin-public',
      email: 'admin@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-member',
      userId: 'member-public',
      email: 'allen@aglit.ai',
    });

    authState.bearerUser = {
      id: 'admin-google-sub',
      email: 'admin@aglit.ai',
      given_name: 'Admin',
      family_name: 'Aglit',
    };

    const denied = await app.request(
      '/memberships',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          userEmail: 'allen@aglit.ai',
          role: 'member',
          scopeType: 'company',
          scopeId: 'meridian.ai',
          companyId: 'meridian.ai',
        }),
      },
      env
    );
    expect(denied.status).toBe(403);

    await allowlistCompany(env, 'meridian.ai');

    const allowed = await app.request(
      '/memberships',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          userEmail: 'allen@aglit.ai',
          role: 'member',
          scopeType: 'company',
          scopeId: 'meridian.ai',
          companyId: 'meridian.ai',
        }),
      },
      env
    );

    expect(allowed.status).toBe(200);
    const payload = (await allowed.json()) as { membership?: { companyId?: string } };
    expect(payload.membership?.companyId).toBe('meridian.ai');
  });

  it('allows member proposals but requires scoped admin approval', async () => {
    const env = createEnv();
    await allowlistCompany(env, 'meridian.ai');
    await seedUser(env, {
      id: 'google-admin',
      userId: 'admin-public',
      email: 'admin@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-member',
      userId: 'member-public',
      email: 'allen@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-team-admin',
      userId: 'team-admin-public',
      email: 'allen@aglit.ai',
    });

    authState.bearerUser = {
      id: 'admin-google-sub',
      email: 'admin@aglit.ai',
      given_name: 'Admin',
      family_name: 'Aglit',
    };

    await app.request(
      '/memberships',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          userEmail: 'allen@aglit.ai',
          role: 'member',
          scopeType: 'team',
          scopeId: 'team-alpha',
          companyId: 'meridian.ai',
          organizationId: 'org-meridian',
        }),
      },
      env
    );

    await app.request(
      '/memberships',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          userEmail: 'allen@aglit.ai',
          role: 'team_admin',
          scopeType: 'team',
          scopeId: 'team-alpha',
          companyId: 'meridian.ai',
          organizationId: 'org-meridian',
        }),
      },
      env
    );

    authState.bearerUser = {
      id: 'member-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Member',
      family_name: 'Meridian',
    };

    const proposalResponse = await app.request(
      '/aglits/proposals',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          workspaceId: 'aglref_meridian_1',
          scopeType: 'team',
          scopeId: 'team-alpha',
          companyId: 'meridian.ai',
          organizationId: 'org-meridian',
          summary: 'Refine package defaults',
          proposedChange: { tasksEnabled: false },
        }),
      },
      env
    );
    expect(proposalResponse.status).toBe(201);
    const proposalPayload = (await proposalResponse.json()) as {
      proposal?: { id?: string };
    };
    const proposalId = proposalPayload.proposal?.id;
    expect(proposalId).toBeTruthy();

    const selfApproveResponse = await app.request(
      `/aglits/proposals/${proposalId}/approve`,
      {
        method: 'POST',
        headers: authHeaders(),
      },
      env
    );
    expect(selfApproveResponse.status).toBe(403);

    authState.bearerUser = {
      id: 'team-admin-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Lead',
      family_name: 'Meridian',
    };
    const approveResponse = await app.request(
      `/aglits/proposals/${proposalId}/approve`,
      {
        method: 'POST',
        headers: authHeaders(),
      },
      env
    );
    expect(approveResponse.status).toBe(200);
    const approvedPayload = (await approveResponse.json()) as {
      proposal?: { status?: string; approvals?: Array<{ roleUsed?: string }> };
    };
    expect(approvedPayload.proposal?.status).toBe('approved');
    expect(approvedPayload.proposal?.approvals?.[0]?.roleUsed).toBe('team_admin');
  });

  it('includes default organization and team join options for every company', async () => {
    const env = createEnv();
    await allowlistCompany(env, 'meridian.ai');
    await seedUser(env, {
      id: 'google-admin',
      userId: 'admin-public',
      email: 'admin@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-member',
      userId: 'member-public',
      email: 'allen@aglit.ai',
    });

    authState.bearerUser = {
      id: 'admin-google-sub',
      email: 'admin@aglit.ai',
      given_name: 'Admin',
      family_name: 'Aglit',
    };
    await app.request(
      '/memberships',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          userEmail: 'allen@aglit.ai',
          role: 'member',
          scopeType: 'company',
          scopeId: 'meridian.ai',
          companyId: 'meridian.ai',
        }),
      },
      env
    );

    authState.bearerUser = {
      id: 'member-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Member',
      family_name: 'Meridian',
    };

    const response = await app.request(
      '/join-options?companyId=meridian.ai',
      { method: 'GET', headers: authHeaders() },
      env
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      organizations?: Array<{ organizationId: string }>;
      teams?: Array<{ teamId: string; organizationId?: string }>;
    };
    expect(payload.organizations?.some(org => org.organizationId === 'Default')).toBe(true);
    expect(payload.teams?.some(team => team.teamId === 'Default')).toBe(true);
    expect(
      payload.teams?.some(team => team.teamId === 'Default' && team.organizationId === 'Default')
    ).toBe(true);
  });

  it('includes implicit default team scope in company members response', async () => {
    const env = createEnv();
    await allowlistCompany(env, 'meridian.ai');
    await seedUser(env, {
      id: 'google-admin',
      userId: 'admin-public',
      email: 'admin@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-member-a',
      userId: 'member-a-public',
      email: 'allen@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-member-b',
      userId: 'member-b-public',
      email: 'allen@aglit.ai',
    });

    authState.bearerUser = {
      id: 'admin-google-sub',
      email: 'admin@aglit.ai',
      given_name: 'Admin',
      family_name: 'Aglit',
    };
    await app.request(
      '/memberships',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          userEmail: 'allen@aglit.ai',
          role: 'member',
          scopeType: 'company',
          scopeId: 'meridian.ai',
          companyId: 'meridian.ai',
        }),
      },
      env
    );
    await app.request(
      '/memberships',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          userEmail: 'allen@aglit.ai',
          role: 'member',
          scopeType: 'company',
          scopeId: 'meridian.ai',
          companyId: 'meridian.ai',
        }),
      },
      env
    );

    const response = await app.request(
      '/members?companyId=meridian.ai&limit=100',
      { method: 'GET', headers: authHeaders() },
      env
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      users?: Array<{
        userEmail?: string;
        scopes?: Array<{ scopeType?: string; scopeId?: string }>;
      }>;
    };
    expect(
      payload.users?.every(user =>
        user.scopes?.some(scope => scope.scopeType === 'team' && scope.scopeId === 'Default')
      )
    ).toBe(true);
  });

  it('includes the acting user in first page of members response', async () => {
    const env = createEnv();
    await allowlistCompany(env, 'meridian.ai');
    await seedUser(env, {
      id: 'google-admin',
      userId: 'admin-public',
      email: 'admin@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-alpha',
      userId: 'alpha-public',
      email: 'allen@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-zeta',
      userId: 'zeta-public',
      email: 'allen@aglit.ai',
    });

    authState.bearerUser = {
      id: 'admin-google-sub',
      email: 'admin@aglit.ai',
      given_name: 'Admin',
      family_name: 'Aglit',
    };
    await app.request(
      '/memberships',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          userEmail: 'allen@aglit.ai',
          role: 'member',
          scopeType: 'company',
          scopeId: 'meridian.ai',
          companyId: 'meridian.ai',
        }),
      },
      env
    );

    authState.bearerUser = {
      id: 'zeta-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Zeta',
      family_name: 'Meridian',
    };

    const response = await app.request(
      '/members?companyId=meridian.ai&limit=1&cursor=0',
      { method: 'GET', headers: authHeaders() },
      env
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      users?: Array<{
        userEmail?: string;
        scopes?: Array<{ scopeType?: string; scopeId?: string }>;
      }>;
    };
    expect(payload.users?.some(user => user.userEmail === 'allen@aglit.ai')).toBe(true);
    const self = payload.users?.find(user => user.userEmail === 'allen@aglit.ai');
    expect(
      self?.scopes?.some(scope => scope.scopeType === 'organization' && scope.scopeId === 'Default')
    ).toBe(true);
    expect(
      self?.scopes?.some(scope => scope.scopeType === 'team' && scope.scopeId === 'Default')
    ).toBe(true);
  });

  it('repairs legacy membership rows to return user emails in members response', async () => {
    const env = createEnv();
    await allowlistCompany(env, 'meridian.ai');
    await seedUser(env, {
      id: 'google-admin',
      userId: 'admin-public',
      email: 'admin@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-legacy',
      userId: 'legacy-public',
      email: 'allen@aglit.ai',
    });

    const nowIso = new Date().toISOString();
    await env.USER_REGISTRY.put(
      'company-membership-scope:team:Default:google-legacy:member',
      JSON.stringify({
        id: 'legacy-membership-1',
        userId: 'google-legacy',
        userEmail: 'meridian.ai',
        scopeType: 'team',
        scopeId: 'Default',
        companyId: 'meridian.ai',
        organizationId: 'Default',
        teamId: 'Default',
        role: 'member',
        createdAt: nowIso,
        updatedAt: nowIso,
        createdByUserId: 'google-admin',
        createdByEmail: 'admin@aglit.ai',
      })
    );
    await env.USER_REGISTRY.put(
      'company-membership-user:google-legacy:team:Default:member',
      JSON.stringify({
        id: 'legacy-membership-1',
        userId: 'google-legacy',
        userEmail: 'meridian.ai',
        scopeType: 'team',
        scopeId: 'Default',
        companyId: 'meridian.ai',
        organizationId: 'Default',
        teamId: 'Default',
        role: 'member',
        createdAt: nowIso,
        updatedAt: nowIso,
        createdByUserId: 'google-admin',
        createdByEmail: 'admin@aglit.ai',
      })
    );

    authState.bearerUser = {
      id: 'admin-google-sub',
      email: 'admin@aglit.ai',
      given_name: 'Admin',
      family_name: 'Aglit',
    };

    const response = await app.request(
      '/members?companyId=meridian.ai&limit=100',
      { method: 'GET', headers: authHeaders() },
      env
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      users?: Array<{ userId?: string; userEmail?: string }>;
    };
    const legacyUser = payload.users?.find(user => user.userId === 'google-legacy');
    expect(legacyUser?.userEmail).toBe('allen@aglit.ai');
  });

  it('requires organizationId for team join requests', async () => {
    const env = createEnv();
    await allowlistCompany(env, 'meridian.ai');
    await seedUser(env, {
      id: 'google-member',
      userId: 'member-public',
      email: 'allen@aglit.ai',
    });

    authState.bearerUser = {
      id: 'member-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Member',
      family_name: 'Meridian',
    };

    const response = await app.request(
      '/join-requests',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          companyId: 'meridian.ai',
          scopeType: 'team',
          scopeId: 'team-alpha',
        }),
      },
      env
    );
    expect(response.status).toBe(400);
  });

  it('exposes pending join requests to scoped admins', async () => {
    const env = createEnv();
    await allowlistCompany(env, 'meridian.ai');
    await seedUser(env, {
      id: 'google-admin',
      userId: 'admin-public',
      email: 'admin@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-team-admin',
      userId: 'team-admin-public',
      email: 'allen@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-member',
      userId: 'member-public',
      email: 'allen@aglit.ai',
    });

    authState.bearerUser = {
      id: 'admin-google-sub',
      email: 'admin@aglit.ai',
      given_name: 'Admin',
      family_name: 'Aglit',
    };
    await app.request(
      '/memberships',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          userEmail: 'allen@aglit.ai',
          role: 'team_admin',
          scopeType: 'team',
          scopeId: 'team-alpha',
          companyId: 'meridian.ai',
          organizationId: 'org-meridian',
        }),
      },
      env
    );

    authState.bearerUser = {
      id: 'member-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Member',
      family_name: 'Meridian',
    };
    const requestResponse = await app.request(
      '/join-requests',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          companyId: 'meridian.ai',
          scopeType: 'team',
          scopeId: 'team-alpha',
          organizationId: 'org-meridian',
        }),
      },
      env
    );
    expect(requestResponse.status).toBe(201);

    authState.bearerUser = {
      id: 'team-admin-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Lead',
      family_name: 'Meridian',
    };
    const response = await app.request(
      '/join-requests?companyId=meridian.ai',
      { method: 'GET', headers: authHeaders() },
      env
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      canReviewJoinRequests?: boolean;
      adminRequests?: Array<{
        userEmail?: string;
        scopeType?: string;
        scopeId?: string;
        status?: string;
      }>;
    };
    expect(payload.canReviewJoinRequests).toBe(true);
    expect(
      payload.adminRequests?.some(
        request =>
          request.userEmail === 'allen@aglit.ai' &&
          request.scopeType === 'team' &&
          request.scopeId === 'team-alpha' &&
          request.status === 'pending'
      )
    ).toBe(true);
  });

  it('requires admin entitlement to approve join requests', async () => {
    const env = createEnv();
    await allowlistCompany(env, 'meridian.ai');
    await seedUser(env, {
      id: 'google-admin',
      userId: 'admin-public',
      email: 'admin@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-member',
      userId: 'member-public',
      email: 'allen@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-reviewer',
      userId: 'reviewer-public',
      email: 'allen@aglit.ai',
    });

    authState.bearerUser = {
      id: 'member-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Member',
      family_name: 'Meridian',
    };
    const requestResponse = await app.request(
      '/join-requests',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          companyId: 'meridian.ai',
          scopeType: 'team',
          scopeId: 'team-alpha',
          organizationId: 'org-meridian',
        }),
      },
      env
    );
    expect(requestResponse.status).toBe(201);
    const requestPayload = (await requestResponse.json()) as { request?: { id?: string } };
    const requestId = requestPayload.request?.id;
    expect(requestId).toBeTruthy();

    authState.bearerUser = {
      id: 'reviewer-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Reviewer',
      family_name: 'Meridian',
    };
    const denied = await app.request(
      `/join-requests/${requestId}/approve`,
      {
        method: 'POST',
        headers: authHeaders(),
      },
      env
    );
    expect(denied.status).toBe(403);

    authState.bearerUser = {
      id: 'admin-google-sub',
      email: 'admin@aglit.ai',
      given_name: 'Admin',
      family_name: 'Aglit',
    };
    const approved = await app.request(
      `/join-requests/${requestId}/approve`,
      {
        method: 'POST',
        headers: authHeaders(),
      },
      env
    );
    expect(approved.status).toBe(200);
    const approvedPayload = (await approved.json()) as {
      request?: { status?: string };
      membership?: { scopeType?: string; scopeId?: string };
    };
    expect(approvedPayload.request?.status).toBe('approved');
    expect(approvedPayload.membership?.scopeType).toBe('team');
    expect(approvedPayload.membership?.scopeId).toBe('team-alpha');
  });

  it('rejects asUserEmail impersonation for non-aglit users', async () => {
    const env = createEnv();
    await allowlistCompany(env, 'meridian.ai');
    await seedUser(env, {
      id: 'google-member',
      userId: 'member-public',
      email: 'allen@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-other',
      userId: 'other-public',
      email: 'allen@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-admin',
      userId: 'admin-public',
      email: 'admin@aglit.ai',
    });

    authState.bearerUser = {
      id: 'admin-google-sub',
      email: 'admin@aglit.ai',
      given_name: 'Admin',
      family_name: 'Aglit',
    };
    await app.request(
      '/memberships',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          userEmail: 'allen@aglit.ai',
          role: 'member',
          scopeType: 'company',
          scopeId: 'meridian.ai',
          companyId: 'meridian.ai',
        }),
      },
      env
    );
    await app.request(
      '/memberships',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          userEmail: 'allen@aglit.ai',
          role: 'member',
          scopeType: 'company',
          scopeId: 'meridian.ai',
          companyId: 'meridian.ai',
        }),
      },
      env
    );

    authState.bearerUser = {
      id: 'member-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Member',
      family_name: 'Meridian',
    };
    const response = await app.request(
      '/join-options?companyId=meridian.ai&asUserEmail=allen@aglit.ai',
      { method: 'GET', headers: authHeaders() },
      env
    );
    expect(response.status).toBe(403);
  });

  it('allows asUserEmail impersonation for aglit users', async () => {
    const env = createEnv();
    await allowlistCompany(env, 'meridian.ai');
    await seedUser(env, {
      id: 'google-member',
      userId: 'member-public',
      email: 'allen@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-admin',
      userId: 'admin-public',
      email: 'admin@aglit.ai',
    });

    authState.bearerUser = {
      id: 'admin-google-sub',
      email: 'admin@aglit.ai',
      given_name: 'Admin',
      family_name: 'Aglit',
    };
    await app.request(
      '/memberships',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          userEmail: 'allen@aglit.ai',
          role: 'member',
          scopeType: 'company',
          scopeId: 'meridian.ai',
          companyId: 'meridian.ai',
        }),
      },
      env
    );

    const response = await app.request(
      '/join-options?companyId=meridian.ai&asUserEmail=allen@aglit.ai',
      { method: 'GET', headers: authHeaders() },
      env
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      myMemberships?: Array<{ companyId?: string }>;
    };
    expect(payload.myMemberships?.some(m => m.companyId === 'meridian.ai')).toBe(true);
  });

  it('allows asUserEmail impersonation for non-existent users when the caller is @aglit.ai', async () => {
    const env = createEnv();
    await allowlistCompany(env, 'meridian.ai');
    await seedUser(env, {
      id: 'google-admin',
      userId: 'admin-public',
      email: 'admin@aglit.ai',
    });

    authState.bearerUser = {
      id: 'admin-google-sub',
      email: 'admin@aglit.ai',
      given_name: 'Admin',
      family_name: 'Aglit',
    };

    const response = await app.request(
      '/join-options?companyId=meridian.ai&asUserEmail=allen@aglit.ai',
      { method: 'GET', headers: authHeaders() },
      env
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      success?: boolean;
      myRoles?: string[];
      myMemberships?: Array<{ companyId?: string }>;
    };
    expect(payload.success).toBe(true);
    expect(payload.myRoles).toEqual([]);
    expect(payload.myMemberships).toEqual([]);
  });

  it('limits pending join-request visibility and rejection to the exact scoped admins', async () => {
    const env = createEnv();
    await allowlistCompany(env, 'meridian.ai');
    await seedUser(env, {
      id: 'google-member',
      userId: 'member-public',
      email: 'allen@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-team-alpha-admin',
      userId: 'team-alpha-admin-public',
      email: 'allen@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-team-beta-admin',
      userId: 'team-beta-admin-public',
      email: 'allen@aglit.ai',
    });

    await seedMembership(env, {
      userId: 'google-team-alpha-admin',
      userEmail: 'allen@aglit.ai',
      role: 'team_admin',
      scopeType: 'team',
      scopeId: 'team-alpha',
      companyId: 'meridian.ai',
      organizationId: 'org-meridian',
      teamId: 'team-alpha',
    });
    await seedMembership(env, {
      userId: 'google-team-beta-admin',
      userEmail: 'allen@aglit.ai',
      role: 'team_admin',
      scopeType: 'team',
      scopeId: 'team-beta',
      companyId: 'meridian.ai',
      organizationId: 'org-meridian',
      teamId: 'team-beta',
    });
    await seedMembership(env, {
      userId: 'google-member',
      userEmail: 'allen@aglit.ai',
      role: 'member',
      scopeType: 'organization',
      scopeId: 'Default',
      companyId: 'meridian.ai',
      organizationId: 'Default',
    });

    authState.bearerUser = {
      id: 'member-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Member',
      family_name: 'Meridian',
    };
    const requestResponse = await app.request(
      '/join-requests',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          companyId: 'meridian.ai',
          scopeType: 'team',
          scopeId: 'team-alpha',
          organizationId: 'org-meridian',
        }),
      },
      env
    );
    expect(requestResponse.status).toBe(201);
    const requestPayload = (await requestResponse.json()) as { request?: { id?: string } };
    const requestId = requestPayload.request?.id;
    expect(requestId).toBeTruthy();

    authState.bearerUser = {
      id: 'team-beta-admin-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Lead',
      family_name: 'Beta',
    };
    const pendingDeniedScope = await app.request(
      '/join-requests/pending?companyId=meridian.ai',
      { method: 'GET', headers: authHeaders() },
      env
    );
    expect(pendingDeniedScope.status).toBe(200);
    const pendingDeniedPayload = (await pendingDeniedScope.json()) as {
      requests?: Array<{ id?: string }>;
    };
    expect(pendingDeniedPayload.requests).toEqual([]);

    const rejectDenied = await app.request(
      `/join-requests/${requestId}/reject`,
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ reason: 'wrong team' }),
      },
      env
    );
    expect(rejectDenied.status).toBe(403);

    authState.bearerUser = {
      id: 'team-alpha-admin-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Lead',
      family_name: 'Alpha',
    };
    const pendingAllowed = await app.request(
      '/join-requests/pending?companyId=meridian.ai',
      { method: 'GET', headers: authHeaders() },
      env
    );
    expect(pendingAllowed.status).toBe(200);
    const pendingAllowedPayload = (await pendingAllowed.json()) as {
      requests?: Array<{ id?: string; scopeId?: string }>;
    };
    expect(
      pendingAllowedPayload.requests?.some(
        request => request.id === requestId && request.scopeId === 'team-alpha'
      )
    ).toBe(true);

    const rejectAllowed = await app.request(
      `/join-requests/${requestId}/reject`,
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ reason: 'not a fit' }),
      },
      env
    );
    expect(rejectAllowed.status).toBe(200);
    const rejectAllowedPayload = (await rejectAllowed.json()) as {
      request?: { status?: string; reviewedByRole?: string; reviewReason?: string };
    };
    expect(rejectAllowedPayload.request?.status).toBe('rejected');
    expect(rejectAllowedPayload.request?.reviewedByRole).toBe('team_admin');
    expect(rejectAllowedPayload.request?.reviewReason).toBe('not a fit');
  });

  it('limits aglit proposal visibility and rejection to the exact scoped admins', async () => {
    const env = createEnv();
    await allowlistCompany(env, 'meridian.ai');
    await seedUser(env, {
      id: 'google-member',
      userId: 'member-public',
      email: 'allen@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-team-alpha-admin',
      userId: 'team-alpha-admin-public',
      email: 'allen@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-team-beta-admin',
      userId: 'team-beta-admin-public',
      email: 'allen@aglit.ai',
    });

    await seedMembership(env, {
      userId: 'google-member',
      userEmail: 'allen@aglit.ai',
      role: 'member',
      scopeType: 'team',
      scopeId: 'team-alpha',
      companyId: 'meridian.ai',
      organizationId: 'org-meridian',
      teamId: 'team-alpha',
    });
    await seedMembership(env, {
      userId: 'google-team-alpha-admin',
      userEmail: 'allen@aglit.ai',
      role: 'team_admin',
      scopeType: 'team',
      scopeId: 'team-alpha',
      companyId: 'meridian.ai',
      organizationId: 'org-meridian',
      teamId: 'team-alpha',
    });
    await seedMembership(env, {
      userId: 'google-team-beta-admin',
      userEmail: 'allen@aglit.ai',
      role: 'team_admin',
      scopeType: 'team',
      scopeId: 'team-beta',
      companyId: 'meridian.ai',
      organizationId: 'org-meridian',
      teamId: 'team-beta',
    });

    authState.bearerUser = {
      id: 'member-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Member',
      family_name: 'Meridian',
    };
    const proposalResponse = await app.request(
      '/aglits/proposals',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          workspaceId: 'aglref_team_alpha',
          scopeType: 'team',
          scopeId: 'team-alpha',
          companyId: 'meridian.ai',
          organizationId: 'org-meridian',
          summary: 'Change defaults',
          proposedChange: { tasksEnabled: false },
        }),
      },
      env
    );
    expect(proposalResponse.status).toBe(201);
    const proposalPayload = (await proposalResponse.json()) as { proposal?: { id?: string } };
    const proposalId = proposalPayload.proposal?.id;
    expect(proposalId).toBeTruthy();

    const proposerList = await app.request(
      '/aglits/proposals?status=pending',
      { method: 'GET', headers: authHeaders() },
      env
    );
    expect(proposerList.status).toBe(200);
    const proposerListPayload = (await proposerList.json()) as {
      proposals?: Array<{ id?: string }>;
    };
    expect(proposerListPayload.proposals?.some(proposal => proposal.id === proposalId)).toBe(true);

    authState.bearerUser = {
      id: 'team-beta-admin-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Lead',
      family_name: 'Beta',
    };
    const siblingList = await app.request(
      '/aglits/proposals?status=pending',
      { method: 'GET', headers: authHeaders() },
      env
    );
    expect(siblingList.status).toBe(200);
    const siblingListPayload = (await siblingList.json()) as {
      proposals?: Array<{ id?: string }>;
    };
    expect(siblingListPayload.proposals).toEqual([]);

    const siblingReject = await app.request(
      `/aglits/proposals/${proposalId}/reject`,
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ reason: 'wrong scope' }),
      },
      env
    );
    expect(siblingReject.status).toBe(403);

    authState.bearerUser = {
      id: 'team-alpha-admin-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Lead',
      family_name: 'Alpha',
    };
    const matchingList = await app.request(
      '/aglits/proposals?status=pending',
      { method: 'GET', headers: authHeaders() },
      env
    );
    expect(matchingList.status).toBe(200);
    const matchingListPayload = (await matchingList.json()) as {
      proposals?: Array<{ id?: string; scopeId?: string }>;
    };
    expect(
      matchingListPayload.proposals?.some(
        proposal => proposal.id === proposalId && proposal.scopeId === 'team-alpha'
      )
    ).toBe(true);

    const matchingReject = await app.request(
      `/aglits/proposals/${proposalId}/reject`,
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ reason: 'denied by team admin' }),
      },
      env
    );
    expect(matchingReject.status).toBe(200);
    const matchingRejectPayload = (await matchingReject.json()) as {
      proposal?: { status?: string; rejection?: { reason?: string; rejectedByEmail?: string } };
    };
    expect(matchingRejectPayload.proposal?.status).toBe('rejected');
    expect(matchingRejectPayload.proposal?.rejection?.reason).toBe('denied by team admin');
    expect(matchingRejectPayload.proposal?.rejection?.rejectedByEmail).toBe(
      'allen@aglit.ai'
    );
  });

  it('denies sibling scoped admins from writing memberships outside their exact scope', async () => {
    const env = createEnv();
    await allowlistCompany(env, 'meridian.ai');
    await seedUser(env, {
      id: 'google-target',
      userId: 'target-public',
      email: 'allen@aglit.ai',
    });
    await seedUser(env, {
      id: 'google-team-alpha-admin',
      userId: 'team-alpha-admin-public',
      email: 'allen@aglit.ai',
    });

    await seedMembership(env, {
      userId: 'google-team-alpha-admin',
      userEmail: 'allen@aglit.ai',
      role: 'team_admin',
      scopeType: 'team',
      scopeId: 'team-alpha',
      companyId: 'meridian.ai',
      organizationId: 'org-meridian',
      teamId: 'team-alpha',
    });

    authState.bearerUser = {
      id: 'team-alpha-admin-google-sub',
      email: 'allen@aglit.ai',
      given_name: 'Lead',
      family_name: 'Alpha',
    };

    const denied = await app.request(
      '/memberships',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          userEmail: 'allen@aglit.ai',
          role: 'member',
          scopeType: 'team',
          scopeId: 'team-beta',
          companyId: 'meridian.ai',
          organizationId: 'org-meridian',
        }),
      },
      env
    );
    expect(denied.status).toBe(403);

    const allowed = await app.request(
      '/memberships',
      {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          userEmail: 'allen@aglit.ai',
          role: 'member',
          scopeType: 'team',
          scopeId: 'team-alpha',
          companyId: 'meridian.ai',
          organizationId: 'org-meridian',
        }),
      },
      env
    );
    expect(allowed.status).toBe(200);
    const allowedPayload = (await allowed.json()) as {
      membership?: { scopeId?: string; role?: string };
    };
    expect(allowedPayload.membership?.scopeId).toBe('team-alpha');
    expect(allowedPayload.membership?.role).toBe('member');
  });
});
