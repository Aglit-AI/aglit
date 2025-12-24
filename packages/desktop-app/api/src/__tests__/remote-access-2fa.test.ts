import 'reflect-metadata';

import { generateKeyPairSync } from 'crypto';
import type { Request, Response } from 'express';
import { container } from 'tsyringe';

jest.mock(
  '../middleware/remote-api-access-security-middleware.js',
  () => jest.requireActual('../middleware/remote-api-access-security-middleware'),
  { virtual: true }
);

import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { requireTwoFactorSession } from '../routers/remote-access-user-chat-router';
import { RemoteSessionService } from '../services/remote/remote-session-service';
import { SystemSettingsService } from '../services/system-settings-service';

describe('Remote access two-factor security', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    const tsContainer = container as any;
    tsContainer.reset?.();
    tsContainer.clearInstances?.();
  });

  const registerMiddlewareDependencies = (
    overrides: {
      twoFactorEnabled?: boolean;
      validateSession?: ReturnType<typeof jest.fn>;
    } = {}
  ) => {
    const mockSystemSettings = {
      isAnywhereAccessTwoFactorRequired: jest
        .fn()
        .mockResolvedValue(overrides.twoFactorEnabled !== false),
    };

    const mockRemoteSessions = {
      validateSessionToken:
        overrides.validateSession ??
        jest.fn().mockResolvedValue({ session: null, reason: 'missing_session' }),
      subscribe: jest.fn().mockReturnValue(() => {}),
      publishSummaryUpdate: jest.fn(),
      repairEncryptionKeys: jest.fn().mockResolvedValue({ repaired: false }),
      getServerEncryptionPublicKey: jest.fn().mockResolvedValue(null),
      sessionHasSigningKey: jest.fn().mockResolvedValue(false),
      verifyRequestSignature: jest.fn(),
      verifyUrlSignature: jest.fn(),
      getEncryptionContext: jest.fn(),
      encryptPayloadWithKey: jest.fn(),
      decryptPayloadWithKey: jest.fn(),
      isEncryptedEnvelope: jest.fn().mockReturnValue(false),
    };

    container.registerInstance(SystemSettingsService, mockSystemSettings as any);
    container.registerInstance('SystemSettingsService', mockSystemSettings as any);
    container.registerInstance(RemoteSessionService, mockRemoteSessions as any);
    container.registerInstance('RemoteSessionService', mockRemoteSessions as any);

    return { mockSystemSettings, mockRemoteSessions };
  };

  const createMockResponse = () => {
    const headers = new Map<string, string>();
    const res: Partial<Response> & {
      status: jest.Mock;
      json: jest.Mock;
      getHeader: jest.Mock;
      setHeader: jest.Mock;
    } = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      getHeader: jest.fn((name: string) => headers.get(name.toLowerCase())),
      setHeader: jest.fn((name: string, value: string) => {
        headers.set(name.toLowerCase(), value);
      }),
    } as any;
    return res;
  };

  it('rejects remote requests without a valid session token when 2FA is enabled', async () => {
    const { mockRemoteSessions } = registerMiddlewareDependencies({ twoFactorEnabled: true });

    const req: Partial<RemoteAccessRequest> & Partial<Request> = {
      remoteUser: { email: 'user@example.com' },
      cookies: {},
      headers: {},
      get: ((name: string) => {
        if (name.toLowerCase() === 'host') {
          return 'app.aglit.ai';
        }
        return undefined;
      }) as Request['get'],
      method: 'GET',
      ip: '127.0.0.1',
    };
    const res = createMockResponse();
    const next = jest.fn();

    await requireTwoFactorSession(req as RemoteAccessRequest as Request, res as Response, next);

    expect(mockRemoteSessions.validateSessionToken).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        authenticated: false,
        requiresTwoFactor: true,
        reason: 'missing_session',
      })
    );
    expect(next).not.toHaveBeenCalled();
  });

  it('does not allow 2FA challenges for unauthenticated remote users', async () => {
    const { mockRemoteSessions } = registerMiddlewareDependencies();
    const req: Partial<RemoteAccessRequest> & Partial<Request> = {
      remoteUser: undefined,
      headers: {},
      cookies: {},
      get: (() => undefined) as Request['get'],
    };
    const res = createMockResponse();

    await requireTwoFactorSession(req as RemoteAccessRequest as Request, res as Response, jest.fn());

    expect(mockRemoteSessions.validateSessionToken).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        authenticated: false,
        requiresTwoFactor: true,
      })
    );
  });

  it('prevents reusing a one-time code once it has been verified', async () => {
    const storageStub = {
      get: jest.fn().mockResolvedValue(null),
      put: jest.fn().mockResolvedValue(undefined),
    };
    const service = new RemoteSessionService(storageStub as any);

    const challenge = await service.ensurePendingChallenge({
      userEmail: 'user@example.com',
      deviceFingerprint: 'fingerprint-123',
      deviceLabel: 'My Phone',
      userAgent: 'Safari',
      userAgentSummary: 'iPhone · Safari',
      ipAddress: '127.0.0.1',
    });

    const storedChallenge = (service as any).challenges?.get(challenge.challengeId);
    const code = storedChallenge?.code ?? '';

    expect(code).toEqual(expect.any(String));
    expect(code).toHaveLength(6);

    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const encryptionPublicKey = Buffer.from(
      publicKey.export({ type: 'spki', format: 'der' })
    ).toString('base64');

    const firstAttempt = await service.verifyChallenge({
      challengeId: challenge.challengeId,
      code,
      userEmail: 'user@example.com',
      userAgent: 'Safari',
      encryptionPublicKey,
      ipAddress: '127.0.0.1',
    });

    expect(firstAttempt.success).toBe(true);
    expect(firstAttempt.session).toBeDefined();

    const secondAttempt = await service.verifyChallenge({
      challengeId: challenge.challengeId,
      code,
      userEmail: 'user@example.com',
      userAgent: 'Safari',
      encryptionPublicKey,
      ipAddress: '127.0.0.1',
    });

    expect(secondAttempt.success).toBe(false);
    expect(secondAttempt.reason).toBe('already_verified');
  });

  it('rejects requests when signing keys are missing', async () => {
    const { mockRemoteSessions } = registerMiddlewareDependencies({
      validateSession: jest.fn().mockResolvedValue({
        session: { sessionId: 'session-1' },
      }),
    });

    mockRemoteSessions.sessionHasSigningKey = jest.fn().mockResolvedValue(false);

    const req: Partial<RemoteAccessRequest> & Partial<Request> = {
      remoteUser: { email: 'user@example.com' },
      cookies: {},
      headers: {
        'x-aglit-remote-session': 'session-token',
      },
      get: ((name: string) => {
        if (name.toLowerCase() === 'host') {
          return 'app.aglit.ai';
        }
        return undefined;
      }) as Request['get'],
      method: 'GET',
      ip: '127.0.0.1',
    };
    const res = createMockResponse();
    const next = jest.fn();

    await requireTwoFactorSession(req as RemoteAccessRequest as Request, res as Response, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        authenticated: false,
        requiresTwoFactor: true,
        reason: 'signing_key_missing',
      })
    );
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects unencrypted mutating payloads', async () => {
    const { mockRemoteSessions } = registerMiddlewareDependencies({
      validateSession: jest.fn().mockResolvedValue({
        session: { sessionId: 'session-2' },
      }),
    });

    mockRemoteSessions.sessionHasSigningKey = jest.fn().mockResolvedValue(true);
    mockRemoteSessions.verifyRequestSignature = jest.fn().mockResolvedValue({ valid: true });
    mockRemoteSessions.getEncryptionContext = jest.fn().mockResolvedValue({
      key: Buffer.alloc(32),
      algorithm: 'ECDH-P256',
    });
    mockRemoteSessions.encryptPayloadWithKey = jest.fn().mockReturnValue({
      _aglitEncrypted: true,
      algorithm: 'AES-256-GCM',
      nonce: 'nonce',
      ciphertext: 'ciphertext',
    });
    mockRemoteSessions.isEncryptedEnvelope = jest.fn().mockReturnValue(false);

    const req: Partial<RemoteAccessRequest> & Partial<Request> = {
      remoteUser: { email: 'user@example.com' },
      cookies: {},
      headers: {
        'x-aglit-remote-session': 'session-token',
        'x-aglit-request-nonce': 'nonce',
        'x-aglit-request-signature': 'signature',
      },
      body: { hello: 'world' },
      get: ((name: string) => {
        if (name.toLowerCase() === 'host') {
          return 'app.aglit.ai';
        }
        return undefined;
      }) as Request['get'],
      method: 'POST',
      ip: '127.0.0.1',
    };
    const res = createMockResponse();
    const next = jest.fn();

    await requireTwoFactorSession(req as RemoteAccessRequest as Request, res as Response, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        authenticated: false,
        requiresTwoFactor: true,
        reason: 'encryption_required',
      })
    );
    expect(next).not.toHaveBeenCalled();
  });
});
