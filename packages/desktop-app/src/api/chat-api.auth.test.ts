import { jest } from '@jest/globals';

jest.mock('../config/api', () => ({
  getApiBaseUrl: () => 'https://example.com',
  getPublicChatApiKey: () => null,
  getPublicChatAuthSessionId: () => null,
  getPublicChatSessionOwnerToken: () => null,
  getRemoteSessionClientId: () => 'test-client-id',
  getRemoteSessionId: () => null,
  getRemoteSessionToken: () => null,
  getRemoteUserAuthHeaders: () => ({}),
  isRemoteUserChat: () => false,
  setPublicChatAuthSessionId: jest.fn(),
  setPublicChatSessionOwnerToken: jest.fn(),
}));

jest.mock('../utils/symmetricCrypto', () => ({
  decryptBody: jest.fn(),
  encryptBody: jest.fn(),
  getSigningHeaders: jest.fn().mockResolvedValue(null),
  hasCryptoKey: jest.fn().mockResolvedValue(false),
  isEncryptedPayload: jest.fn().mockReturnValue(false),
  storeApiKey: jest.fn(),
}));

import { ChatAPI } from './chat-api';
import { setPublicChatAuthSessionId } from '../config/api';
import { storeApiKey } from '../utils/symmetricCrypto';

type MockResponseOptions = {
  status: number;
  body: any;
  contentType?: string;
  statusText?: string;
};

const createMockResponse = (options: MockResponseOptions) => {
  const contentType = options.contentType ?? 'application/json; charset=utf-8';
  const bodyText = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);

  return {
    ok: options.status >= 200 && options.status < 300,
    status: options.status,
    statusText: options.statusText ?? '',
    headers: {
      get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null),
    },
    text: async () => bodyText,
  } as any;
};

describe('ChatAPI.checkAuth', () => {
  beforeEach(() => {
    (window as any).__API_BASE_URL__ = 'https://example.com';
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ = 'test-token';
  });

  test('public-remote: maps 401 to requiresApiKey=true', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 401,
        statusText: 'Unauthorized',
        body: { authenticated: false, requiresApiKey: true },
      })
    );

    const api = new ChatAPI({ context: 'public-remote', agentId: 'agent-123' });
    await expect(api.checkAuth()).resolves.toEqual({
      authenticated: false,
      requiresApiKey: true,
    });
  });

  test('user-remote: does not treat 401 as API key required', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 401,
        statusText: 'Unauthorized',
        body: { error: 'auth_required', message: 'Sign in required' },
      })
    );

    const api = new ChatAPI({ context: 'user-remote', agentId: 'agent-123' });
    await expect(api.checkAuth()).rejects.toHaveProperty('status', 401);
  });

  test('public-remote: persists auth session id from response', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 200,
        body: { authenticated: true, requiresApiKey: true, sessionId: 'public-session-1' },
      })
    );

    const api = new ChatAPI({ context: 'public-remote', agentId: 'agent-123' });
    await api.checkAuth();
    expect(setPublicChatAuthSessionId).toHaveBeenCalledWith('public-session-1');
  });
});

describe('ChatAPI.authenticateWithApiKey', () => {
  beforeEach(() => {
    (window as any).__API_BASE_URL__ = 'https://example.com';
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ = 'test-token';
    jest.clearAllMocks();
  });

  test('stores API key when crypto is enabled', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 201,
        body: {
          authenticated: true,
          requiresApiKey: true,
          sessionId: 'public-session-2',
          cryptoEnabled: true,
        },
      })
    );

    const api = new ChatAPI({ context: 'public-remote', agentId: 'agent-123' });
    await api.authenticateWithApiKey('sk_test_123');

    expect(setPublicChatAuthSessionId).toHaveBeenCalledWith('public-session-2');
    expect(storeApiKey).toHaveBeenCalledWith('public-session-2', 'sk_test_123');
  });
});

describe('ChatAPI.initSession', () => {
  beforeEach(() => {
    (window as any).__API_BASE_URL__ = 'https://example.com';
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ = 'test-token';
    window.history.replaceState({}, '', '/');
    jest.clearAllMocks();
  });

  test('public-remote: does not append agentId query param', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 200,
        body: { success: true, sessionId: 'public-init-1' },
      })
    );

    const api = new ChatAPI({ context: 'public-remote', agentId: 'root-agent' });
    await api.initSession({ agentId: 'root-agent' });

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/remote-access/public/api/chats/init');
    expect(String(url)).not.toContain('agentId=');
  });

  test('public-remote: appends workspaceId query param from URL context', async () => {
    window.history.replaceState({}, '', '/remote-access/public?workspaceId=aglref_demo_123');
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 200,
        body: { success: true, sessionId: 'public-init-2' },
      })
    );

    const api = new ChatAPI({ context: 'public-remote', agentId: 'root-agent' });
    await api.initSession({ agentId: 'root-agent' });

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/remote-access/public/api/chats/init');
    expect(String(url)).toContain('workspaceId=aglref_demo_123');
    expect(String(url)).not.toContain('agentId=');
  });

  test('desktop: keeps agentId query param', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 200,
        body: { success: true, sessionId: 'desktop-init-1' },
      })
    );

    const api = new ChatAPI({ context: 'desktop', agentId: 'root-agent' });
    await api.initSession({ agentId: 'root-agent' });

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/chats/init?agentId=root-agent');
  });
});

describe('ChatAPI stream URL routing', () => {
  beforeEach(() => {
    (window as any).__API_BASE_URL__ = 'https://example.com';
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ = 'test-token';
    (window as any).__REMOTE_CHAT_SCOPE__ = undefined;
    window.history.replaceState({}, '', '/');
  });

  test('workspace-scoped public links can resolve active sessions stream', () => {
    (window as any).__REMOTE_CHAT_SCOPE__ = 'workspace';
    window.history.replaceState({}, '', '/remote-access/public?workspaceId=aglref_demo_123');

    const api = new ChatAPI({ context: 'public-remote', agentId: 'root-agent' });
    const url = api.getActiveSessionsStreamUrl();
    expect(url).toContain('https://example.com/remote-access/workspace/api/chats/active');
    expect(url).toContain('workspaceId=aglref_demo_123');
    expect(url).not.toContain('/remote-access/public/api/');
  });
});
