/// <reference types="jest" />
import express from 'express';
import { beforeAll, beforeEach, afterAll, describe, expect, it, jest } from '@jest/globals';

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

const mockRemoteAccessService = {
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
  revokePublicChatSession: jest.fn(),
};
const mockTaskEmailRelayService = {
  validateAuditRefreshToken: jest.fn(() => null),
};
const mockPublicApiInvoke = jest.fn(async () => ({ ok: true }));
const mockValidateAgentOrAglitApiKey = jest.fn(async () => ({ valid: true, aglitAccess: null }));
const mockChatHistoryService = {
  getConversationById: jest.fn(async () => ({ id: 'session-123' })),
};
const mockRenderChatPage = jest.fn(async ({ res }: { res: express.Response }) => {
  res.status(200).send('rendered');
});

const mockLoadChatResources = jest.fn(async () => ({
  chatConfig: {
    authMode: 'email',
    allowedEmailPatterns: ['*@aglit.ai'],
  },
  fullAgentConfig: null,
}));
const mockSetPublicChatSessionCookie = jest.fn();
const mockResolveAglitReferenceAccessByReferenceId = jest.fn(async () => null);

jest.mock('../middleware/remote-api-access-security-middleware.js', () => ({
  remoteChatSecurity: (req: any, _res: any, next: any) => {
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
    managementApiUrl: 'https://app.aglit.ai/api',
    features: { publicChatEnabled: true },
  }),
}));

jest.mock('./remote-access-chat-page-service', () => ({
  RemoteAccessChatPageService: {
    loadChatResources: (...args: any[]) => mockLoadChatResources(...args),
    setPublicChatSessionCookie: (...args: any[]) => mockSetPublicChatSessionCookie(...args),
    clearPublicChatSessionCookie: jest.fn(),
    renderChatPage: (...args: any[]) => mockRenderChatPage(...args),
  },
}));

jest.mock('./remote-camera-subrouter.js', () => ({ addRemoteCameraRoutes: jest.fn() }));
jest.mock('./remote-desktop-webrtc-subrouter.js', () => ({
  addRemoteDesktopWebRtcRoutes: jest.fn(),
}));
jest.mock('./voice-subrouter.js', () => ({ addVoiceRoutes: jest.fn() }));
jest.mock('./mimic-subrouter.js', () => ({ addMimicRoutes: jest.fn() }));

jest.mock('../services/package/aglit-reference-api-key-service.js', () => ({
  validateAgentOrAglitApiKey: (...args: any[]) => mockValidateAgentOrAglitApiKey(...args),
  resolveAglitReferenceAccessByReferenceId: (...args: any[]) =>
    mockResolveAglitReferenceAccessByReferenceId(...args),
}));

jest.mock('../utils/public-api-client.js', () => ({
  createDesktopPublicApiClient: () => ({
    invoke: (...args: any[]) => mockPublicApiInvoke(...args),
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
      if (token?.name === 'ChatHistoryService' || token === 'ChatHistoryService') {
        return mockChatHistoryService;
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

import { createRemoteAccessScopedChatRouters } from './remote-access-scoped-chat-router';

describe('remote-access-public-chat-router email login (e2e)', () => {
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
    mockRemoteAccessService.validatePublicChatSession.mockReturnValue(null);
    mockRemoteAccessService.consumePublicChatLoginLink.mockReturnValue(null);
    mockRemoteAccessService.resolvePublicChatSessionAgentId.mockReturnValue(null);
    mockChatHistoryService.getConversationById.mockResolvedValue({ id: 'session-123' });
    mockRenderChatPage.mockImplementation(async ({ res }: { res: express.Response }) => {
      res.status(200).send('rendered');
    });
  });

  it('delegates email verification request and verify to public api', async () => {
    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessScopedChatRouters({ scope: 'public' });
    app.use('/api', apiRouter);

    const requestCodeResponse = await request(app).post('/api/chats/auth').send({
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

    const verifyCodeResponse = await request(app).post('/api/chats/auth').send({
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
      { aglitAccess: null }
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
    const { apiRouter } = createRemoteAccessScopedChatRouters({ scope: 'public' });
    app.use('/api', apiRouter);

    const authCheckResponse = await request(app)
      .get('/api/chats/auth?workspaceId=ws_workspace_1')
      .set('Host', 'app.aglit.ai');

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
      .post('/api/chats/auth?workspaceId=ws_workspace_1')
      .set('Host', 'app.aglit.ai')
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
    const { apiRouter } = createRemoteAccessScopedChatRouters({ scope: 'public' });
    app.use('/api', apiRouter);

    const requestCodeResponse = await request(app)
      .post('/api/chats/auth?workspaceId=ws_workspace_1')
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
      .post('/api/chats/auth?workspaceId=ws_workspace_1')
      .set('Host', 'openai.aglit.ai')
      .send({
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
    expect(mockRemoteAccessService.createPublicChatEmailSession).toHaveBeenCalledWith(
      'agent-email-auth',
      'allen@aglit.ai',
      expect.objectContaining({
        aglitAccess: expect.objectContaining({
          workspaceId: 'ws_workspace_1',
          companyId: 'openai.com',
        }),
      })
    );
  });

  it('accepts a query apiKey for workspace auth even when workspace email patterns are configured', async () => {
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
    const { apiRouter } = createRemoteAccessScopedChatRouters({ scope: 'public' });
    app.use('/api', apiRouter);

    const authCheckResponse = await request(app)
      .get('/api/chats/auth?workspaceId=ws_workspace_1&apiKey=sk_workspace_key')
      .set('Host', 'app.aglit.ai');

    expect(authCheckResponse.status).toBe(200);
    expect(authCheckResponse.body).toEqual(
      expect.objectContaining({
        authenticated: true,
        authMode: 'api_key',
        requiresApiKey: true,
        requiresEmail: false,
      })
    );
  });

  it('keeps workspace auth on api_key when the workspace does not allow email even if the agent chat config does', async () => {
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
    const { apiRouter } = createRemoteAccessScopedChatRouters({ scope: 'public' });
    app.use('/api', apiRouter);

    const authCheckResponse = await request(app)
      .get('/api/chats/auth?workspaceId=ws_workspace_1')
      .set('Host', 'app.aglit.ai');

    expect(authCheckResponse.status).toBe(401);
    expect(authCheckResponse.body).toEqual(
      expect.objectContaining({
        authMode: 'api_key',
        error: 'Authentication required',
        requiresApiKey: true,
        success: false,
      })
    );
  });

  it('rejects an invalid workspace API key even when workspace email auth is allowed', async () => {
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
    mockValidateAgentOrAglitApiKey.mockResolvedValue({ valid: false, aglitAccess: null });

    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessScopedChatRouters({ scope: 'public' });
    app.use('/api', apiRouter);

    const response = await request(app)
      .post('/api/chats/auth?workspaceId=ws_workspace_1')
      .set('Host', 'app.aglit.ai')
      .send({
        apiKey: 'sk_invalid_workspace_key',
        email: 'allen@aglit.ai',
        requestCode: true,
      });

    expect(response.status).toBe(401);
    expect(response.body).toEqual(
      expect.objectContaining({
        error: 'invalid_api_key',
        authMode: 'api_key',
        requiresApiKey: true,
        requiresEmail: false,
      })
    );
    expect(mockPublicApiInvoke).not.toHaveBeenCalled();
    expect(mockValidateAgentOrAglitApiKey).toHaveBeenCalled();
  });

  it('accepts publicChatSessionId from the query on workspace auth checks', async () => {
    mockRemoteAccessService.validatePublicChatSession.mockReturnValue({
      authMode: 'email',
      authenticatedEmail: 'allen@aglit.ai',
      expiresAt: '2099-01-01T00:00:00.000Z',
      aglitAccess: null,
    });

    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessScopedChatRouters({ scope: 'public' });
    app.use('/api', apiRouter);

    const authCheckResponse = await request(app)
      .get('/api/chats/auth?publicChatSessionId=public-email-session-1')
      .set('Host', 'app.aglit.ai');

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

  it('restores workspace email auth from a valid one-time login token when the in-memory session is gone', async () => {
    mockResolveAglitReferenceAccessByReferenceId.mockResolvedValue({
      workspaceId: 'aglref_workspace_1',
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
    const { apiRouter } = createRemoteAccessScopedChatRouters({ scope: 'public' });
    app.use('/api', apiRouter);

    const response = await request(app)
      .get(
        '/api/chats/auth?workspaceId=aglref_workspace_1&sessionId=session-123&loginToken=valid-token'
      )
      .set('Host', 'app.aglit.ai');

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
      workspaceId: 'aglref_workspace_1',
      slug: 'aglit-workspace',
      companyId: 'aglit.ai',
      companyName: 'Aglit AI',
      remoteAccessAllowedEmailPatterns: [],
    });
    mockValidateAgentOrAglitApiKey.mockResolvedValue({
      valid: true,
      aglitAccess: {
        workspaceId: 'aglref_workspace_1',
        slug: 'aglit-workspace',
        companyId: 'aglit.ai',
        companyName: 'Aglit AI',
        remoteAccessAllowedEmailPatterns: [],
      },
    });

    const app = express();
    const { staticRouter } = createRemoteAccessScopedChatRouters({ scope: 'public' });
    app.use('/', staticRouter);

    const response = await request(app)
      .get('/aglref_workspace_1?apiKey=sk_workspace_key')
      .set('Host', 'app.aglit.ai');

    expect(response.status).toBe(200);
    expect(response.text).toBe('rendered');
    expect(mockRenderChatPage).toHaveBeenCalledWith(
      expect.objectContaining({
        aglitAccess: expect.objectContaining({
          workspaceId: 'aglref_workspace_1',
          companyName: 'Aglit AI',
          remoteAccessAllowedEmailPatterns: [],
        }),
      })
    );
  });
});
