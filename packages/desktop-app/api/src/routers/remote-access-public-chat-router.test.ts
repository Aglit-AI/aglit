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
    expiresAt: '2099-01-01T00:00:00.000Z',
  })),
};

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
    renderChatPage: jest.fn(),
  },
}));

jest.mock('./remote-camera-subrouter.js', () => ({ addRemoteCameraRoutes: jest.fn() }));
jest.mock('./remote-desktop-webrtc-subrouter.js', () => ({
  addRemoteDesktopWebRtcRoutes: jest.fn(),
}));
jest.mock('./voice-subrouter.js', () => ({ addVoiceRoutes: jest.fn() }));
jest.mock('./mimic-subrouter.js', () => ({ addMimicRoutes: jest.fn() }));

jest.mock('../services/package/aglit-reference-api-key-service.js', () => ({
  validateAgentOrAglitApiKey: jest.fn(async () => ({ isValid: true, aglitAccess: null })),
  resolveAglitReferenceAccessByReferenceId: (...args: any[]) =>
    mockResolveAglitReferenceAccessByReferenceId(...args),
}));

jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn((token: any) => {
      if (token?.name === 'RemoteAccessService' || token === 'RemoteAccessService') {
        return mockRemoteAccessService;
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

import { createRemoteAccessPublicChatRouters } from './remote-access-public-chat-router';

describe('remote-access-public-chat-router email login (e2e)', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => '',
    } as Response);
    mockResolveAglitReferenceAccessByReferenceId.mockResolvedValue(null);
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('delegates email verification request and verify to public api', async () => {
    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessPublicChatRouters();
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

    expect(global.fetch).toHaveBeenCalledTimes(1);

    const [emailUrl, emailRequestInit] = (global.fetch as jest.Mock).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(emailUrl).toBe('https://app.aglit.ai/auth/email/request-code');
    expect(emailRequestInit.headers).toEqual(
      expect.objectContaining({
        'Content-Type': 'application/json',
        Accept: 'application/json',
      })
    );
    expect(JSON.parse(String(emailRequestInit.body || '{}'))).toEqual({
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
    expect(global.fetch).toHaveBeenCalledTimes(2);
    const [verifyUrl, verifyRequestInit] = (global.fetch as jest.Mock).mock.calls[1] as [
      string,
      RequestInit,
    ];
    expect(verifyUrl).toBe('https://app.aglit.ai/auth/email/verify-code');
    expect(JSON.parse(String(verifyRequestInit.body || '{}'))).toEqual({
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
      workspaceId: 'aglref_workspace_1',
      slug: 'anthropic',
      companyId: 'anthropic.com',
      remoteAccessAllowedEmailPatterns: ['*@anthropic.com'],
    });

    const app = express();
    app.use(express.json());
    const { apiRouter } = createRemoteAccessPublicChatRouters();
    app.use('/api', apiRouter);

    const authCheckResponse = await request(app).get(
      '/api/chats/auth?workspaceId=aglref_workspace_1'
    );

    expect(authCheckResponse.status).toBe(401);
    expect(authCheckResponse.body).toEqual(
      expect.objectContaining({
        authenticated: false,
        authMode: 'email',
        requiresApiKey: false,
        requiresEmail: true,
      })
    );

    const requestCodeResponse = await request(app)
      .post('/api/chats/auth?workspaceId=aglref_workspace_1')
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
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [workspaceEmailUrl, workspaceEmailRequestInit] = (global.fetch as jest.Mock).mock
      .calls[0] as [string, RequestInit];
    expect(workspaceEmailUrl).toBe('https://app.aglit.ai/auth/email/request-code');
    expect(JSON.parse(String(workspaceEmailRequestInit.body || '{}'))).toEqual({
      email: 'person@anthropic.com',
    });
  });
});
