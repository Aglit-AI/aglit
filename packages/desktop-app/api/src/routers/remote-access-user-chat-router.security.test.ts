/// <reference types="jest" />
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { RequestHandler } from 'express';

// Note: requireTwoFactorSession reads dependencies from tsyringe container.
import { requireTwoFactorSession } from './remote-access-user-chat-router';

type RemoteClientSession = { sessionId: string };

const mockRemoteSessionService = {
  validateSessionToken: jest.fn(async () => ({
    session: { sessionId: 's1' } as RemoteClientSession,
  })),
  findActiveSessionForDevice: jest.fn(async () => ({ session: null })),
  findSessionBySignature: jest.fn(async () => ({ session: null })),
  sessionHasSigningKey: jest.fn(async () => true),
  verifyRequestSignature: jest.fn(async () => ({ valid: true })),
  verifyUrlSignature: jest.fn(async () => ({ valid: true })),
  getEncryptionContext: jest.fn(async () => ({ key: 'k', algorithm: 'aes-256-gcm' })),
  getServerEncryptionPublicKey: jest.fn(async () => null),
  isEncryptedEnvelope: jest.fn(() => false),
  encryptPayloadWithKey: jest.fn((_key: string, payload: any) => payload),
};

const mockSystemSettingsService = {
  isAnywhereAccessTwoFactorRequired: jest.fn(async () => true),
};

// Prevent heavyweight imports during module init (some transitively pull in undici).
jest.mock('../middleware/remote-api-access-security-middleware.js', () => ({
  userChatSecurity: (_req: any, _res: any, next: any) => next(),
  mcpOAuthSecurity: (_req: any, _res: any, next: any) => next(),
}));

jest.mock('../services/system-settings-service.js', () => ({
  SystemSettingsService: class SystemSettingsService {},
}));

jest.mock('../services/remote/remote-session-service.js', () => ({
  RemoteSessionService: class RemoteSessionService {},
  REMOTE_SESSION_COOKIE: 'aglit_remote_session',
}));

jest.mock('../services/chat/chat-history-service.js', () => ({
  ChatHistoryService: class ChatHistoryService {
    getConversationById = jest.fn(async () => null);
    getRecentConversations = jest.fn(async () => ({ conversations: [], totalCount: 0 }));
  },
}));

jest.mock('../services/agent/agent-management-service.js', () => ({
  AgentManagementService: class AgentManagementService {},
}));

jest.mock('../services/chat/conversation-search-service.js', () => ({
  ConversationSearchService: class ConversationSearchService {},
}));

jest.mock('../services/remote/remote-access-service.js', () => ({
  RemoteAccessService: class RemoteAccessService {},
}));

jest.mock('../services/profile/desktop-app-profile-service.js', () => ({
  DesktopAppProfileService: class DesktopAppProfileService {},
}));

jest.mock('../services/chat/chat-orchestrator-service.js', () => ({
  setActiveSessionsChangeCallback: jest.fn(),
  getActiveProviderInvocations: jest.fn(() => []),
  subscribeToGlobalSessionEvents: jest.fn(),
  unsubscribeFromGlobalSessionEvents: jest.fn(),
}));

jest.mock('./remote-camera-subrouter.js', () => ({ addRemoteCameraRoutes: jest.fn() }));
jest.mock('./voice-subrouter.js', () => ({ addVoiceRoutes: jest.fn() }));
jest.mock('./mimic-subrouter.js', () => ({ addMimicRoutes: jest.fn() }));

jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn((token: any) => {
      if (token?.name === 'SystemSettingsService' || token === 'SystemSettingsService') {
        return mockSystemSettingsService;
      }
      if (token?.name === 'RemoteSessionService' || token === 'RemoteSessionService') {
        return mockRemoteSessionService;
      }
      // Other services used by router setup are irrelevant for this middleware test.
      return {};
    }),
  },
  injectable: () => (target: any) => target,
  singleton: () => (target: any) => target,
  inject: () => () => {},
  delay: (factory: any) => factory,
}));

// Avoid cookie side-effects in tests.
jest.mock('./remote-access-chat-page-service', () => ({
  RemoteAccessChatPageService: { setRemoteSessionCookie: jest.fn() },
}));

const invoke = async (handler: RequestHandler, req: any) => {
  const res: any = {
    statusCode: 200,
    headers: new Map<string, string>(),
    setHeader: jest.fn((k: string, v: string) => res.headers.set(k, v)),
    getHeader: jest.fn((k: string) => res.headers.get(k)),
    status: jest.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    json: jest.fn((payload: any) => {
      res.body = payload;
      return res;
    }),
  };
  const next = jest.fn();
  await (handler as any)(req, res, next);
  return { res, next };
};

describe('requireTwoFactorSession (security)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSystemSettingsService.isAnywhereAccessTwoFactorRequired.mockResolvedValue(true);
    mockRemoteSessionService.validateSessionToken.mockResolvedValue({
      session: { sessionId: 's1' },
    });
    mockRemoteSessionService.sessionHasSigningKey.mockResolvedValue(true);
    mockRemoteSessionService.verifyRequestSignature.mockResolvedValue({ valid: true });
    mockRemoteSessionService.isEncryptedEnvelope.mockReturnValue(false);
  });

  it('rejects when remoteUser email is missing', async () => {
    const { res, next } = await invoke(requireTwoFactorSession, {
      method: 'GET',
      path: '/chats/active',
      originalUrl: '/chats/active',
      remoteUser: null,
      get: () => undefined,
      headers: {},
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body?.reason).toBe('challenge_required');
  });

  it('rejects when signing key is missing', async () => {
    mockRemoteSessionService.sessionHasSigningKey.mockResolvedValue(false);
    const { res, next } = await invoke(requireTwoFactorSession, {
      method: 'GET',
      path: '/chats/active',
      originalUrl: '/chats/active',
      remoteUser: { email: 'user@example.com' },
      body: {},
      get: (name: string) =>
        name.toLowerCase() === 'x-aglit-remote-session' ? 'remote' : undefined,
      query: {},
      headers: { 'x-aglit-remote-session': 'remote' },
      ip: '1.2.3.4',
      socket: { remoteAddress: '1.2.3.4' },
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body?.reason).toBe('signing_key_missing');
  });

  it('rejects when request signature is missing', async () => {
    const { res, next } = await invoke(requireTwoFactorSession, {
      method: 'GET',
      path: '/chats/active',
      originalUrl: '/chats/active',
      remoteUser: { email: 'user@example.com' },
      body: {},
      get: (name: string) =>
        name.toLowerCase() === 'x-aglit-remote-session' ? 'remote' : undefined,
      query: {},
      headers: { 'x-aglit-remote-session': 'remote' },
      ip: '1.2.3.4',
      socket: { remoteAddress: '1.2.3.4' },
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body?.reason).toBe('signature_required');
  });

  it('requires E2E encrypted payloads for non-safe methods', async () => {
    const { res, next } = await invoke(requireTwoFactorSession, {
      method: 'POST',
      path: '/chats/stream',
      originalUrl: '/chats/stream',
      remoteUser: { email: 'user@example.com' },
      body: { not: 'encrypted' },
      get: (name: string) => {
        const key = name.toLowerCase();
        if (key === 'x-aglit-remote-session') return 'remote';
        if (key === 'x-aglit-request-nonce') return 'nonce';
        if (key === 'x-aglit-request-signature') return 'sig';
        return undefined;
      },
      query: {},
      headers: {
        'x-aglit-remote-session': 'remote',
        'x-aglit-request-nonce': 'nonce',
        'x-aglit-request-signature': 'sig',
      },
      ip: '1.2.3.4',
      socket: { remoteAddress: '1.2.3.4' },
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.body?.reason).toBe('encryption_required');
  });
});
