import { jest } from '@jest/globals';

jest.mock('../config/api', () => ({
  getApiBaseUrl: () => 'https://example.com',
  getPublicRuntimeApiKey: jest.fn(() => 'sk_test_public'),
  getPublicChatAuthSessionId: jest.fn(() => null),
  getPublicChatSessionOwnerToken: () => null,
  getRemoteDeviceId: () => new URLSearchParams(window.location.search).get('deviceId'),
  getRemoteSessionClientId: () => 'test-client-id',
  getRemoteSessionId: () => null,
  getRemoteSessionToken: () => null,
  getRemoteUserAuthHeaders: () => ({}),
  getRemoteWorkspaceIdFromLocation: () =>
    new URLSearchParams(window.location.search).get('workspaceId'),
  isRemotePublicChatPagePath: (pathname: string) =>
    pathname === '/remote-access/public' || pathname.startsWith('/remote-access/public/'),
  isRemoteWorkspacePagePath: (pathname: string) =>
    pathname === '/remote-access/workspaces' || pathname.startsWith('/remote-access/workspaces/'),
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

import { RuntimeAPI } from './runtime-api';
import {
  getPublicChatAuthSessionId,
  getPublicRuntimeApiKey,
  setPublicChatAuthSessionId,
} from '../config/api';
import {
  decryptBody,
  encryptBody,
  getSigningHeaders,
  hasCryptoKey,
  isEncryptedPayload,
  storeApiKey,
} from '../utils/symmetricCrypto';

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

describe('RuntimeAPI.checkAuth', () => {
  beforeEach(() => {
    (window as any).__API_BASE_URL__ = 'https://example.com';
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ = 'test-token';
  });

  test('public-remote: maps api key 401 to requiresApiKey=true', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 401,
        statusText: 'Unauthorized',
        body: { authenticated: false, requiresApiKey: true },
      })
    );

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'agent-123' });
    await expect(api.checkAuth()).resolves.toEqual({
      authenticated: false,
      requiresApiKey: true,
    });
  });

  test('public-remote: preserves email auth payload on 401', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 401,
        statusText: 'Unauthorized',
        body: {
          authenticated: false,
          authMode: 'email',
          requiresApiKey: false,
          requiresEmail: true,
          allowedEmailPatterns: ['*@meridian.ai'],
        },
      })
    );

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'agent-123' });
    await expect(api.checkAuth()).resolves.toEqual({
      authenticated: false,
      authMode: 'email',
      requiresEmail: true,
      allowedEmailPatterns: ['*@meridian.ai'],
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

    const api = new RuntimeAPI({ context: 'user-remote', agentId: 'agent-123' });
    await expect(api.checkAuth()).rejects.toHaveProperty('status', 401);
  });

  test('public-remote: persists auth session id from response', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 200,
        body: { authenticated: true, requiresApiKey: true, sessionId: 'public-session-1' },
      })
    );

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'agent-123' });
    await api.checkAuth();
    expect(setPublicChatAuthSessionId).toHaveBeenCalledWith('public-session-1');
  });
});

describe('RuntimeAPI.authenticateWithApiKey', () => {
  beforeEach(() => {
    (window as any).__API_BASE_URL__ = 'https://example.com';
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ = 'test-token';
    jest.clearAllMocks();
  });

  test('does not store API key when crypto is disabled', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 201,
        body: {
          authenticated: true,
          requiresApiKey: true,
          sessionId: 'public-session-2',
          cryptoEnabled: false,
        },
      })
    );

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'agent-123' });
    await api.authenticateWithApiKey('sk_test_123');

    expect(setPublicChatAuthSessionId).toHaveBeenCalledWith('public-session-2');
    expect(storeApiKey).not.toHaveBeenCalled();
  });
});

describe('RuntimeAPI.initSession', () => {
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

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'workspace-agent-1' });
    await api.initSession({ agentId: 'root-agent' });

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/remote-access/public/api/chats/init');
    expect(String(url)).not.toContain('agentId=');
  });

  test('public-remote: appends workspaceId query param from URL context', async () => {
    window.history.replaceState(
      {},
      '',
      '/remote-access/public?workspaceId=ws_demo_123&deviceId=device_demo_123'
    );
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 200,
        body: { success: true, sessionId: 'public-init-2' },
      })
    );

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'root-agent' });
    await api.initSession({ agentId: 'root-agent' });

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/remote-access/workspaces/api/chats/init');
    expect(String(url)).toContain('workspaceId=ws_demo_123');
    expect(String(url)).toContain('deviceId=device_demo_123');
    expect(String(url)).toContain('agentId=root-agent');
  });

  test('public-remote: appends root-agent query param for workspace-scoped overrides', async () => {
    window.history.replaceState(
      {},
      '',
      '/remote-access/workspaces?workspaceId=ws_demo_123&deviceId=device_demo_123&agentId=root-agent'
    );
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 200,
        body: { success: true, sessionId: 'public-init-root-1' },
      })
    );

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'root-agent' });
    await api.initSession({
      agentId: 'root-agent',
      workspaceId: 'ws_demo_123',
      allowPublicAgentOverride: true,
    });

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/remote-access/workspaces/api/chats/init');
    expect(String(url)).toContain('workspaceId=ws_demo_123');
    expect(String(url)).toContain('agentId=root-agent');
  });

  test('public-remote: appends workspace assistant agentId for workspace-scoped init', async () => {
    window.history.replaceState(
      {},
      '',
      '/remote-access/workspaces?workspaceId=ws_demo_123&deviceId=device_demo_123&agentId=workspace-agent-1'
    );
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 200,
        body: { success: true, sessionId: 'public-init-workspace-agent-1' },
      })
    );

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'workspace-agent-1' });
    await api.initSession({
      agentId: 'workspace-agent-1',
      workspaceId: 'ws_demo_123',
    });

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/remote-access/workspaces/api/chats/init');
    expect(String(url)).toContain('workspaceId=ws_demo_123');
    expect(String(url)).toContain('agentId=workspace-agent-1');
  });

  test('public-remote: does not append root-agent query param to workspace provider stream bootstrap', async () => {
    window.history.replaceState(
      {},
      '',
      '/remote-access/workspaces?workspaceId=ws_demo_123&deviceId=device_demo_123&agentId=workspace-agent-1'
    );
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 200,
        body: { success: true, sessionId: 'public-stream-1' },
      })
    );

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'workspace-agent-1' });
    await api.sendMessage('hello', 'workspace-agent-1', 'session_demo_123');

    const [url] = (global.fetch as jest.Mock).mock.calls.at(-1) ?? [];
    expect(String(url)).toContain('/remote-access/workspaces/api/chats/stream');
    expect(String(url)).not.toContain('agentId=root-agent');
  });

  test('public-remote: does not append root-agent query param to workspace tool execution bootstrap', async () => {
    window.history.replaceState(
      {},
      '',
      '/remote-access/workspaces?workspaceId=ws_demo_123&deviceId=device_demo_123&agentId=workspace-agent-1'
    );
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 200,
        body: { jsonrpc: '2.0', id: '1', result: { _meta: { result: { success: true } } } },
      })
    );

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'workspace-agent-1' });
    await api.executeTool({ jsonrpc: '2.0', id: '1', params: { name: 'p1_task', arguments: {} } });

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/remote-access/workspaces/api/tools/execute');
    expect(String(url)).not.toContain('agentId=root-agent');
  });

  test('public-remote: does not append root-agent query param to workspace auth checks', async () => {
    window.history.replaceState(
      {},
      '',
      '/remote-access/workspaces?workspaceId=ws_demo_123&deviceId=device_demo_123&agentId=root-agent&sessionId=session_demo_123'
    );
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 200,
        body: { authenticated: true, sessionId: 'public-auth-1' },
      })
    );

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'root-agent' });
    await api.checkAuth('session_demo_123');

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/remote-access/workspaces/api/chats/auth');
    expect(String(url)).toContain('sessionId=session_demo_123');
    expect(String(url)).not.toContain('agentId=root-agent');
  });

  test('public-remote: does not append root-agent query param to workspace session event streams', () => {
    window.history.replaceState(
      {},
      '',
      '/remote-access/workspaces?workspaceId=ws_demo_123&deviceId=device_demo_123&agentId=root-agent&sessionId=session_demo_123'
    );

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'root-agent' });
    const url = api.getSessionEventsStreamUrl('session_demo_123', 'root-agent');

    expect(String(url)).toContain(
      '/remote-access/workspaces/api/chats/session_demo_123/events/stream'
    );
    expect(String(url)).not.toContain('agentId=root-agent');
  });

  test('public-remote: decrypts workspace-scoped init responses with the public auth session key', async () => {
    window.history.replaceState(
      {},
      '',
      '/remote-access/workspaces?workspaceId=ws_demo_123&deviceId=device_demo_123'
    );
    (setPublicChatAuthSessionId as jest.Mock).mockClear();
    (getPublicChatAuthSessionId as jest.Mock).mockReturnValue('public-session-1');
    (hasCryptoKey as jest.Mock).mockResolvedValue(true);
    (isEncryptedPayload as jest.Mock).mockReturnValue(true);
    (decryptBody as jest.Mock).mockResolvedValue({
      success: true,
      sessionId: 'workspace-init-decrypted-1',
    });
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 200,
        body: {
          _aglitEncrypted: true,
          algorithm: 'AES-256-GCM',
          nonce: 'abc',
          ciphertext: 'def',
          tag: 'ghi',
        },
      })
    );

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'root-agent' });

    await expect(api.initSession({ agentId: 'root-agent' })).resolves.toEqual({
      success: true,
      sessionId: 'workspace-init-decrypted-1',
    });
    expect(decryptBody).toHaveBeenCalledWith(
      'public-session-1',
      expect.objectContaining({ _aglitEncrypted: true })
    );
  });

  test('desktop: keeps agentId query param', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 200,
        body: { success: true, sessionId: 'desktop-init-1' },
      })
    );

    const api = new RuntimeAPI({ context: 'desktop', agentId: 'root-agent' });
    await api.initSession({ agentId: 'root-agent' });

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/chats/init?agentId=root-agent');
  });
});

describe('RuntimeAPI.getChat', () => {
  beforeEach(() => {
    (window as any).__API_BASE_URL__ = 'https://example.com';
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ = 'test-token';
    (window as any).__REMOTE_CHAT_SCOPE__ = undefined;
    window.history.replaceState(
      {},
      '',
      '/remote-access/workspaces?workspaceId=ws_demo_123&deviceId=device_demo_123'
    );
    jest.clearAllMocks();
    (global.fetch as jest.Mock).mockReset();
    (hasCryptoKey as jest.Mock).mockResolvedValue(false);
    (isEncryptedPayload as jest.Mock).mockReturnValue(false);
    (decryptBody as jest.Mock).mockReset();
    (encryptBody as jest.Mock).mockReset();
    (getSigningHeaders as jest.Mock).mockReset();
    (getPublicRuntimeApiKey as jest.Mock).mockReturnValue('sk_test_public');
  });

  test('public-remote: decrypts workspace chat payloads with the request auth session id', async () => {
    window.history.replaceState({}, '', '/remote-access/public');
    (getPublicChatAuthSessionId as jest.Mock).mockReturnValue('public-session-old');
    (hasCryptoKey as jest.Mock).mockResolvedValue(true);
    (isEncryptedPayload as jest.Mock).mockReturnValue(true);
    (decryptBody as jest.Mock).mockResolvedValue({
      success: true,
      chat: { id: 'session-123', messages: [] },
    });
    (global.fetch as jest.Mock).mockImplementation(async () => {
      (getPublicChatAuthSessionId as jest.Mock).mockReturnValue('public-session-new');
      return createMockResponse({
        status: 200,
        body: {
          _aglitEncrypted: true,
          algorithm: 'AES-256-GCM',
          nonce: 'abc',
          ciphertext: 'def',
          tag: 'ghi',
        },
      });
    });

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'root-agent' });

    await expect(api.getChat('session-123')).resolves.toEqual({
      success: true,
      chat: { id: 'session-123', messages: [] },
    });
    expect(decryptBody).toHaveBeenCalledWith(
      'public-session-new',
      expect.objectContaining({ _aglitEncrypted: true })
    );
  });

  test('public-remote: workspace chat polling prefers authenticated public session header', async () => {
    window.history.replaceState(
      {},
      '',
      '/remote-access/workspaces?workspaceId=ws_demo_123&deviceId=device_demo_123'
    );
    (getPublicChatAuthSessionId as jest.Mock).mockReturnValue('public-session-rotating');
    (hasCryptoKey as jest.Mock).mockResolvedValue(false);
    (isEncryptedPayload as jest.Mock).mockReturnValue(false);
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 200,
        body: { success: true, conversation: { id: 'session-123', messages: [] } },
      })
    );

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'workspace-agent-1' });
    await api.getChat('session-123');

    const [, options] = (global.fetch as jest.Mock).mock.calls.at(-1) ?? [];
    expect(options?.headers?.['x-aglit-public-chat-session']).toBe('public-session-rotating');
    expect(options?.headers?.['x-aglit-session-owner']).toBeUndefined();
  });

  test('public-remote: workspace desktop start prefers authenticated public session header', async () => {
    window.history.replaceState(
      {},
      '',
      '/remote-access/workspaces?workspaceId=ws_demo_123&deviceId=device_demo_123'
    );
    (getPublicChatAuthSessionId as jest.Mock).mockReturnValue('public-session-rotating');
    (hasCryptoKey as jest.Mock).mockResolvedValue(true);
    (isEncryptedPayload as jest.Mock).mockReturnValue(false);
    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'workspace-agent-1' });
    const headers = await api.getRequestHeaders(
      'POST',
      { displayId: 1, streamTransport: 'webrtc' },
      {
        sessionId: 'session-123',
        path: '/chats/session-123/live-streams/desktop/start',
      }
    );

    expect(headers['x-aglit-public-chat-session']).toBe('public-session-rotating');
    expect(headers['x-api-key']).toBe('sk_test_public');
    expect(headers['x-aglit-session-owner']).toBeUndefined();
    expect(getSigningHeaders).not.toHaveBeenCalled();
    expect(encryptBody).not.toHaveBeenCalled();
  });

  test('public-remote: workspace routes fall back to stable workspace header before auth bootstrap', async () => {
    window.history.replaceState(
      {},
      '',
      '/remote-access/workspaces?workspaceId=ws_demo_123&deviceId=device_demo_123'
    );
    (getPublicChatAuthSessionId as jest.Mock).mockReturnValue(null);
    (hasCryptoKey as jest.Mock).mockResolvedValue(false);
    (isEncryptedPayload as jest.Mock).mockReturnValue(false);

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'workspace-agent-1' });
    const headers = await api.getRequestHeaders('GET', undefined, {
      sessionId: 'session-123',
      path: '/chats/session-123',
    });

    expect(headers['x-aglit-public-chat-session']).toBe('workspace:ws_demo_123');
    expect(headers['x-api-key']).toBe('sk_test_public');
  });

  test('public-remote: workspace chat listing falls back to stable workspace header before auth bootstrap', async () => {
    window.history.replaceState(
      {},
      '',
      '/remote-access/workspaces?workspaceId=ws_demo_123&deviceId=device_demo_123'
    );
    (getPublicChatAuthSessionId as jest.Mock).mockReturnValue(null);
    (hasCryptoKey as jest.Mock).mockResolvedValue(false);
    (isEncryptedPayload as jest.Mock).mockReturnValue(false);

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'workspace-agent-1' });
    const headers = await api.getRequestHeaders('GET', undefined, {
      path: '/chats?limit=10',
    });

    expect(headers['x-aglit-public-chat-session']).toBe('workspace:ws_demo_123');
    expect(headers['x-api-key']).toBe('sk_test_public');
  });

  test('public-remote: workspace tool execution falls back to stable workspace header before auth bootstrap', async () => {
    window.history.replaceState(
      {},
      '',
      '/remote-access/workspaces?workspaceId=ws_demo_123&deviceId=device_demo_123'
    );
    (getPublicChatAuthSessionId as jest.Mock).mockReturnValue(null);
    (hasCryptoKey as jest.Mock).mockResolvedValue(false);
    (isEncryptedPayload as jest.Mock).mockReturnValue(false);

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'workspace-agent-1' });
    const headers = await api.getRequestHeaders(
      'POST',
      { jsonrpc: '2.0' },
      {
        sessionId: 'session-123',
        path: '/tools/execute',
      }
    );

    expect(headers['x-aglit-public-chat-session']).toBe('workspace:ws_demo_123');
    expect(headers['x-api-key']).toBe('sk_test_public');
    expect(headers['x-aglit-session-owner']).toBeUndefined();
  });
});

describe('RuntimeAPI stream URL routing', () => {
  beforeEach(() => {
    (window as any).__API_BASE_URL__ = 'https://example.com';
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ = 'test-token';
    (window as any).__REMOTE_CHAT_SCOPE__ = undefined;
    window.history.replaceState({}, '', '/');
  });

  test('workspace-scoped public links can resolve active sessions stream', () => {
    (window as any).__REMOTE_CHAT_SCOPE__ = 'workspace';
    window.history.replaceState(
      {},
      '',
      '/remote-access/public?workspaceId=ws_demo_123&deviceId=device_demo_123'
    );

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'root-agent' });
    const url = api.getActiveSessionsStreamUrl();
    expect(url).toContain('https://example.com/remote-access/user/api/chats/active');
    expect(url).toContain('workspaceId=ws_demo_123');
    expect(url).toContain('deviceId=device_demo_123');
    expect(url).not.toContain('/remote-access/public/api/');
  });

  test('workspace-scoped public links do not carry root-agent overrides on provider stream URLs', () => {
    (window as any).__REMOTE_CHAT_SCOPE__ = 'workspace';
    window.history.replaceState(
      {},
      '',
      '/remote-access/workspaces?workspaceId=ws_demo_123&deviceId=device_demo_123&agentId=root-agent'
    );

    const api = new RuntimeAPI({ context: 'public-remote', agentId: 'root-agent' });
    const url = api.getProviderStreamUrl('root-agent');
    expect(url).toContain('/remote-access/workspaces/api/chats/stream');
    expect(url).toContain('workspaceId=ws_demo_123');
    expect(url).toContain('deviceId=device_demo_123');
    expect(url).not.toContain('agentId=root-agent');
  });
});
