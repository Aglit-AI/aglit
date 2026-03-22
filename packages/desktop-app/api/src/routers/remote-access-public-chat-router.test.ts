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
  createPublicChatEmailChallenge: jest.fn(() => ({
    code: '654321',
    expiresAt: '2099-01-01T00:00:00.000Z',
  })),
  verifyPublicChatEmailChallenge: jest.fn(() => true),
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
const mockGetAccessTokenAndRefreshIfExpired = jest.fn(async () => 'owner-access-token');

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
}));

jest.mock('./user-oauth-router.js', () => ({
  UserOAuthRouter: {
    getAccessTokenAndRefreshIfExpired: (...args: any[]) =>
      mockGetAccessTokenAndRefreshIfExpired(...args),
  },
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
  const decodeBase64UrlUtf8 = (value: string): string => {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const paddingLength = (4 - (normalized.length % 4)) % 4;
    return Buffer.from(`${normalized}${'='.repeat(paddingLength)}`, 'base64').toString('utf8');
  };

  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => '',
    } as Response);
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('requests an email verification code with branded template and verifies the code', async () => {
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

    expect(mockRemoteAccessService.createPublicChatEmailChallenge).toHaveBeenCalledWith(
      'agent-email-auth',
      'allen@aglit.ai'
    );
    expect(global.fetch).toHaveBeenCalledTimes(1);

    const [emailUrl, emailRequestInit] = (global.fetch as jest.Mock).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(emailUrl).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    expect(emailRequestInit.headers).toEqual(
      expect.objectContaining({
        'Content-Type': 'application/json',
        Authorization: 'Bearer owner-access-token',
      })
    );
    const payload = JSON.parse(String(emailRequestInit.body || '{}')) as { raw?: string };
    expect(typeof payload.raw).toBe('string');
    const rawMime = decodeBase64UrlUtf8(payload.raw || '');
    expect(rawMime).toContain('To: allen@aglit.ai');
    expect(rawMime).toContain('Subject: Your Aglit AI sign in code');
    expect(rawMime).toContain('Aglit AI sign in code: 654321');
    expect(rawMime).toContain('logo-icon.png');
    expect(rawMime).toContain('Your sign in code');
    expect(rawMime).toContain('Expires in 5 minutes');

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
    expect(mockRemoteAccessService.verifyPublicChatEmailChallenge).toHaveBeenCalledWith(
      'agent-email-auth',
      'allen@aglit.ai',
      '654321'
    );
    expect(mockRemoteAccessService.createPublicChatEmailSession).toHaveBeenCalledWith(
      'agent-email-auth',
      'allen@aglit.ai'
    );
    expect(mockSetPublicChatSessionCookie).toHaveBeenCalled();
  });
});
