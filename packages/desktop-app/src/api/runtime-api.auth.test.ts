import { jest } from '@jest/globals';
const mockSavedChatBindings: any[] = [];
let mockVoiceWorkspaceId: string | null = null;
jest.mock('../stores/webChatDockStore', () => ({
  useWebChatDockStore: { getState: () => ({ chats: mockSavedChatBindings }) },
}));
jest.mock('../stores/sessionConversationStore', () => ({
  useSessionConversationStore: { getState: () => ({ getConversation: () => null }) },
}));
beforeEach(() => {
  mockSavedChatBindings.length = 0;
  mockVoiceWorkspaceId = null;
});

jest.mock('../config/api', () => ({
  getApiBaseUrl: () => 'https://example.com',
  getDesktopLocalApiBaseUrl: () => 'http://127.0.0.1:49217',
  getPublicRuntimeApiKey: jest.fn(() => 'sk_test_public'),
  getPublicChatAuthSessionId: jest.fn(() => null),
  getPublicChatSessionOwnerToken: () => null,
  getRemoteDeviceId: () => {
    const queryDeviceId = new URLSearchParams(window.location.search).get('deviceId');
    if (queryDeviceId) return queryDeviceId;
    const parts = window.location.pathname.split('/').filter(Boolean);
    const deviceIndex = Math.max(parts.indexOf('devices'), parts.indexOf('employees'));
    return deviceIndex >= 0 ? (parts[deviceIndex + 1] ?? null) : null;
  },
  getRemoteSessionClientId: () => 'test-client-id',
  getRemoteSessionBinding: () => ({
    version: 1,
    deviceId: 'device_demo_123',
    workspaceId: 'ws_demo_123',
    clientInstanceId: 'test-client-id',
    sessionId: 'test-remote-session-id',
    sessionToken: 'test-remote-session-token',
  }),
  getRemoteSessionId: () => 'test-remote-session-id',
  getRemotePublicApiAuthHeaders: () => ({}),
  getRemoteSessionToken: () => null,
  getRemoteWorkspaceIdFromLocation: () => {
    const queryWorkspaceId = new URLSearchParams(window.location.search).get('workspaceId');
    if (queryWorkspaceId) return queryWorkspaceId;
    const parts = window.location.pathname.split('/').filter(Boolean);
    const workspaceIndex = parts.indexOf('workspaces');
    return workspaceIndex >= 0 ? (parts[workspaceIndex + 1] ?? null) : null;
  },
  getRemoteUserAuthHeaders: () => ({}),
  REMOTE_API_PREFIX: '/remote-access/api',
  REMOTE_USER_API_PREFIX: '/remote-access/user/api',
  clearPublicChatAuthSessionId: jest.fn(),
  clearPublicChatSessionOwnerToken: jest.fn(),
  clearRemoteSessionId: jest.fn(),
  clearRemoteSessionToken: jest.fn(),
  REMOTE_SESSION_CLIENT_ID_STORAGE_KEY: 'test-remote-client-id',
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT: 'test-remote-credentials-changed',
  REMOTE_SESSION_TOKEN_STORAGE_KEY: 'test-remote-session-token',
  setDesktopDirectUrl: jest.fn(),
  setPublicChatAuthSessionId: jest.fn(),
  setPublicChatSessionOwnerToken: jest.fn(),
  setRemoteSessionId: jest.fn(),
  setRemoteSessionToken: jest.fn(),
  setRemoteUserEmail: jest.fn(),
}));

jest.mock('../config/remote-runtime', () => ({
  getRemoteRuntime: () => {
    const queryWorkspaceId = new URLSearchParams(window.location.search).get('workspaceId');
    const parts = window.location.pathname.split('/').filter(Boolean);
    const workspaceIndex = parts.indexOf('workspaces');
    const pathWorkspaceId = workspaceIndex >= 0 ? (parts[workspaceIndex + 1] ?? null) : null;
    const workspaceId = queryWorkspaceId ?? pathWorkspaceId;
    const authReady = typeof (window as any).__AGLIT_REMOTE_USER_TOKEN__ === 'string';
    const apiBasePath =
      (window as any).__TEST_REMOTE_API_BASE_PATH__ ??
      (workspaceId || !authReady ? '/remote-access/api' : '/remote-access/user/api');
    return {
      enabled: true,
      workspaceId,
      apiBasePath,
      pageBasePath: apiBasePath.replace(/\/api$/, ''),
      authReady,
    };
  },
  hasRemoteWorkspaceContext: () => {
    if (new URLSearchParams(window.location.search).get('workspaceId')) {
      return true;
    }
    return window.location.pathname.split('/').filter(Boolean).includes('workspaces');
  },
  isUserRemoteRuntime: () =>
    !new URLSearchParams(window.location.search).get('workspaceId') &&
    typeof (window as any).__AGLIT_REMOTE_USER_TOKEN__ === 'string',
}));

jest.mock('../stores/remoteScopeStore', () => ({
  useRemoteScopeStore: {
    getState: () => {
      const queryWorkspaceId = new URLSearchParams(window.location.search).get('workspaceId');
      const parts = window.location.pathname.split('/').filter(Boolean);
      const workspaceIndex = parts.indexOf('workspaces');
      const pathWorkspaceId = workspaceIndex >= 0 ? (parts[workspaceIndex + 1] ?? null) : null;
      const workspaceId = mockVoiceWorkspaceId ?? queryWorkspaceId ?? pathWorkspaceId;
      return {
        activeContext: workspaceId ? { workspaceId } : null,
        workspaceId,
      };
    },
  },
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

jest.mock('@aglit-ai/public-api-client', () => ({
  buildRemoteSessionHeaders: ({ headers }: { headers?: Record<string, string> }) => ({
    ...(headers ?? {}),
  }),
  createPublicApiClient: jest.fn(() => ({
    security: {
      authenticateAndCommitBootstrap: jest.fn(),
      clearDerivedKeyCache: jest.fn(),
      clearEncryptionKey: jest.fn(),
      configureRuntimeSecurity: jest.fn(),
      decryptBinary: jest.fn(),
      decryptPayload: jest.fn(async envelope => envelope),
      decryptPayloadWithAesKeyBase64: jest.fn(async envelope => envelope),
      encryptBinary: jest.fn(),
      encryptPayload: jest.fn(async payload => {
        const override = (globalThis as any).__TEST_REMOTE_ENCRYPT_PAYLOAD__;
        return typeof override === 'function' ? override(payload) : payload;
      }),
      getDerivedAesKeyBase64: jest.fn().mockResolvedValue('test-derived-key'),
      getEncryptionKeyInfo: jest.fn().mockResolvedValue({ hasServerKey: true }),
      getSigningHeaders: jest.fn().mockResolvedValue(null),
      getStoredServerPublicKey: jest.fn().mockResolvedValue(null),
      hasSigningKey: jest.fn().mockResolvedValue(false),
      importAndStoreSigningKeyPair: jest.fn(),
      isE2EEncryptionReady: jest.fn().mockResolvedValue(true),
      isEncryptedEnvelope: jest.fn().mockReturnValue(false),
      setServerEncryptionPublicKey: jest.fn(),
      signUrl: jest.fn(async url => url),
      tryGetDerivedAesKeyBase64: jest.fn().mockResolvedValue(null),
      urlNeedsSigning: jest.fn().mockReturnValue(false),
      waitForCredentialUpdate: jest.fn().mockResolvedValue(undefined),
    },
  })),
  decryptPayloadWithAesKeyBase64: jest.fn(async envelope => envelope),
  decryptPayload: jest.fn(),
  encryptPayload: jest.fn(),
  getDerivedAesKeyBase64: jest.fn().mockResolvedValue(null),
  isEncryptedEnvelope: jest.fn().mockReturnValue(false),
  isRemoteSessionSetupRequiredReason: jest.fn().mockReturnValue(false),
  tryGetDerivedAesKeyBase64: jest.fn().mockResolvedValue(null),
}));

import { RuntimeAPI, getExplicitAgentIdFromLocation } from './runtime-api';
import { RuntimeApiEndpoint } from '@aglit-ai/types';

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
    delete (window as any).__AGLIT_REMOTE_USER_TOKEN__;
    delete (window as any).__AGLIT_EMBEDDED_AGENT_ID__;
    delete (window as any).__AGLIT_EMBEDDED_CHAT_TARGET__;
    delete (window as any).__TEST_REMOTE_API_BASE_PATH__;
    delete (globalThis as any).__TEST_REMOTE_ENCRYPT_PAYLOAD__;
    document.querySelector('meta[name="aglit-remote-agent-id"]')?.remove();
    window.history.replaceState({}, '', '/devices/device_demo_123/chats');
    jest.clearAllMocks();
  });

  it('resolves explicit agent id from mobile injected target before URL metadata', () => {
    (window as any).__AGLIT_EMBEDDED_CHAT_TARGET__ = { agentId: 'mobile-agent-1' };
    (window as any).__AGLIT_EMBEDDED_AGENT_ID__ = 'mobile-agent-2';
    window.history.replaceState({}, '', '/devices/device_demo_123/chats?agentId=query-agent-1');

    expect(getExplicitAgentIdFromLocation()).toBe('mobile-agent-1');
  });

  it('resolves explicit agent id from mobile injected global and query params', () => {
    (window as any).__AGLIT_EMBEDDED_AGENT_ID__ = 'mobile-agent-2';
    window.history.replaceState({}, '', '/devices/device_demo_123/chats?agentId=query-agent-1');

    expect(getExplicitAgentIdFromLocation()).toBe('mobile-agent-2');

    delete (window as any).__AGLIT_EMBEDDED_AGENT_ID__;
    expect(getExplicitAgentIdFromLocation()).toBe('query-agent-1');
  });

  it('uses the unified remote auth endpoint for scoped remote access', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse(200, { authenticated: true, deviceId: 'device_demo_123' })
    );

    window.history.replaceState({}, '', '/employees/device_demo_123/chats/session_demo_123');

    const api = new RuntimeAPI({ context: 'remote', agentId: 'workspace-agent-1' });
    await api.checkAuth();

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toMatch(/^https:\/\/example\.com\/remote-access\/api\/auth/);
    expect(String(url)).toContain('/remote-access/api/auth');
    expect(String(url)).not.toContain('workspaceId=');
  });

  it('uses the canonical remote session init route for scoped remote chats', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse(200, { success: true, sessionId: 'session_demo_123' })
    );

    window.history.replaceState({}, '', '/employees/device_demo_123/chats');

    const api = new RuntimeAPI({ context: 'remote', agentId: 'workspace-agent-1' });
    await api.initSession({ agentId: 'workspace-agent-1' });

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/remote-access/api/chats/init');
    expect(String(url)).not.toContain('workspaceId=');
    expect(String(url)).toContain('deviceId=device_demo_123');
    expect(String(url)).not.toContain('agentId=');
  });

  it('creates a Tasks mini chat on its explicit collection device and workspace', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse(200, { success: true, sessionId: 'fresh-chat' })
    );
    window.history.replaceState({}, '', '/employees/selected-other-device/chats');
    const api = new RuntimeAPI({ context: 'remote', agentId: 'selected-other-agent' });
    await api.initSession({
      agentId: 'tasks-owner-agent',
      deviceId: 'tasks-owner-device',
      workspaceId: 'tasks-workspace',
      userInitiated: true,
      focus: false,
    });
    const [url, options] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('deviceId=tasks-owner-device');
    expect(String(url)).not.toContain('deviceId=selected-other-device');
    expect(JSON.parse(options.body)).toMatchObject({
      agentId: 'tasks-owner-agent',
      workspaceId: 'tasks-workspace',
      userInitiated: true,
      focus: false,
    });
  });

  it('reads a windowed chat from its explicit owner despite another route device', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse(200, { success: true, conversation: { id: 'mike-chat' } })
    );
    window.history.replaceState({}, '', '/employees/selected-other-device/chats');
    const api = new RuntimeAPI({ context: 'remote', agentId: 'selected-other-agent' });
    await api.getChat('mike-chat', 'mike-agent', undefined, 'mike-workspace', 'mike-device');
    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('deviceId=mike-device');
    expect(String(url)).not.toContain('deviceId=selected-other-device');
    expect(String(url)).toContain('agentId=mike-agent');
  });

  it('routes scoped approval decisions by device without workspace or agent URL scope', () => {
    window.history.replaceState({}, '', '/employees/device_demo_123/chats/session_demo_123');
    mockSavedChatBindings.push({
      sessionId: 'session_demo_123',
      deviceId: 'device_demo_123',
      agentId: 'workspace-agent-1',
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'workspace-agent-1' });
    const url = (api as any).withRemoteApprovalScope(
      '/remote-access/api/tools/approval/approval_demo_123/reject',
      'session_demo_123'
    );
    expect(String(url)).toContain('/remote-access/api/tools/approval/approval_demo_123/reject');
    expect(String(url)).not.toContain('workspaceId=');
    expect(String(url)).toContain('deviceId=device_demo_123');
    expect(String(url)).not.toContain('agentId=');
  });

  it.each([
    {
      label: 'approve',
      endpoint: RuntimeApiEndpoint.APPROVE_TOOL_PUBLIC,
      params: { toolExecutionId: 'approval_demo_123' },
      pathname: '/remote-access/api/tools/approval/approval_demo_123/approve',
    },
    {
      label: 'reject',
      endpoint: RuntimeApiEndpoint.REJECT_TOOL_PUBLIC,
      params: { toolExecutionId: 'approval_demo_123' },
      pathname: '/remote-access/api/tools/approval/approval_demo_123/reject',
    },
    {
      label: 'approve all',
      endpoint: RuntimeApiEndpoint.APPROVE_ALL_TOOLS_PUBLIC,
      params: undefined,
      pathname: '/remote-access/api/tools/approval/approve-all',
    },
  ])('keeps the exact canonical $label URL when runtime state contains a page base', entry => {
    (window as any).__TEST_REMOTE_API_BASE_PATH__ = '/remote-access';
    window.history.replaceState({}, '', '/employees/device_demo_123/chats/session_demo_123');
    mockSavedChatBindings.push({
      sessionId: 'session_demo_123',
      deviceId: 'device_demo_123',
      agentId: 'workspace-agent-1',
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'workspace-agent-1' });
    const routePath = (api as any).getRoutePath(entry.endpoint, entry.params);
    const rawUrl = (api as any).withRemoteApprovalScope(routePath, 'session_demo_123');
    const url = new URL(String(rawUrl), window.location.origin);

    expect(url.pathname).toBe(entry.pathname);
    expect(url.searchParams.get('deviceId')).toBe('device_demo_123');
    expect(url.searchParams.has('workspaceId')).toBe(false);
    expect(url.searchParams.has('agentId')).toBe(false);
  });

  it('does not add the public /api namespace to desktop local runtime init calls', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse(200, { success: true, sessionId: 'session_demo_123' })
    );

    window.history.replaceState({}, '', '/');

    const api = new RuntimeAPI({ context: 'desktop', agentId: 'root-agent' });
    await api.initSession({ agentId: 'root-agent' });

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toBe('http://127.0.0.1:49217/chats/init');
    expect(String(url)).not.toContain('/api/chats/init');
  });

  it('sends scoped remote messages with explicit body agentId and no agentId query param', async () => {
    (globalThis as any).__TEST_REMOTE_ENCRYPT_PAYLOAD__ = async (payload: unknown) => ({
      _aglitEncrypted: true,
      algorithm: 'test',
      ciphertext: 'ciphertext',
      nonce: 'nonce',
      originalPayload: payload,
    });
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse(200, { success: true, sessionId: 'session_demo_123' })
    );

    window.history.replaceState({}, '', '/employees/device_demo_123/chats/session_demo_123');

    const api = new RuntimeAPI({ context: 'remote', agentId: 'workspace-agent-1' });
    await api.sendMessage('hello', 'workspace-agent-1', 'session_demo_123', {
      workspaceId: 'ws_demo_123',
    });

    const [url, init] =
      (global.fetch as jest.Mock).mock.calls.find(([fetchUrl]) =>
        String(fetchUrl).includes('/remote-access/api/chats/stream')
      ) ?? [];
    const body = JSON.parse(String(init?.body ?? '{}'));
    expect(String(url)).toContain('/remote-access/api/chats/stream');
    expect(String(url)).not.toContain('workspaceId=');
    expect(String(url)).not.toContain('agentId=');
    expect(body.agentId).toBe('workspace-agent-1');
    expect(body.originalPayload?.agentId).toBe('workspace-agent-1');
  });

  it('builds scoped remote provider stream URLs without agentId query params', () => {
    window.history.replaceState({}, '', '/employees/device_demo_123/chats/session_demo_123');

    const api = new RuntimeAPI({ context: 'remote', agentId: 'workspace-agent-1' });
    const url = api.getProviderStreamUrl('workspace-agent-1');
    expect(String(url)).not.toContain('deviceId=');

    expect(String(url)).toContain('/remote-access/api/chats/stream');
    expect(String(url)).not.toContain('workspaceId=');
    expect(String(url)).not.toContain('agentId=');
  });

  it('keeps workspace scope on remote voice streams', () => {
    mockVoiceWorkspaceId = 'ws_demo_123';
    window.history.replaceState({}, '', '/employees/device_demo_123/chats');
    const api = new RuntimeAPI({ context: 'remote' });
    const url = new URL(api.getStreamUrl('/voice/ws'));
    expect(url.pathname).toBe('/remote-access/api/voice/ws');
    expect(url.searchParams.get('workspaceId')).toBe('ws_demo_123');
    expect(url.searchParams.get('deviceId')).toBe('device_demo_123');
  });

  it('preserves explicit workspace scope on remote voice streams', () => {
    mockVoiceWorkspaceId = 'current-workspace';
    const api = new RuntimeAPI({ context: 'remote' });
    const url = new URL(api.getStreamUrl('/voice/ws?workspaceId=target-workspace'));
    expect(url.searchParams.get('workspaceId')).toBe('target-workspace');
  });

  it('does not invent workspace scope on unscoped remote voice streams', () => {
    const api = new RuntimeAPI({ context: 'remote' });
    const url = new URL(api.getStreamUrl('/voice/ws'));
    expect(url.searchParams.has('workspaceId')).toBe(false);
  });

  it('leaves desktop voice streams unscoped', () => {
    window.history.replaceState({}, '', '/employees/device_demo_123/chats?workspaceId=ws_demo_123');
    const api = new RuntimeAPI({ context: 'desktop' });
    const url = new URL(api.getStreamUrl('/voice/ws'));
    expect(url.pathname).toBe('/voice/ws');
    expect(url.searchParams.has('workspaceId')).toBe(false);
    expect(url.searchParams.has('deviceId')).toBe(false);
  });

  it('builds saved-chat event URLs independently of the employee selector', () => {
    window.history.replaceState({}, '', '/employees/agle-device');
    mockSavedChatBindings.push({
      sessionId: 'mike-chat',
      deviceId: 'mike-device',
      agentId: 'mike',
    });
    const api = new RuntimeAPI({ context: 'remote', agentId: 'mike' });
    const url = api.getSessionEventsStreamUrl('mike-chat', 'mike');
    expect(String(url)).toContain('deviceId=mike-device');
    expect(String(url)).not.toContain('agle-device');
  });

  it('does not agent-filter active sessions but keeps session events scoped', () => {
    window.history.replaceState({}, '', '/employees/device_demo_123/chats/session_demo_123');

    const api = new RuntimeAPI({ context: 'remote', agentId: 'workspace-agent-1' });
    const activeUrl = api.getActiveSessionsStreamUrl('workspace-agent-1');
    const sessionUrl = api.getSessionEventsStreamUrl('session_demo_123', 'workspace-agent-1');

    expect(String(activeUrl)).toContain('/remote-access/api/chats/active');
    expect(String(activeUrl)).not.toContain('agentId=');
    expect(String(activeUrl)).not.toContain('workspaceId=');
    expect(String(activeUrl)).toContain('deviceId=device_demo_123');

    expect(String(sessionUrl)).toContain('/remote-access/api/chats/session_demo_123/events/stream');
    expect(String(sessionUrl)).toContain('agentId=workspace-agent-1');
    expect(String(sessionUrl)).not.toContain('workspaceId=');
    expect(String(sessionUrl)).toContain('deviceId=device_demo_123');
  });

  it('uses explicit agent and device scope for remote chat history GETs', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse(200, {
        success: true,
        conversation: { id: 'session_demo_123', messages: [] },
      })
    );

    window.history.replaceState({}, '', '/employees/device_demo_123/chats/session_demo_123');

    const api = new RuntimeAPI({ context: 'remote', agentId: 'workspace-agent-1' });
    await api.getChat(
      'session_demo_123',
      'workspace-agent-1',
      {
        includeToolExecutions: false,
        includeFullToolData: false,
        messageLimit: 80,
        messageOffset: 0,
      },
      'ws_preserved_456',
      'device_preserved_456'
    );

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/remote-access/api/chats/session_demo_123');
    expect(String(url)).toContain('agentId=workspace-agent-1');
    expect(String(url)).toContain('workspaceId=ws_preserved_456');
    expect(String(url)).toContain('deviceId=device_preserved_456');
    expect(String(url)).not.toContain('deviceId=device_demo_123');
  });

  it('lists scoped remote chats without a legacy public API key', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(createMockResponse(200, { chats: [] }));

    window.history.replaceState({}, '', '/devices/device_demo_123/chats?workspaceId=ws_demo_123');

    const api = new RuntimeAPI({ context: 'remote', agentId: 'workspace-agent-1' });
    await api.listChats('workspace-agent-1');

    const [, init] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String((global.fetch as jest.Mock).mock.calls[0]?.[0])).toContain(
      '/remote-access/api/chats'
    );
    expect(init?.headers?.['x-api-key']).toBeUndefined();
  });

  it('uses the scoped live stream state route and explicit agentId request scope for remote chats', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(createMockResponse(200, {}));

    window.history.replaceState({}, '', '/employees/device_demo_123/chats/session_demo_123');

    const api = new RuntimeAPI({ context: 'remote', agentId: 'workspace-agent-1' });
    await api.getLiveStreamState('session_demo_123', 'workspace-agent-1');

    const liveStreamStateCall = (global.fetch as jest.Mock).mock.calls.find(call =>
      String(call?.[0] ?? '').includes('/live-streams/state.json')
    );
    const [url] = liveStreamStateCall ?? [];
    expect(String(url)).toContain(
      '/remote-access/api/session-assets/sessions/session_demo_123/live-streams/state.json'
    );
    expect(String(url)).not.toContain('workspaceId=');
    expect(String(url)).toContain('deviceId=device_demo_123');
    expect(String(url)).toContain('agentId=workspace-agent-1');
  });

  it('uses the browser API namespace for localhost browser desktop runtime tool execution', async () => {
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
    expect(String(url)).toBe('https://example.com/api/agents/root-agent/tools/execute');
  });

  it('bypasses desktop IPC when HTTP transport is explicit', async () => {
    const invoke = jest.fn();
    (window as any).electronAPI = { invoke };
    (global.fetch as jest.Mock).mockResolvedValue(createMockResponse(200, { status: 'ok' }));

    const api = new RuntimeAPI({ context: 'desktop', agentId: 'root-agent' });
    await api.fetchJson('GET', '/health', undefined, { transport: 'http' });

    expect(invoke).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledWith(
      'https://example.com/health',
      expect.objectContaining({ method: 'GET' })
    );
    delete (window as any).electronAPI;
  });

  it('uses the authenticated user-device tool route for remote browser execution', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse(200, { jsonrpc: '2.0', id: 'tool:1', result: { ok: true } })
    );

    (window as any).__AGLIT_REMOTE_USER_TOKEN__ = 'remote-user-token';
    window.history.replaceState({}, '', '/devices/device_demo_123/chats');

    const api = new RuntimeAPI({ context: 'remote', agentId: 'root-agent' });
    await api.executeTool(
      {
        jsonrpc: '2.0',
        id: 'tool:1',
        method: 'tools/call',
        params: {
          name: 'p1_task',
          arguments: {
            action: 'run',
            taskId: 'task-123',
            x_aglit_ai_tool_reason: 'UI: Run task now',
          },
        },
        context: { agentId: 'root-agent' },
        _meta: { stream: false },
      },
      'root-agent'
    );

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/remote-access/user/api/tools/execute');
    expect(String(url)).toContain('deviceId=device_demo_123');
  });

  it('uses the scoped workspace tool route for remote workspace execution', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse(200, { jsonrpc: '2.0', id: 'tool:1', result: { ok: true } })
    );

    window.history.replaceState({}, '', '/employees/device_demo_123/chats');

    const api = new RuntimeAPI({ context: 'remote', agentId: 'workspace-agent-1' });
    await api.executeTool(
      {
        jsonrpc: '2.0',
        id: 'tool:1',
        method: 'tools/call',
        params: {
          name: 'p1_task',
          arguments: {
            action: 'run',
            taskId: 'task-123',
            x_aglit_ai_tool_reason: 'UI: Run task now',
          },
        },
        context: { agentId: 'workspace-agent-1' },
        _meta: { stream: false },
      },
      'workspace-agent-1'
    );

    const [url] = (global.fetch as jest.Mock).mock.calls[0] ?? [];
    expect(String(url)).toContain('/remote-access/api/tools/execute');
    expect(String(url)).not.toContain('workspaceId=');
    expect(String(url)).toContain('deviceId=device_demo_123');
    expect(String(url)).not.toContain('/agents/workspace-agent-1/tools/execute');
  });
});
