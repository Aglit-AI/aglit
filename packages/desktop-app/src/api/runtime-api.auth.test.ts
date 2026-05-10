import { jest } from '@jest/globals';

jest.mock('../config/api', () => ({
  getApiBaseUrl: () => 'https://example.com',
  getPublicRuntimeApiKey: jest.fn(() => 'sk_test_public'),
  getPublicChatAuthSessionId: jest.fn(() => null),
  getPublicChatSessionOwnerToken: () => null,
  getRemoteDeviceId: () => {
    const queryDeviceId = new URLSearchParams(window.location.search).get('deviceId');
    if (queryDeviceId) return queryDeviceId;
    const parts = window.location.pathname.split('/').filter(Boolean);
    const deviceIndex = parts.indexOf('devices');
    return deviceIndex >= 0 ? (parts[deviceIndex + 1] ?? null) : null;
  },
  getRemoteSessionClientId: () => 'test-client-id',
  getRemoteSessionToken: () => null,
  getRemoteWorkspaceIdFromLocation: () => {
    const queryWorkspaceId = new URLSearchParams(window.location.search).get('workspaceId');
    if (queryWorkspaceId) return queryWorkspaceId;
    const parts = window.location.pathname.split('/').filter(Boolean);
    const workspaceIndex = parts.indexOf('workspaces');
    return workspaceIndex >= 0 ? (parts[workspaceIndex + 1] ?? null) : null;
  },
  getRemoteUserAuthHeaders: () => ({}),
  clearPublicChatAuthSessionId: jest.fn(),
  clearPublicChatSessionOwnerToken: jest.fn(),
  setDesktopDirectUrl: jest.fn(),
  setPublicChatAuthSessionId: jest.fn(),
  setPublicChatSessionOwnerToken: jest.fn(),
}));

jest.mock('../config/remote-runtime', () => ({
  getRemoteRuntime: () => ({
    enabled: true,
    workspaceId: new URLSearchParams(window.location.search).get('workspaceId'),
    apiBasePath: '/remote-access/api',
    pageBasePath: '/remote-access',
    authReady: false,
  }),
  hasRemoteWorkspaceContext: () =>
    Boolean(new URLSearchParams(window.location.search).get('workspaceId')),
  isUserRemoteRuntime: () => false,
}));

jest.mock('../utils/requestSigning', () => ({
  getSigningHeaders: jest.fn().mockResolvedValue(null),
}));

jest.mock('../utils/symmetricCrypto', () => ({
  deleteApiKey: jest.fn(),
  decryptBody: jest.fn(),
  encryptBody: jest.fn(),
  getSigningHeaders: jest.fn().mockResolvedValue(null),
  hasCryptoKey: jest.fn().mockResolvedValue(false),
  isEncryptedPayload: jest.fn().mockReturnValue(false),
  storeApiKey: jest.fn(),
}));

jest.mock('../utils/requestEncryption', () => ({
  decryptPayload: jest.fn(),
  encryptPayload: jest.fn(),
  isEncryptedEnvelope: jest.fn().mockReturnValue(false),
}));

import { RuntimeAPI } from './runtime-api';

const createMockResponse = (status: number, body: unknown) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null,
    },
    text: async () => JSON.stringify(body),
  }) as any;

describe('RuntimeAPI remote routing', () => {
  beforeEach(() => {
    (window as any).__API_BASE_URL__ = 'https://example.com';
    window.history.replaceState({}, '', '/devices/device_demo_123/chats');
    jest.clearAllMocks();
  });

  it('uses the unified remote auth endpoint for scoped remote access', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse(200, { authenticated: true, deviceId: 'device_demo_123' })
    );

    window.history.replaceState(
      {},
      '',
      '/devices/device_demo_123/chats/session_demo_123?workspaceId=ws_demo_123'
    );

    const api = new RuntimeAPI({ context: 'remote', agentId: 'workspace-agent-1' });
    await api.checkAuth();

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/remote-access/api/auth');
    expect(String(url)).toContain('workspaceId=ws_demo_123');
  });

  it('uses the canonical remote session init route for scoped remote chats', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse(200, { success: true, sessionId: 'session_demo_123' })
    );

    window.history.replaceState({}, '', '/devices/device_demo_123/chats?workspaceId=ws_demo_123');

    const api = new RuntimeAPI({ context: 'remote', agentId: 'workspace-agent-1' });
    await api.initSession({ agentId: 'workspace-agent-1' });

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/remote-access/api/chats/init');
    expect(String(url)).toContain('workspaceId=ws_demo_123');
    expect(String(url)).toContain('deviceId=device_demo_123');
    expect(String(url)).not.toContain('agentId=');
  });

  it('lists scoped remote chats without a legacy public API key', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(createMockResponse(200, { chats: [] }));

    window.history.replaceState({}, '', '/devices/device_demo_123/chats?workspaceId=ws_demo_123');

    const api = new RuntimeAPI({ context: 'remote', agentId: 'workspace-agent-1' });
    await api.listChats();

    const [, init] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String((global.fetch as jest.Mock).mock.calls[0]?.[0])).toContain(
      '/remote-access/api/chats'
    );
    expect(init?.headers?.['x-api-key']).toBeUndefined();
  });

  it('uses the public /api namespace for browser desktop runtime tool execution', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse(200, { jsonrpc: '2.0', id: 'tool:1', result: { ok: true } })
    );

    window.history.replaceState({}, '', '/');

    const api = new RuntimeAPI({ context: 'desktop', agentId: 'root-agent' });
    await api.executeTool(
      {
        jsonrpc: '2.0',
        id: 'tool:1',
        method: 'tools/call',
        params: {
          name: 'p1_agent',
          arguments: {
            action: 'list',
            x_aglit_ai_tool_reason: 'UI: Load agents',
          },
        },
        context: { agentId: 'root-agent' },
        _meta: { stream: false },
      },
      'root-agent'
    );

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/api/agents/root-agent/tools/execute');
  });
});
