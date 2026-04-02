/// <reference types="jest" />
import { createRemoteAccessUserChatRouters } from './remote-access-user-chat-router';

jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn((token: any) => {
      if (token?.name === 'DesktopAppProfileService' || token === 'DesktopAppProfileService') {
        return { listProfiles: jest.fn() };
      }
      if (token?.name === 'SystemSettingsService' || token === 'SystemSettingsService') {
        return { isAnywhereAccessTwoFactorRequired: jest.fn(async () => false) };
      }
      if (token?.name === 'RemoteSessionService' || token === 'RemoteSessionService') {
        return {
          encryptPayloadWithKey: jest.fn((_key: string, payload: any) => payload),
          computeDeviceFingerprint: jest.fn(() => 'fingerprint-1'),
          createSessionForAuthenticatedDevice: jest.fn(async () => ({
            success: true,
            sessionToken: 'token-1',
            session: {
              sessionId: 'session-1',
              signingPublicKey: 'signing-key',
              encryptionPublicKey: 'enc-key',
              encryptionServerPublicKey: 'server-key',
            },
          })),
        };
      }
      if (token?.name === 'ChatHistoryService' || token === 'ChatHistoryService') {
        return { getConversationById: jest.fn(async () => null) };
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

jest.mock('../middleware/remote-api-access-security-middleware.js', () => ({
  userChatSecurity: (_req: any, _res: any, next: any) => next(),
  mcpOAuthSecurity: (_req: any, _res: any, next: any) => next(),
}));

jest.mock('../services/chat/chat-history-service.js', () => ({
  ChatHistoryService: class {
    getConversationById = jest.fn(async () => null);
    getRecentConversations = jest.fn(async () => ({ conversations: [], totalCount: 0 }));
  },
}));

jest.mock('../services/agent/agent-management-service.js', () => ({
  AgentManagementService: class {},
}));

jest.mock('../services/chat/conversation-search-service.js', () => ({
  ConversationSearchService: class {},
}));

jest.mock('../services/remote/remote-access-service.js', () => ({
  RemoteAccessService: class {},
}));

jest.mock('../services/system-settings-service.js', () => ({
  SystemSettingsService: class {},
}));

jest.mock('../services/remote/remote-session-service.js', () => ({
  REMOTE_SESSION_COOKIE: 'remote_session',
  RemoteSessionService: class {
    encryptPayloadWithKey(_key: string, payload: any) {
      return payload;
    }
  },
}));

jest.mock('../services/chat/chat-orchestrator-service.js', () => ({
  setActiveSessionsChangeCallback: jest.fn(),
  getActiveProviderInvocations: jest.fn(() => []),
  subscribeToGlobalSessionEvents: jest.fn(),
  unsubscribeFromGlobalSessionEvents: jest.fn(),
}));

describe('remote-access-user-chat-router', () => {
  it('registers /chats/active before /chats/:sessionId', () => {
    const { apiRouter } = createRemoteAccessUserChatRouters();
    const routePaths = apiRouter.stack
      .filter((layer: any) => layer?.route?.path)
      .map((layer: any) => layer.route.path);

    const activeIndex = routePaths.indexOf('/chats/active');
    const sessionIndex = routePaths.indexOf('/chats/:sessionId');

    expect(activeIndex).toBeGreaterThan(-1);
    expect(sessionIndex).toBeGreaterThan(-1);
    expect(activeIndex).toBeLessThan(sessionIndex);
  });

  it('supports silent session bootstrap on POST /chats/auth when 2FA is disabled', async () => {
    const { apiRouter } = createRemoteAccessUserChatRouters();
    const routeLayer = apiRouter.stack.find(
      (layer: any) => layer?.route?.path === '/chats/auth' && layer?.route?.methods?.post
    );
    expect(routeLayer).toBeTruthy();

    const handler = routeLayer.route.stack[1].handle;
    const req: any = {
      body: {
        deviceLabel: 'My iPhone',
        clientInstanceId: 'client-1',
        signingPublicKey: 'public-signing-key',
        signingKeyAlgorithm: 'Ed25519',
        encryptionPublicKey: 'public-encryption-key',
      },
      get: (name: string) => {
        if (name === 'Host') return 'localhost:49218';
        if (name === 'user-agent') return 'jest';
        return undefined;
      },
      remoteUser: { email: 'user@example.com' },
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' },
    };
    const res: any = {
      statusCode: 200,
      headers: new Map<string, string>(),
      setHeader(name: string, value: string) {
        this.headers.set(name, value);
      },
      getHeader(name: string) {
        return this.headers.get(name);
      },
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: any) {
        this.body = payload;
        return this;
      },
    };

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      authenticated: true,
      requiresTwoFactor: false,
      sessionId: 'session-1',
      sessionToken: 'token-1',
      serverEncryptionPublicKey: 'server-key',
    });
  });
});
