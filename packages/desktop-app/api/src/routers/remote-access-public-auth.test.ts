/// <reference types="jest" />
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import express from 'express';

jest.mock('mime', () => ({
  define: () => undefined,
  getType: (type: string) => {
    if (!type) {
      return 'application/octet-stream';
    }
    if (type.includes('/')) {
      return type;
    }
    if (type === 'json') {
      return 'application/json';
    }
    if (type === 'form' || type === 'urlencoded' || type === 'form-data') {
      return 'application/x-www-form-urlencoded';
    }
    return 'application/octet-stream';
  },
  getExtension: () => null,
}));

const request = require('supertest') as any;

const streamWeb = require('node:stream/web') as {
  ReadableStream?: typeof globalThis.ReadableStream;
  WritableStream?: typeof globalThis.WritableStream;
  TransformStream?: typeof globalThis.TransformStream;
};
const workerThreads = require('node:worker_threads') as {
  MessagePort?: typeof globalThis.MessagePort;
  MessageChannel?: typeof globalThis.MessageChannel;
};
if (typeof globalThis.ReadableStream === 'undefined' && streamWeb.ReadableStream) {
  (globalThis as any).ReadableStream = streamWeb.ReadableStream;
}
if (typeof globalThis.WritableStream === 'undefined' && streamWeb.WritableStream) {
  (globalThis as any).WritableStream = streamWeb.WritableStream;
}
if (typeof globalThis.TransformStream === 'undefined' && streamWeb.TransformStream) {
  (globalThis as any).TransformStream = streamWeb.TransformStream;
}
if (typeof globalThis.MessagePort === 'undefined' && workerThreads.MessagePort) {
  (globalThis as any).MessagePort = workerThreads.MessagePort;
}
if (typeof globalThis.MessageChannel === 'undefined' && workerThreads.MessageChannel) {
  (globalThis as any).MessageChannel = workerThreads.MessageChannel;
}

const mockRemoteAccessService: any = {
  createPublicChatEmailSession: jest.fn(() => ({
    sessionId: 'public-email-session-1',
    expiresAt: Date.parse('2099-01-01T00:00:00.000Z'),
  })),
  consumePublicChatLoginLink: jest.fn(() => null),
  createPublicChatSession: jest.fn(() => ({
    sessionId: 'public-api-key-session-1',
    expiresAt: Date.parse('2099-01-01T00:00:00.000Z'),
    cryptoEnabled: false,
    keyHint: 'hint-1',
  })),
  createPublicChatSessionOwner: jest.fn(() => 'owner-token-1'),
  resolvePublicChatSessionAgentId: jest.fn(() => null),
  validatePublicChatSession: jest.fn(() => null),
  validatePublicChatSessionByWorkspaceId: jest.fn(() => null),
  revokePublicChatSession: jest.fn(),
};
const mockTaskEmailRelayService = {
  validateAuditRefreshToken: jest.fn(() => null),
};
const mockRemoteSessionService = {
  validateSessionToken: jest.fn(async () => ({ session: null })),
  validateSessionTokenByToken: jest.fn(async () => ({ session: null })),
  findActiveSessionForDevice: jest.fn(async () => ({ session: null })),
  rotateSessionToken: jest.fn(async () => 'remote-session-token-rotated'),
  computeDeviceFingerprint: jest.fn(() => 'device-fingerprint-1'),
  createSessionForAuthenticatedDevice: jest.fn(async () => ({
    success: true,
    session: {
      sessionId: 'remote-session-1',
      signingPublicKey: 'signing-public-key-1',
      encryptionPublicKey: 'client-encryption-public-key-1',
      encryptionServerPublicKey: 'server-encryption-public-key-1',
    },
    sessionToken: 'remote-session-token-1',
    serverEncryptionPublicKey: 'server-encryption-public-key-1',
    signingKeyRegistered: true,
    encryptionKeyRegistered: true,
  })),
  ensurePendingChallenge: jest.fn(async () => ({
    challengeId: 'challenge-1',
    expiresAt: '2099-01-01T00:00:00.000Z',
  })),
};
const mockSystemSettingsService = {
  isAnywhereAccessTwoFactorRequired: jest.fn(async () => false),
};
const mockPublicApiInvoke: any = jest.fn(async () => ({ ok: true }));
const mockValidateAgentOrAglitApiKey: any = jest.fn(async () => ({
  valid: true,
  aglitAccess: null,
}));
const mockChatHistoryService = {
  getConversationById: jest.fn(async () => ({ id: 'session-123' })),
};
const mockAgentManagementService = {
  executeAgentTool: jest.fn((req: express.Request, res: express.Response) => {
    res.status(200).json({
      success: true,
      agentId: req.params.agentId,
      body: req.body,
    });
  }),
};
const mockRenderChatPage = jest.fn(async ({ res }: { res: express.Response }) => {
  res.status(200).send('rendered');
});

const mockLoadChatResources: any = jest.fn(async () => ({
  chatConfig: {
    authMode: 'email',
    allowedEmailPatterns: ['*@aglit.ai'],
  },
  fullAgentConfig: null,
}));
const mockSetPublicChatSessionCookie = jest.fn();
const mockSetRemoteSessionCookie = jest.fn();
const mockResolveAglitReferenceAccessByReferenceId: any = jest.fn(async () => null);
const mockGetManagedWorkspaceAgent: any = jest.fn(async () => null);

jest.mock('../services/workspace/workspace-service', () => ({
  getManagedWorkspaceAgent: mockGetManagedWorkspaceAgent,
  resolveManagedWorkspacePrimaryAgentId: jest.fn(async () => null),
}));

jest.mock('../middleware/remote-api-access-security-middleware.js', () => ({
  remoteAccessSecurity: (req: any, _res: any, next: any) => {
    req.agentId = 'agent-email-auth';
    req.agent = { id: 'agent-email-auth', name: 'Email Auth Agent' };
    next();
  },
}));

jest.mock('../services/core/datadog-metrics.js', () => ({
  getDatadogMetricsClient: () => ({
    enabled: false,
    send: jest.fn(),
  }),
}));

jest.mock('../config/remote-config.js', () => ({
  getRemoteInfraConfig: () => ({
    managementApiUrl: 'https://console.aglit.ai/api',
    features: { publicChatEnabled: true },
  }),
  getManagementApiBaseUrl: () => 'https://console.aglit.ai/api',
  getAgentStoreBaseUrl: () => 'https://store.aglit.ai',
  getAppBaseUrl: () => 'https://console.aglit.ai',
}));

jest.mock('./remote-access-assets-server', () => ({
  RemoteAccessAssetsServer: {
    loadChatResources: mockLoadChatResources,
    setPublicChatSessionCookie: mockSetPublicChatSessionCookie,
    setRemoteSessionCookie: mockSetRemoteSessionCookie,
    clearPublicChatSessionCookie: jest.fn(),
    renderChatPage: mockRenderChatPage,
  },
}));

jest.mock('./remote-camera-subrouter.js', () => ({ addRemoteCameraRoutes: jest.fn() }));
jest.mock('./remote-desktop-webrtc-subrouter', () => ({ addRemoteDesktopWebRtcRoutes: jest.fn() }));
jest.mock('./voice-subrouter.js', () => ({ addVoiceRoutes: jest.fn() }));
jest.mock('./mimic-subrouter.js', () => ({ addMimicRoutes: jest.fn() }));

jest.mock('../services/package/aglit-reference-api-key-service.js', () => ({
  validateAgentOrAglitApiKey: mockValidateAgentOrAglitApiKey,
  resolveAglitReferenceAccessByReferenceId: mockResolveAglitReferenceAccessByReferenceId,
}));

jest.mock('../utils/public-api-client.js', () => ({
  createDesktopPublicApiClient: () => ({
    invoke: mockPublicApiInvoke,
  }),
}));

jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn((token: any) => {
      if (token?.name === 'RemoteAccessService' || token === 'RemoteAccessService') {
        return mockRemoteAccessService;
      }
      if (token?.name === 'TaskEmailRelayService' || token === 'TaskEmailRelayService') {
        return mockTaskEmailRelayService;
      }
      if (token?.name === 'RemoteSessionService' || token === 'RemoteSessionService') {
        return mockRemoteSessionService;
      }
      if (token?.name === 'SystemSettingsService' || token === 'SystemSettingsService') {
        return mockSystemSettingsService;
      }
      if (token?.name === 'ChatHistoryService' || token === 'ChatHistoryService') {
        return mockChatHistoryService;
      }
      if (token?.name === 'AgentManagementService' || token === 'AgentManagementService') {
        return mockAgentManagementService;
      }
      return {};
    }),
    isRegistered: jest.fn(() => false),
    register: jest.fn(),
    registerSingleton: jest.fn(),
    resolveAll: jest.fn(() => []),
  },
  injectable: () => (target: any) => target,
  singleton: () => (target: any) => target,
  inject: () => () => {},
  delay: (factory: any) => factory,
}));

jest.mock('./chats-router', () => ({
  createChatsRouter: () => {
    const router = require('express').Router();
    router.get('/active', (req: any, res: any) => {
      res.json({ scope: req.authorizedSessionEventScope, agentId: req.agentId });
    });
    return router;
  },
}));

import { createRemoteAccessRouter } from './remote-access-router';

describe('remote active chat routing', () => {
  it('preserves authorized event scope and resolves active before the session route', async () => {
    const app = express();
    const scope = { userEmail: 'owner@example.com', workspaceId: 'workspace-1' };
    app.use((req: any, _res, next) => {
      req.authorizedSessionEventScope = scope;
      next();
    });
    app.use('/api', createRemoteAccessRouter().apiRouter);
    const response = await request(app).get('/api/chats/active');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ scope, agentId: 'agent-email-auth' });
  });
});

describe('remote-access-public-auth email login (e2e)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPublicApiInvoke.mockResolvedValue({ ok: true });
    mockValidateAgentOrAglitApiKey.mockResolvedValue({ valid: true, aglitAccess: null });
    mockLoadChatResources.mockResolvedValue({
      chatConfig: {
        authMode: 'email',
        allowedEmailPatterns: ['*@aglit.ai'],
      },
      fullAgentConfig: null,
    });
    mockResolveAglitReferenceAccessByReferenceId.mockResolvedValue(null);
    mockGetManagedWorkspaceAgent.mockResolvedValue(null);
    mockRemoteAccessService.validatePublicChatSession.mockReturnValue(null);
    mockRemoteAccessService.consumePublicChatLoginLink.mockReturnValue(null);
    mockRemoteAccessService.resolvePublicChatSessionAgentId.mockReturnValue(null);
    mockRemoteSessionService.validateSessionToken.mockResolvedValue({ session: null });
    mockRemoteSessionService.validateSessionTokenByToken.mockResolvedValue({ session: null });
    mockRemoteSessionService.findActiveSessionForDevice.mockResolvedValue({ session: null });
    mockRemoteSessionService.rotateSessionToken.mockResolvedValue('remote-session-token-rotated');
    mockRemoteSessionService.computeDeviceFingerprint.mockReturnValue('device-fingerprint-1');
    mockRemoteSessionService.ensurePendingChallenge.mockResolvedValue({
      challengeId: 'challenge-1',
      expiresAt: '2099-01-01T00:00:00.000Z',
    });
    mockSystemSettingsService.isAnywhereAccessTwoFactorRequired.mockResolvedValue(false);
    (mockRemoteSessionService as any).isEncryptedEnvelope = jest.fn((payload: unknown) =>
      Boolean(
        payload &&
        typeof payload === 'object' &&
        (payload as { _aglitEncrypted?: unknown })._aglitEncrypted === true
      )
    );
    (mockRemoteSessionService as any).getEncryptionContext = jest.fn(async () => ({
      key: Buffer.from('0123456789abcdef0123456789abcdef'),
      algorithm: 'ECDH-P256',
    }));
    (mockRemoteSessionService as any).decryptPayloadWithKey = jest.fn(
      (_key: Buffer, payload: any) => payload.decryptedPayload
    );
    (mockRemoteSessionService as any).encryptPayloadWithKey = jest.fn(
      (_key: Buffer, payload: unknown) => ({
        _aglitEncrypted: true,
        algorithm: 'AES-256-GCM',
        nonce: 'nonce',
        ciphertext: 'ciphertext',
        decryptedPayload: payload,
      })
    );
    (mockRemoteSessionService as any).sessionHasSigningKey = jest.fn(async () => false);
    mockRemoteSessionService.createSessionForAuthenticatedDevice.mockResolvedValue({
      success: true,
      session: {
        sessionId: 'remote-session-1',
        signingPublicKey: 'signing-public-key-1',
        encryptionPublicKey: 'client-encryption-public-key-1',
        encryptionServerPublicKey: 'server-encryption-public-key-1',
      },
      sessionToken: 'remote-session-token-1',
      serverEncryptionPublicKey: 'server-encryption-public-key-1',
      signingKeyRegistered: true,
      encryptionKeyRegistered: true,
    });
    mockChatHistoryService.getConversationById.mockResolvedValue({ id: 'session-123' });
    mockRenderChatPage.mockImplementation(async ({ res }: { res: express.Response }) => {
      res.status(200).send('rendered');
    });
    mockAgentManagementService.executeAgentTool.mockImplementation(
      (req: express.Request, res: express.Response) => {
        res.status(200).json({
          success: true,
          agentId: req.params.agentId,
          body: req.body,
        });
      }
    );
  });

  it('delegates email verification request and verify to public api', async () => {
    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessRouter();
    app.use('/api', apiRouter);

    const requestCodeResponse = await request(app).post('/api/auth').send({
      email: 'allen@aglit.ai',
      requestCode: true,
    });

    expect(requestCodeResponse.status).toBe(200);
    expect(requestCodeResponse.body).toEqual(
      expect.objectContaining({
        authMode: 'email',
        requiresEmail: true,
        codeSent: true,
      })
    );

    expect(mockPublicApiInvoke).toHaveBeenCalledTimes(1);
    expect(mockPublicApiInvoke).toHaveBeenNthCalledWith(1, '/auth/email/request-code', {
      email: 'allen@aglit.ai',
    });

    const verifyCodeResponse = await request(app).post('/api/auth').send({
      email: 'allen@aglit.ai',
      code: '654321',
    });

    expect(verifyCodeResponse.status).toBe(201);
    expect(verifyCodeResponse.body).toEqual(
      expect.objectContaining({
        authenticated: true,
        authMode: 'email',
        authenticatedEmail: 'allen@aglit.ai',
      })
    );
    expect(mockPublicApiInvoke).toHaveBeenCalledTimes(2);
    expect(mockPublicApiInvoke).toHaveBeenNthCalledWith(2, '/auth/email/verify-code', {
      email: 'allen@aglit.ai',
      code: '654321',
    });
    expect(mockRemoteAccessService.createPublicChatEmailSession).toHaveBeenCalledWith(
      'agent-email-auth',
      'allen@aglit.ai',
      expect.objectContaining({ aglitAccess: null })
    );
    expect(mockSetPublicChatSessionCookie).toHaveBeenCalled();
  });

  it('falls back to workspace email auth when the public workspace link has no API key', async () => {
    mockLoadChatResources.mockResolvedValue({
      chatConfig: {
        authMode: 'api_key',
        allowedEmailPatterns: [],
      },
      fullAgentConfig: null,
    });
    mockResolveAglitReferenceAccessByReferenceId.mockResolvedValue({
      workspaceId: 'ws_workspace_1',
      slug: 'anthropic',
      companyId: 'anthropic.com',
      remoteAccessAllowedEmailPatterns: ['*@anthropic.com'],
    });

    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessRouter();
    app.use('/api', apiRouter);

    const authCheckResponse = await request(app)
      .get('/api/auth?workspaceId=ws_workspace_1')
      .set('Host', 'console.aglit.ai');

    expect(authCheckResponse.status).toBe(401);
    expect(authCheckResponse.body).toEqual(
      expect.objectContaining({
        authMode: 'email',
        error: 'Authentication required',
        requiresApiKey: false,
        requiresEmail: true,
        success: false,
      })
    );

    const requestCodeResponse = await request(app)
      .post('/api/auth?workspaceId=ws_workspace_1')
      .set('Host', 'console.aglit.ai')
      .send({
        email: 'person@anthropic.com',
        requestCode: true,
      });

    expect(requestCodeResponse.status).toBe(200);
    expect(requestCodeResponse.body).toEqual(
      expect.objectContaining({
        authMode: 'email',
        requiresEmail: true,
        codeSent: true,
      })
    );
    expect(mockPublicApiInvoke).toHaveBeenCalledTimes(1);
    expect(mockPublicApiInvoke).toHaveBeenNthCalledWith(1, '/auth/email/request-code', {
      email: 'person@anthropic.com',
    });
  });

  it('allows allen@aglit.ai to complete workspace email auth even when the workspace pattern is restricted to another company', async () => {
    mockLoadChatResources.mockResolvedValue({
      chatConfig: {
        authMode: 'api_key',
        allowedEmailPatterns: [],
      },
      fullAgentConfig: null,
    });
    mockResolveAglitReferenceAccessByReferenceId.mockResolvedValue({
      workspaceId: 'ws_workspace_1',
      slug: 'openai',
      companyId: 'openai.com',
      remoteAccessAllowedEmailPatterns: ['*@openai.com'],
    });

    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessRouter();
    app.use('/api', apiRouter);

    const requestCodeResponse = await request(app)
      .post('/api/auth?workspaceId=ws_workspace_1')
      .set('Host', 'openai.aglit.ai')
      .send({
        email: 'allen@aglit.ai',
        requestCode: true,
      });

    expect(requestCodeResponse.status).toBe(200);
    expect(requestCodeResponse.body).toEqual(
      expect.objectContaining({
        authMode: 'email',
        requiresEmail: true,
        codeSent: true,
      })
    );

    const verifyCodeResponse = await request(app)
      .post('/api/auth?workspaceId=ws_workspace_1')
      .set('Host', 'openai.aglit.ai')
      .send({
        email: 'allen@aglit.ai',
        code: '654321',
        encryptionPublicKey: 'client-encryption-public-key-1',
        encryptionKeyAlgorithm: 'ECDH-P256',
      });

    expect(verifyCodeResponse.status).toBe(201);
    expect(verifyCodeResponse.body).toEqual(
      expect.objectContaining({
        authenticated: true,
        authMode: 'email',
        authenticatedEmail: 'allen@aglit.ai',
        remoteSessionId: 'remote-session-1',
        sessionToken: 'remote-session-token-1',
        serverEncryptionPublicKey: 'server-encryption-public-key-1',
      })
    );
    expect(mockRemoteSessionService.createSessionForAuthenticatedDevice).toHaveBeenCalledWith(
      expect.objectContaining({
        userEmail: 'allen@aglit.ai',
        encryptionPublicKey: 'client-encryption-public-key-1',
        encryptionKeyAlgorithm: 'ECDH-P256',
      })
    );
  });

  it('mints remote session bootstrap keys for trusted device auth when two-factor is not required', async () => {
    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessRouter();
    app.use('/remote-access/api', apiRouter);

    const response = await request(app)
      .post('/remote-access/api/auth?workspaceId=ws_workspace_1&deviceId=device-managed-1')
      .set('Host', 'device-managed-1-api.aglit.ai')
      .set('X-Aglit-User-Email', 'allen@aglit.ai')
      .set('X-Aglit-Client-Instance', 'client-instance-1')
      .send({
        signingPublicKey: 'client-signing-public-key-1',
        signingKeyAlgorithm: 'ECDSA-P256',
        encryptionPublicKey: 'client-encryption-public-key-1',
        encryptionKeyAlgorithm: 'ECDH-P256',
      });

    expect(response.status).toBe(201);
    expect(response.body).toEqual(
      expect.objectContaining({
        authenticated: true,
        sessionId: 'remote-session-1',
        requiresTwoFactor: false,
        sessionToken: 'remote-session-token-1',
        serverEncryptionPublicKey: 'server-encryption-public-key-1',
        authenticatedEmail: 'allen@aglit.ai',
        deviceId: 'device-managed-1',
      })
    );
    expect(mockRemoteSessionService.createSessionForAuthenticatedDevice).toHaveBeenCalledWith(
      expect.objectContaining({
        userEmail: 'allen@aglit.ai',
        signingPublicKey: 'client-signing-public-key-1',
        encryptionPublicKey: 'client-encryption-public-key-1',
        encryptionKeyAlgorithm: 'ECDH-P256',
      })
    );
  });

  it('preserves the exact session validation reason for encrypted mutations', async () => {
    mockRemoteSessionService.validateSessionTokenByToken.mockResolvedValueOnce({
      session: null,
      reason: 'expired',
    });
    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessRouter();
    app.use('/remote-access/api', apiRouter);

    const response = await request(app)
      .post('/remote-access/api/tools/execute')
      .set('X-Aglit-Remote-Session', 'expired-session-token')
      .send({
        _aglitEncrypted: true,
        algorithm: 'AES-256-GCM',
        nonce: 'nonce',
        ciphertext: 'ciphertext',
      });

    expect(response.status).toBe(401);
    expect(response.body).toEqual(
      expect.objectContaining({
        authenticated: false,
        reason: 'expired',
      })
    );
    expect(mockAgentManagementService.executeAgentTool).not.toHaveBeenCalled();
  });

  it('does not issue a challenge from trusted device auth state when two-factor is not required', async () => {
    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessRouter();
    app.use('/remote-access/api', apiRouter);

    const response = await request(app)
      .get('/remote-access/api/auth?workspaceId=ws_workspace_1&deviceId=device-managed-1')
      .set('Host', 'device-managed-1-api.aglit.ai')
      .set('X-Aglit-User-Email', 'allen@aglit.ai')
      .set('X-Aglit-Client-Instance', 'client-instance-1');

    expect(response.status).toBe(200);
    expect(response.body).toEqual(
      expect.objectContaining({
        authenticated: true,
        requiresApiKey: false,
        requiresEmail: false,
        authMode: 'email',
        authenticatedEmail: 'allen@aglit.ai',
        deviceId: 'device-managed-1',
      })
    );
    expect((mockRemoteSessionService as any).ensurePendingChallenge).not.toHaveBeenCalled();
  });

  it('does not mint remote session bootstrap keys before code verification when two-factor is required', async () => {
    mockSystemSettingsService.isAnywhereAccessTwoFactorRequired.mockResolvedValue(true);

    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessRouter();
    app.use('/remote-access/api', apiRouter);

    const response = await request(app)
      .post('/remote-access/api/auth?workspaceId=ws_workspace_1&deviceId=device-managed-1')
      .set('Host', 'device-managed-1-api.aglit.ai')
      .set('X-Aglit-User-Email', 'allen@aglit.ai')
      .send({
        signingPublicKey: 'client-signing-public-key-1',
        signingKeyAlgorithm: 'ECDSA-P256',
        encryptionPublicKey: 'client-encryption-public-key-1',
        encryptionKeyAlgorithm: 'ECDH-P256',
      });

    expect(response.status).toBe(200);
    expect(response.body).toEqual(
      expect.objectContaining({
        authenticated: false,
        requiresTwoFactor: true,
        reason: 'challenge_required',
      })
    );
    expect(mockRemoteSessionService.createSessionForAuthenticatedDevice).not.toHaveBeenCalled();
  });

  it('keeps workspace auth on email even when the workspace does not declare allowlisted domains', async () => {
    mockLoadChatResources.mockResolvedValue({
      chatConfig: {
        authMode: 'email',
        allowedEmailPatterns: ['*@aglit.ai'],
      },
      fullAgentConfig: null,
    });
    mockResolveAglitReferenceAccessByReferenceId.mockResolvedValue({
      workspaceId: 'ws_workspace_1',
      slug: 'aglit',
      companyId: 'aglit.ai',
      remoteAccessAllowedEmailPatterns: [],
    });

    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessRouter();
    app.use('/api', apiRouter);

    const authCheckResponse = await request(app)
      .get('/api/auth?workspaceId=ws_workspace_1')
      .set('Host', 'console.aglit.ai');

    expect(authCheckResponse.status).toBe(401);
    expect(authCheckResponse.body).toEqual(
      expect.objectContaining({
        authMode: 'email',
        error: 'Authentication required',
        requiresApiKey: false,
        requiresEmail: true,
        success: false,
      })
    );
  });

  it('ignores a provided apiKey and continues workspace email challenge auth', async () => {
    mockLoadChatResources.mockResolvedValue({
      chatConfig: {
        authMode: 'api_key',
        allowedEmailPatterns: [],
      },
      fullAgentConfig: null,
    });
    mockResolveAglitReferenceAccessByReferenceId.mockResolvedValue({
      workspaceId: 'ws_workspace_1',
      slug: 'aglit',
      companyId: 'aglit.ai',
      remoteAccessAllowedEmailPatterns: ['*@aglit.ai'],
    });
    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessRouter();
    app.use('/api', apiRouter);

    const response = await request(app)
      .post('/api/auth?workspaceId=ws_workspace_1')
      .set('Host', 'console.aglit.ai')
      .send({
        apiKey: 'sk_invalid_workspace_key',
        email: 'allen@aglit.ai',
        requestCode: true,
      });

    expect(response.status).toBe(200);
    expect(response.body).toEqual(
      expect.objectContaining({
        authMode: 'email',
        requiresEmail: true,
        codeSent: true,
      })
    );
    expect(mockPublicApiInvoke).toHaveBeenCalledTimes(1);
    expect(mockPublicApiInvoke).toHaveBeenCalledWith('/auth/email/request-code', {
      email: 'allen@aglit.ai',
    });
    expect(mockValidateAgentOrAglitApiKey).not.toHaveBeenCalled();
  });

  it('accepts sessionId from the query on auth checks', async () => {
    mockRemoteAccessService.validatePublicChatSession.mockReturnValue({
      authMode: 'email',
      authenticatedEmail: 'allen@aglit.ai',
      expiresAt: '2099-01-01T00:00:00.000Z',
      aglitAccess: null,
    });

    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessRouter();
    app.use('/api', apiRouter);

    const authCheckResponse = await request(app)
      .get('/api/auth?sessionId=public-email-session-1')
      .set('Host', 'console.aglit.ai');

    expect(authCheckResponse.status).toBe(200);
    expect(authCheckResponse.body).toEqual(
      expect.objectContaining({
        authenticated: true,
        authMode: 'email',
        sessionId: 'public-email-session-1',
        authenticatedEmail: 'allen@aglit.ai',
      })
    );
    expect(mockRemoteAccessService.validatePublicChatSession).toHaveBeenCalledWith(
      'agent-email-auth',
      'public-email-session-1'
    );
    expect(mockSetPublicChatSessionCookie).toHaveBeenCalled();
  });

  it.each([true, false])(
    'restores selected chat identity without borrowing the manager profile (profile available: %s)',
    async profileAvailable => {
      mockResolveAglitReferenceAccessByReferenceId.mockResolvedValue({
        workspaceId: 'workspace_1',
        slug: 'aglit',
        companyId: 'aglit.ai',
        remoteAccessAllowedEmailPatterns: ['*@aglit.ai'],
        primaryAssistantAgentId: 'manager-agent',
        primaryAssistantName: 'Mike',
        primaryAssistantShortDescription: 'Manager',
        primaryAssistantExamplePhrases: ['Manage the team'],
      });
      mockGetManagedWorkspaceAgent.mockResolvedValue(
        profileAvailable
          ? {
              id: 'agent-email-auth',
              name: 'Agle',
              shortDescription: 'Software engineer',
              examplePhrases: ['Fix the bug', { phrase: 'Review the code' }, { phrase: '' }],
            }
          : null
      );
      mockRemoteAccessService.consumePublicChatLoginLink.mockReturnValue({
        sessionId: 'session-123',
        authenticatedEmail: 'allen@aglit.ai',
        expiresAt: Date.now() + 60_000,
      });
      const app = express();
      app.use(express.json());
      app.use('/api', createRemoteAccessRouter().apiRouter);
      const response = await request(app)
        .get('/api/auth?workspaceId=workspace_1&sessionId=session-123&loginToken=valid-token')
        .set('Host', 'console.aglit.ai');

      expect(response.status).toBe(200);
      expect(response.body.resolvedAgentId).toBe('agent-email-auth');
      expect(mockGetManagedWorkspaceAgent).toHaveBeenCalledWith(
        expect.anything(),
        'workspace_1',
        'agent-email-auth'
      );
      expect(response.body.resolvedAgentName).toBe(profileAvailable ? 'Agle' : undefined);
      expect(response.body.resolvedAgentShortDescription).toBe(
        profileAvailable ? 'Software engineer' : undefined
      );
      expect(response.body.resolvedAgentExamplePhrases).toEqual(
        profileAvailable ? ['Fix the bug', 'Review the code'] : undefined
      );
    }
  );

  it('restores workspace email auth from a valid one-time login token when the in-memory session is gone', async () => {
    mockResolveAglitReferenceAccessByReferenceId.mockResolvedValue({
      workspaceId: 'workspace_1',
      slug: 'aglit',
      companyId: 'aglit.ai',
      remoteAccessAllowedEmailPatterns: ['*@aglit.ai'],
    });
    mockRemoteAccessService.consumePublicChatLoginLink.mockReturnValue({
      sessionId: 'session-123',
      authenticatedEmail: 'allen@aglit.ai',
      expiresAt: Date.now() + 60_000,
    });

    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessRouter();
    app.use('/api', apiRouter);

    const response = await request(app)
      .get('/api/auth?workspaceId=workspace_1&sessionId=session-123&loginToken=valid-token')
      .set('Host', 'console.aglit.ai');

    expect(response.status).toBe(200);
    expect(response.body).toEqual(
      expect.objectContaining({
        authenticated: true,
        authMode: 'email',
        requiresEmail: false,
        sessionId: 'public-email-session-1',
        authenticatedEmail: 'allen@aglit.ai',
      })
    );
    expect(mockRemoteAccessService.consumePublicChatLoginLink).toHaveBeenCalledWith(
      'agent-email-auth',
      'valid-token',
      'session-123'
    );
    expect(mockRemoteAccessService.createPublicChatEmailSession).toHaveBeenCalledWith(
      'agent-email-auth',
      'allen@aglit.ai',
      expect.objectContaining({
        ttlMs: expect.any(Number),
      })
    );
  });

  it('renders the public chat page from the same shared auth state used by the auth endpoint', async () => {
    mockLoadChatResources.mockResolvedValue({
      chatConfig: {
        authMode: 'email',
        allowedEmailPatterns: ['*@aglit.ai'],
      },
      fullAgentConfig: null,
    });
    mockResolveAglitReferenceAccessByReferenceId.mockResolvedValue({
      workspaceId: 'workspace_1',
      slug: 'aglit-workspace',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
      remoteAccessAllowedEmailPatterns: [],
    });
    mockValidateAgentOrAglitApiKey.mockResolvedValue({
      valid: true,
      aglitAccess: {
        workspaceId: 'workspace_1',
        slug: 'aglit-workspace',
        companyId: 'aglit.ai',
        companyName: 'Aglit AI',
        remoteAccessAllowedEmailPatterns: [],
      },
    });

    const app = express();
    const { staticRouter } = createRemoteAccessRouter();
    app.use('/', staticRouter);

    const response = await request(app)
      .get('/workspace_1?apiKey=sk_workspace_key')
      .set('Host', 'console.aglit.ai');

    expect(response.status).toBe(200);
    expect(response.text).toBe('rendered');
    expect(mockRenderChatPage).toHaveBeenCalledTimes(1);
  });
});
