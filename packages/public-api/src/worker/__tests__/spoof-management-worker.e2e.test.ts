import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { webcrypto } from 'crypto';

import app from '../spoof-management-worker';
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

type MockGoogleUser = {
  id: string;
  email: string;
  given_name?: string;
  family_name?: string;
  picture?: string;
};

const authState: {
  session: MockSession | null;
  bearerUser: MockGoogleUser | null;
  spoofRecord:
    | {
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
      }
    | null;
} = {
  session: null,
  bearerUser: null,
  spoofRecord: null,
};

const globalWithCrypto = globalThis as typeof globalThis & { crypto?: Crypto };

beforeAll(() => {
  if (!globalWithCrypto.crypto) {
    globalWithCrypto.crypto = webcrypto as unknown as Crypto;
  }
});

const mockAuthService = {
  extractSessionFromCookie: jest.fn((cookieHeader?: string | null) => {
    if (!cookieHeader) return null;
    const match = cookieHeader.match(/aglit_session_id=([^;]+)/);
    return match?.[1] ?? null;
  }),
  validateSession: jest.fn(async () => authState.session),
  validateCsrfToken: jest.fn(
    (expected: string | null | undefined, provided: string | null | undefined) =>
      Boolean(expected) && expected === provided
  ),
  verifyGoogleToken: jest.fn(async () => authState.bearerUser),
  createSession: jest.fn(async () => ({
    sessionId: 'session-123',
    userId: 'user-123',
    email: 'employee@aglit.ai',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    isValid: true,
    csrfToken: 'csrf-token',
  })),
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
  EMAIL_TO_USER_ID: createInMemoryKV(),
  USER_SESSIONS: createInMemoryKV(),
  ENVIRONMENT: 'test',
  GOOGLE_CLIENT_ID: 'client',
  GOOGLE_CLIENT_SECRET: 'secret',
});

const sessionCookie = 'aglit_session_id=session-123; aglit_csrf_token=csrf-token';

const putUserRecord = async (
  env: ReturnType<typeof createEnv>,
  user: {
    id: string;
    userId?: string;
    email: string;
    firstName?: string;
    lastName?: string;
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
    provider: 'google',
    plan: 'Free',
    isAutomaticRenewalDisabled: false,
  };

  await Promise.all([
    env.USER_REGISTRY.put(`user:${user.id}`, JSON.stringify(record)),
    env.EMAIL_TO_USER_ID.put(user.email.toLowerCase(), user.id),
  ]);
};

beforeEach(() => {
  authState.session = null;
  authState.bearerUser = null;
  authState.spoofRecord = null;
  jest.clearAllMocks();
});

describe('spoof-management-worker', () => {
  it('rejects spoof token minting for non-employee session users', async () => {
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
      '/current',
      {
        method: 'POST',
        headers: {
          Cookie: sessionCookie,
          'Content-Type': 'application/json',
          'X-AGLIT-CSRF': 'csrf-token',
        },
        body: JSON.stringify({ targetEmail: 'target@example.com' }),
      },
      createEnv()
    );

    expect(response.status).toBe(403);
    expect(mockAuthService.createSpoofToken).not.toHaveBeenCalled();
  });

  it('allows spoof token minting only for @aglit.ai employees', async () => {
    authState.session = {
      sessionId: 'session-123',
      userId: 'employee-123',
      email: 'employee@aglit.ai',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isValid: true,
      csrfToken: 'csrf-token',
    };

    const env = createEnv();
    await putUserRecord(env, {
      id: 'employee-123',
      userId: 'employee-public-123',
      email: 'employee@aglit.ai',
      firstName: 'Aglit',
      lastName: 'Employee',
    });

    const response = await app.request(
      '/current',
      {
        method: 'POST',
        headers: {
          Cookie: sessionCookie,
          'Content-Type': 'application/json',
          'X-AGLIT-CSRF': 'csrf-token',
        },
        body: JSON.stringify({ targetEmail: 'allen@aglit.ai' }),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(mockAuthService.createSpoofToken).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 'employee-public-123',
        actorEmail: 'employee@aglit.ai',
        actorSessionId: 'session-123',
        subjectEmail: 'allen@aglit.ai',
      })
    );
  });

  it('creates a bound actor session when an employee mints via bearer auth', async () => {
    authState.bearerUser = {
      id: 'google-employee',
      email: 'employee@aglit.ai',
      given_name: 'Aglit',
      family_name: 'Employee',
    };

    const env = createEnv();
    await putUserRecord(env, {
      id: 'employee-123',
      userId: 'employee-public-123',
      email: 'employee@aglit.ai',
    });

    const response = await app.request(
      '/current',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer employee-bearer-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ targetEmail: 'allen@aglit.ai' }),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(mockAuthService.createSession).toHaveBeenCalledTimes(1);
  });

  it('rejects spoof-token callers from minting additional spoof tokens', async () => {
    authState.spoofRecord = {
      token: 'aglit_spoof_existing',
      record: {
        actorUserId: 'employee-123',
        actorEmail: 'employee@aglit.ai',
        actorSessionId: 'session-123',
        subjectUserId: 'subject-123',
        subjectEmail: 'subject@example.com',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    };

    const response = await app.request(
      '/current',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer aglit_spoof_existing',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ targetEmail: 'target@example.com' }),
      },
      createEnv()
    );

    expect(response.status).toBe(403);
    expect(mockAuthService.createSpoofToken).not.toHaveBeenCalled();
  });

  it('reports current spoof status for spoof-token callers', async () => {
    authState.spoofRecord = {
      token: 'aglit_spoof_existing',
      record: {
        actorUserId: 'employee-123',
        actorEmail: 'employee@aglit.ai',
        actorSessionId: 'session-123',
        subjectUserId: 'subject-123',
        subjectEmail: 'subject@example.com',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    };

    const response = await app.request(
      '/current',
      {
        method: 'GET',
        headers: {
          Authorization: 'Bearer aglit_spoof_existing',
        },
      },
      createEnv()
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { active?: boolean; subject?: { email?: string } };
    expect(payload.active).toBe(true);
    expect(payload.subject?.email).toBe('subject@example.com');
  });
});
