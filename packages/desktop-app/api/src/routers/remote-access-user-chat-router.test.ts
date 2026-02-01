/// <reference types="jest" />
import { createRemoteAccessUserChatRouters } from './remote-access-user-chat-router';

jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn((token: any) => {
      if (token?.name === 'DesktopAppProfileService' || token === 'DesktopAppProfileService') {
        return { listProfiles: jest.fn() };
      }
      if (token?.name === 'RemoteSessionService' || token === 'RemoteSessionService') {
        return { encryptPayloadWithKey: jest.fn((_key: string, payload: any) => payload) };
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
});
