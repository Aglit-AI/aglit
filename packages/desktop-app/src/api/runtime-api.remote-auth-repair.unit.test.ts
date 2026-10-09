/** @jest-environment jsdom */

import { jest } from '@jest/globals';

let mockRemoteSessionToken: string | null = 'initial-token';
let mockRemoteSessionId: string | null = 'initial-session';
let mockAesKeyBase64: string | null = 'aes-initial';
let mockAuthBootstrapCount = 0;
let mockRemoteRuntimeEnabled = true;
let mockRemoteScopeDeviceId: string | null = 'device-test';
const mockOpenChats: Array<{ sessionId: string; deviceId: string; agentId: string }> = [];
const mockScopedConversationLookup = jest.fn();
const mockScopedRequest = jest.fn<
  (scope: { deviceId: string }, path: string, method: string, body: unknown, options?: { sessionId?: string; timeoutMs?: number; cache?: RequestCache }) => Promise<unknown>
>(async () => ({ success: true, result: { success: true } }));

const mockSecurity = {
  authenticateAndCommitBootstrap: jest.fn(async (options: any) => {
    mockAuthBootstrapCount += 1;
    const suffix = String(mockAuthBootstrapCount);
    const payload = await options.request({
      clientInstanceId: 'test-client-id',
      signingPublicKey: `signing-public-${suffix}`,
      signingKeyAlgorithm: 'Ed25519',
      encryptionPublicKey: `encryption-public-${suffix}`,
      encryptionKeyAlgorithm: 'ECDH-P256',
    });
    if (!payload?.authenticated) {
      return null;
    }
    mockRemoteSessionToken = payload.sessionToken;
    mockRemoteSessionId = payload.sessionId;
    mockAesKeyBase64 = `aes-${payload.sessionToken}`;
    return {
      payload,
      bootstrap: {
        sessionToken: payload.sessionToken,
        sessionId: payload.sessionId,
        sessionOwnerToken: payload.sessionOwnerToken ?? null,
        authenticatedEmail: payload.authenticatedEmail ?? null,
        serverEncryptionPublicKey: payload.serverEncryptionPublicKey ?? null,
      },
    };
  }),
  clearDerivedKeyCache: jest.fn(),
  clearEncryptionKey: jest.fn(),
  configureRuntimeSecurity: jest.fn(),
  decryptBinary: jest.fn(),
  decryptPayload: jest.fn(),
  decryptPayloadWithAesKeyBase64: jest.fn(async (envelope: any, aesKeyBase64?: string | null) => {
    if (envelope.alwaysFailDecrypt || envelope.failDecryptFor === aesKeyBase64) {
      throw new Error('aes/gcm: invalid ghash tag');
    }
    return envelope.decrypted ?? envelope;
  }),
  encryptBinary: jest.fn(),
  encryptPayload: jest.fn(async (payload: unknown) => ({
    _aglitEncrypted: true,
    algorithm: 'AES-256-GCM',
    nonce: `nonce-${mockRemoteSessionToken ?? 'missing'}`,
    ciphertext: `ciphertext-${mockRemoteSessionToken ?? 'missing'}`,
    originalPayload: payload,
  })),
  getDerivedAesKeyBase64: jest.fn(async () => mockAesKeyBase64),
  getEncryptionKeyInfo: jest.fn(async () => ({
    hasServerKey: true,
    publicKeyBase64: 'client-public-key',
  })),
  getSigningHeaders: jest.fn(async () => ({
    'x-aglit-request-nonce': `request-nonce-${mockRemoteSessionToken ?? 'missing'}`,
    'x-aglit-request-signature': `signature-${mockRemoteSessionToken ?? 'missing'}`,
  })),
  getStoredServerPublicKey: jest.fn(async () => 'server-public-key'),
  hasSigningKey: jest.fn(async () => true),
  importAndStoreSigningKeyPair: jest.fn(),
  isE2EEncryptionReady: jest.fn(async () => true),
  isEncryptedEnvelope: jest.fn(
    (payload: any) => payload && typeof payload === 'object' && payload._aglitEncrypted === true
  ),
  setServerEncryptionPublicKey: jest.fn(),
  signUrl: jest.fn(async (url: string) => url),
  tryGetDerivedAesKeyBase64: jest.fn(async () => mockAesKeyBase64),
  urlNeedsSigning: jest.fn(() => false),
  waitForCredentialUpdate: jest.fn(async () => undefined),
};

jest.mock('@aglit-ai/public-api-client', () => ({
  buildRemoteSessionHeaders: ({ headers, remoteSessionToken, signingHeaders, payload }: any) => ({
    ...headers,
    ...(remoteSessionToken ? { 'X-Aglit-Remote-Session': remoteSessionToken } : {}),
    ...(payload?._aglitEncrypted ? { 'X-Aglit-Encrypted': '1' } : {}),
    ...(signingHeaders ?? {}),
  }),
  createPublicApiClient: jest.fn(() => ({
    security: mockSecurity,
  })),
  isRemoteSessionSetupRequiredReason: jest.fn((reason: string) =>
    [
      'client_key_mismatch',
      'e2e_decrypt_failed',
      'invalid_session',
      'missing_session',
      'no_encryption_key',
    ].includes(reason)
  ),
}));

jest.mock('../config/api', () => ({
  clearPublicChatAuthSessionId: jest.fn(),
  clearRemoteSessionId: jest.fn(() => {
    mockRemoteSessionId = null;
  }),
  clearRemoteSessionToken: jest.fn(() => {
    mockRemoteSessionToken = null;
  }),
  getApiBaseUrl: () => 'https://aglit.test',
  getApiUrl: (path: string) => `https://aglit.test${path}`,
  getPublicChatSessionOwnerToken: jest.fn(() => null),
  getRemoteDeviceId: jest.fn(() => mockRemoteScopeDeviceId),
  getRemotePublicApiAuthHeaders: jest.fn(() => ({ 'X-Aglit-User-Email': 'qa@example.com' })),
  getRemoteSessionBinding: jest.fn(() => {
    const raw = window.localStorage.getItem('aglit.remoteSession.binding.v1');
    return raw ? JSON.parse(raw) : null;
  }),
  getRemoteSessionClientId: jest.fn(() => 'test-client-id'),
  getRemoteSessionId: jest.fn(() => mockRemoteSessionId),
  getRemoteSessionToken: jest.fn(() => mockRemoteSessionToken),
  getRemoteUserAuthHeaders: jest.fn(() => ({ 'X-Aglit-User-Email': 'qa@example.com' })),
  REMOTE_SESSION_CLIENT_ID_STORAGE_KEY: 'aglit.remoteSession.clientId',
  REMOTE_SESSION_BINDING_STORAGE_KEY: 'aglit.remoteSession.binding.v1',
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT: 'aglit:remote-session-credentials-changed',
  REMOTE_SESSION_TOKEN_STORAGE_KEY: 'aglit.remoteSession.token',
  REMOTE_API_PREFIX: '/remote-access/api',
  setDesktopDirectUrl: jest.fn(),
  setPublicChatAuthSessionId: jest.fn(),
  setPublicChatSessionOwnerToken: jest.fn(),
  setRemoteSessionId: jest.fn((value: string) => {
    mockRemoteSessionId = value;
  }),
  setRemoteSessionBinding: jest.fn((value: unknown) => {
    if (value) {
      window.localStorage.setItem('aglit.remoteSession.binding.v1', JSON.stringify(value));
    } else {
      window.localStorage.removeItem('aglit.remoteSession.binding.v1');
    }
  }),
  setRemoteSessionToken: jest.fn((value: string) => {
    mockRemoteSessionToken = value;
  }),
  setRemoteUserEmail: jest.fn(),
}));

jest.mock('../config/remote-runtime', () => ({
  getRemoteRuntime: jest.fn(() => ({
    enabled: mockRemoteRuntimeEnabled,
    apiBasePath: '/remote-access/api',
    authReady: true,
  })),
  hasRemoteWorkspaceContext: jest.fn(() => true),
}));

jest.mock('../config/remote-route-paths', () => ({
  matchRemoteRoute: jest.fn(() => ({ page: 'new-chat', sessionId: null })),
}));

jest.mock('../stores/remoteScopeStore', () => ({
  useRemoteScopeStore: {
    getState: () => ({
      activeContext: {  resolvedAgentId: 'agent-test' },
      deviceId: mockRemoteScopeDeviceId,
    }),
  },
}));

jest.mock('../stores/remoteResolvedContextStore', () => ({
  applyRemoteResolvedContextPayload: jest.fn(),
}));
jest.mock('../stores/webChatDockStore', () => ({
  miniChatIdentityKey: (
    jest.requireActual('../stores/webChatDockStore') as typeof import('../stores/webChatDockStore')
  ).miniChatIdentityKey,
  useWebChatDockStore: { getState: () => ({ chats: mockOpenChats }) },
}));
jest.mock('../stores/sessionConversationStore', () => ({
  useSessionConversationStore: {
    getState: () => ({ getConversation: mockScopedConversationLookup }),
  },
}));
jest.mock('./scoped-remote-request', () => ({
  requestScopedRemoteJson: mockScopedRequest,
}));

jest.mock('../stores/workspaceAccessStore', () => ({
  applyWorkspaceAccessPayload: jest.fn(),
}));

jest.mock('../utils/mobileEmbed', () => ({
  detectMobileEmbed: jest.fn(() => false),
  hasMobileRemoteAuthMaterial: jest.fn(() => false),
}));

jest.mock('../utils/symmetricCrypto', () => ({
  decryptBody: jest.fn(),
  isEncryptedPayload: jest.fn(() => false),
}));

import { act, renderHook, waitFor } from '@testing-library/react';
import * as runtimeApiModule from './runtime-api';
import { useRestoredDockChats } from '../hooks/useRestoredDockChats';

import { RuntimeApiEndpoint } from '@aglit-ai/types';

import { clearRemoteSessionId, clearRemoteSessionToken } from '../config/api';
import { detectMobileEmbed, hasMobileRemoteAuthMaterial } from '../utils/mobileEmbed';
import {
  RuntimeAPI,
  detectContext,
  resetDesktopStreamStartRequestCoalescingForTests,
} from './runtime-api';

const createMockResponse = (status: number, body: unknown): Response => {
  const response = {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Unauthorized',
    headers: {
      get: (name: string) =>
        name.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null,
    },
    text: async () => JSON.stringify(body),
  } as Response;
  response.clone = () => response;
  return response;
};

describe('RuntimeAPI remote encrypted auth repair', () => {
  beforeEach(() => {
    window.dispatchEvent(
      new CustomEvent('aglit:remote-session-credentials-changed', {
        detail: { key: 'aglit.remoteSession.token' },
      })
    );
    jest.clearAllMocks();
    mockScopedConversationLookup.mockReset();
    global.fetch = jest.fn() as unknown as typeof fetch;
    resetDesktopStreamStartRequestCoalescingForTests();
    window.localStorage.clear();
    window.sessionStorage.clear();
    mockRemoteSessionToken = 'initial-token';
    mockRemoteSessionId = 'initial-session';
    mockAesKeyBase64 = 'aes-initial';
    mockAuthBootstrapCount = 0;
    mockRemoteRuntimeEnabled = true;
    mockRemoteScopeDeviceId = 'device-test';
    mockOpenChats.length = 0;
    mockOpenChats.push({
      sessionId: 'session-test',
      deviceId: 'device-test',
      agentId: 'agent-test',
    });
    (detectMobileEmbed as jest.Mock).mockReturnValue(false);
    (hasMobileRemoteAuthMaterial as jest.Mock).mockReturnValue(false);
    delete (window as Window & { ReactNativeWebView?: unknown }).ReactNativeWebView;
    window.history.replaceState({}, '', '/employees/device-test/chats/session-test');
  });

  it.each(['aglit:remote-session-credentials-changed', 'focus'])(
    'makes a fresh authorization read after %s despite the real chat cache',
    async event => {
      const chat = {
        sessionId: 'restored-session',
        agentId: 'agent-test',
        title: 'Saved chat',
        participants: [],
        deviceId: 'device-test',
      };
      const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
      const runtime = jest.spyOn(runtimeApiModule, 'getRuntimeAPI').mockReturnValue(api);
      let permitted = true;
      global.fetch = jest.fn(async () => {
        if (!permitted) throw new Error('Forbidden');
        return createMockResponse(200, {
          success: true,
          conversation: {
            id: chat.sessionId,
            agentId: chat.agentId,
            sessionContext: {
              deviceId: chat.deviceId,
            },
          },
        });
      }) as unknown as typeof fetch;
      // Populate the real coalescing cache through an ordinary caller first.
      await api.getChat(
        chat.sessionId,
        chat.agentId,
        { includeMessages: false, includeToolExecutions: false },
        chat.deviceId
      );
      const hook = renderHook(() => useRestoredDockChats([chat], 'email:qa@example.com', []));
      try {
        await waitFor(() => expect(hook.result.current).toHaveLength(1));
        permitted = false;
        if (event !== 'focus') mockRemoteSessionToken = 'revoked-token';
        await act(async () => {
          window.dispatchEvent(new CustomEvent(event));
          await Promise.resolve();
        });
        await waitFor(() =>
          expect(
            (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
              String(url).includes('/chats/restored-session?')
            )
          ).toHaveLength(3)
        );
        expect(hook.result.current).toEqual([]);
      } finally {
        hook.unmount();
        runtime.mockRestore();
      }
    }
  );

  it('does not join an older in-flight chat read during authorization revalidation', async () => {
    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    let finishOldRead!: (response: Response) => void;
    (global.fetch as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<Response>(resolve => {
          finishOldRead = resolve;
        })
    );
    const read = (revalidateAuthorization = false) =>
      api.getChat(
        'pending-session',
        'agent-test',
        { includeMessages: false, includeToolExecutions: false },
        'device-test',
        { revalidateAuthorization }
      );
    const oldRead = read();
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
    (global.fetch as jest.Mock).mockResolvedValueOnce(createMockResponse(200, { success: false }));
    try {
      await expect(read(true)).resolves.toEqual({ success: false });
      expect(global.fetch).toHaveBeenCalledTimes(2);
    } finally {
      finishOldRead(createMockResponse(200, { success: true }));
      await oldRead;
    }
  });

  it('keeps scoped remote routes on the remote API while runtime bootstrap is hydrating', () => {
    mockRemoteRuntimeEnabled = false;
    window.history.replaceState({}, '', '/');

    expect(detectContext()).toBe('remote');
  });

  it('keeps the hosted app home route on the remote API before scope hydration', () => {
    mockRemoteRuntimeEnabled = false;
    mockRemoteScopeDeviceId = null;
    window.history.replaceState({}, '', '/');

    expect(detectContext({ hostname: 'console.aglit.ai', pathname: '/' })).toBe('remote');
  });

  it('encrypts empty mutating typed requests so DELETE cleanup satisfies remote E2E enforcement', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string, init: RequestInit) => {
      if (
        String(url).includes(
          '/remote-access/api/chats/session-test/remote-desktop/webrtc/sessions/webrtc-test'
        )
      ) {
        return createMockResponse(200, {
          success: true,
        });
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    await api.requestEndpoint(RuntimeApiEndpoint.DELETE_REMOTE_DESKTOP_WEB_RTC_SESSION, {
      input: {
        sessionId: 'session-test',
        webrtcSessionId: 'webrtc-test',
        agentId: 'agent-test',
      },
      query: {
        agentId: 'agent-test',
      },
    });

    const [, init] =
      (global.fetch as jest.Mock).mock.calls.find(([url]) =>
        String(url).includes(
          '/remote-access/api/chats/session-test/remote-desktop/webrtc/sessions/webrtc-test'
        )
      ) ?? [];
    const body = JSON.parse(String(init?.body ?? '{}'));

    expect(init?.method).toBe('DELETE');
    expect((init?.headers as Record<string, string>)['X-Aglit-Encrypted']).toBe('1');
    expect(body._aglitEncrypted).toBe(true);
    expect(body.originalPayload).toEqual({});
  });

  it('uses a fixed encrypted POST for raw asset references', async () => {
    const envelope = { _aglitEncrypted: true, nonce: 'nonce', ciphertext: 'ciphertext' };
    (global.fetch as jest.Mock).mockImplementation(async () => {
      const response = createMockResponse(200, envelope);
      response.headers.get = (name: string) => name.toLowerCase() === 'x-aglit-encrypted' ? '1' : 'application/json';
      response.json = async () => envelope;
      return response;
    });
    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    await api.fetchRaw('GET', '/session-assets/agent-test/session-test/private%20file.txt');
    const [url, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(String(url)).toContain('/assets/read');
    expect(String(url)).not.toContain('private');
    expect(String(url)).not.toContain('/session-assets/');
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)._aglitEncrypted).toBe(true);
    expect(JSON.parse(options.body).originalPayload.reference).toContain('private%20file.txt');
  });

  it.each(['0', '1'])('refuses plaintext raw assets even with encryption header %s', async header => {
    (global.fetch as jest.Mock).mockImplementation(async () => {
      const response = createMockResponse(200, { data: 'private' });
      response.headers.get = (name: string) => name.toLowerCase() === 'x-aglit-encrypted' ? header : 'application/json';
      response.json = async () => ({ data: 'private' });
      return response;
    });
    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    await expect(api.fetchRaw('GET', '/session-assets/agent-test/session-test/private.txt'))
      .rejects.toThrow('Unencrypted asset response refused');
  });

  it('does not encrypt unencrypted remote reads', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string, init: RequestInit) => {
      if (String(url).includes('/remote-access/api/system/settings')) {
        return createMockResponse(200, {
          ok: true,
          method: init.method,
        });
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    const result = await api.fetchJson('GET', '/system/settings');

    expect(result).toEqual({
      ok: true,
      method: 'GET',
    });
    expect(mockSecurity.encryptPayload).not.toHaveBeenCalled();
  });

  it('retries a stale cross-tab 401 with the current credentials without repairing again', async () => {
    let requestCount = 0;
    (global.fetch as jest.Mock).mockImplementation(async (url: string, init: RequestInit) => {
      if (!String(url).includes('/remote-access/api/system/settings')) {
        throw new Error(`Unexpected fetch: ${url}`);
      }

      requestCount += 1;
      if (requestCount === 1) {
        // Ignore the request-start binding check; this assertion is specifically
        // about whether the stale 401 launches another bootstrap afterward.
        mockSecurity.authenticateAndCommitBootstrap.mockClear();
        expect((init.headers as Record<string, string>)['X-Aglit-Remote-Session']).toBe(
          'initial-token'
        );
        mockRemoteSessionToken = 'token-from-other-tab';
        mockRemoteSessionId = 'session-from-other-tab';
        mockAesKeyBase64 = 'aes-token-from-other-tab';
        window.localStorage.setItem(
          'aglit.remoteSession.binding.v1',
          JSON.stringify({
            version: 1,
            deviceId: 'device-test',
            clientInstanceId: 'test-client-id',
            sessionId: mockRemoteSessionId,
            sessionToken: mockRemoteSessionToken,
          })
        );
        return createMockResponse(401, {
          authenticated: false,
          reason: 'invalid_session',
        });
      }

      expect((init.headers as Record<string, string>)['X-Aglit-Remote-Session']).toBe(
        'token-from-other-tab'
      );
      return createMockResponse(200, { ok: true });
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });

    await expect(api.fetchJson('GET', '/system/settings')).resolves.toEqual({ ok: true });
    expect(requestCount).toBe(2);
    expect(mockSecurity.authenticateAndCommitBootstrap).not.toHaveBeenCalled();
  });

  it('adopts existing startup credentials without rotating them in a newly opened tab', async () => {
    window.dispatchEvent(
      new CustomEvent('aglit:remote-session-credentials-changed', {
        detail: { key: 'aglit.remoteSession.clientId' },
      })
    );
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (String(url).includes('/remote-access/api/auth')) {
        return createMockResponse(200, {
          authenticated: false,
          reason: 'challenge_required',
        });
      }
      if (String(url).includes('/remote-access/api/system/settings')) {
        return createMockResponse(200, { ok: true });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    await expect(api.fetchJson('GET', '/system/settings')).resolves.toEqual({ ok: true });
    await expect(api.fetchJson('GET', '/system/settings')).resolves.toEqual({ ok: true });

    expect(mockSecurity.authenticateAndCommitBootstrap).not.toHaveBeenCalled();
    expect(
      JSON.parse(window.localStorage.getItem('aglit.remoteSession.binding.v1') ?? '{}')
    ).toEqual({
      version: 1,
      deviceId: 'device-test',
      clientInstanceId: 'test-client-id',
      sessionId: 'initial-session',
      sessionToken: 'initial-token',
    });
  });

  it('suppresses repeated missing-session repairs while a device challenge is pending', async () => {
    window.dispatchEvent(
      new CustomEvent('aglit:remote-session-credentials-changed', {
        detail: { key: 'aglit.remoteSession.clientId' },
      })
    );
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (String(url).includes('/remote-access/api/auth')) {
        return createMockResponse(200, {
          authenticated: false,
          reason: 'challenge_required',
        });
      }
      if (String(url).includes('/remote-access/api/system/settings')) {
        return createMockResponse(401, {
          authenticated: false,
          reason: 'missing_session',
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    await expect(api.fetchJson('GET', '/system/settings')).rejects.toMatchObject({ status: 401 });
    await expect(api.fetchJson('GET', '/system/settings')).rejects.toMatchObject({ status: 401 });

    expect(mockSecurity.authenticateAndCommitBootstrap).toHaveBeenCalledTimes(1);
  });

  it('retries remote GET tunnel failures twice before succeeding', async () => {
    jest.useFakeTimers();
    mockRemoteSessionToken = null;
    mockRemoteSessionId = null;
    let stateRequestCount = 0;
    (global.fetch as jest.Mock).mockReset();
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (String(url).includes('/remote-access/api/auth')) {
        const next = Math.max(1, mockAuthBootstrapCount);
        return createMockResponse(200, {
          authenticated: true,
          authenticatedEmail: 'qa@example.com',
          sessionId: `session-${next}`,
          sessionToken: `token-${next}`,
          serverEncryptionPublicKey: `server-public-${next}`,
        });
      }

      if (!String(url).includes('/remote-access/api/assets/read')) {
        throw new Error(`Unexpected fetch: ${url}`);
      }

      stateRequestCount += 1;
      if (stateRequestCount <= 2) {
        return createMockResponse(502, {
          error: 'tunnel_unreachable',
          message: 'We couldn’t reach the remote tunnel for this agent.',
        });
      }
      const response = createMockResponse(200, { _aglitEncrypted: true, decrypted: { ok: true } });
      response.headers.get = (name: string) => name.toLowerCase() === 'x-aglit-encrypted' ? '1' : 'application/json';
      return response;
    });

    try {
      const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
      const request = api.fetchJson(
        'GET',
        "/session-assets/sessions/session-test/live-streams/state.json"
      );

      // The device-wide cooldown also applies between fixed-route asset retries.
      await jest.advanceTimersByTimeAsync(30_000);

      await expect(request).resolves.toEqual({ ok: true });
      expect(stateRequestCount).toBe(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not retry WebRTC input tunnel failures to avoid duplicate input events', async () => {
    (global.fetch as jest.Mock).mockReset();
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse(502, {
        error: 'tunnel_unreachable',
        message: 'We couldn’t reach the remote tunnel for this agent.',
      })
    );

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    const response = await api.fetchRaw('POST', '/chats/session-test/remote-desktop/webrtc/input', {
      type: 'click',
      agentId: 'agent-test',
    });

    expect(response.status).toBe(502);
    const inputCalls = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
      String(url).includes('/remote-access/api/chats/session-test/remote-desktop/webrtc/input')
    );
    expect(inputCalls).toHaveLength(1);
  });

  it('does not repair raw validation failures and scopes the request to its session', async () => {
    let assetRequestReturned = false;
    let postFailureAuthRequests = 0;
    (global.fetch as jest.Mock).mockReset();
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (String(url).includes('/remote-access/api/auth')) {
        if (assetRequestReturned) {
          postFailureAuthRequests += 1;
        }
        return createMockResponse(200, {
          authenticated: true,
          authenticatedEmail: 'qa@example.com',
          sessionId: 'session-auth',
          sessionToken: 'token-auth',
          serverEncryptionPublicKey: 'server-public-auth',
        });
      }

      if (String(url).includes('/assets/read')) {
        assetRequestReturned = true;
        return createMockResponse(400, {
          error: 'Bad Request',
          message: 'Could not determine agent. Ensure agentId is provided.',
          code: 'AGENT_RESOLUTION_FAILED',
        });
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    const response = await api.fetchRaw(
      'GET',
      '/session-assets/sessions/session-test/browsers/browser-test/frame.png'
    );

    expect(response.status).toBe(400);
    expect(postFailureAuthRequests).toBe(0);
    const assetCall = (global.fetch as jest.Mock).mock.calls.find(([url]) =>
      String(url).includes('/assets/read')
    );
    expect(assetCall?.[1].headers['X-Aglit-Runtime-Session-Id']).toBe('session-test');
  });

  it('does not sign the public remote auth endpoint before key bootstrap exists', async () => {
    mockSecurity.getSigningHeaders.mockClear();
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (String(url).includes('/remote-access/api/auth')) {
        return createMockResponse(401, {
          requiresEmail: true,
          message: 'Authentication required',
        });
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    await expect(api.checkAuth()).rejects.toMatchObject({ status: 401 });

    expect(mockSecurity.getSigningHeaders).not.toHaveBeenCalled();
  });

  it('clears only corrupt remote session state when a token has no signing key', async () => {
    mockSecurity.hasSigningKey.mockResolvedValueOnce(false);
    const authRequiredEvents: unknown[] = [];
    window.addEventListener('remoteSessionAuthRequired', event => {
      authRequiredEvents.push((event as CustomEvent).detail);
    });
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      throw new Error(`Unexpected fetch with corrupt remote session: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    await expect(api.fetchJson('GET', '/system/settings')).rejects.toMatchObject({
      status: 401,
      body: { reason: 'missing_signing_key' },
    });

    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockSecurity.authenticateAndCommitBootstrap).not.toHaveBeenCalled();
    expect(clearRemoteSessionToken).toHaveBeenCalledTimes(1);
    expect(clearRemoteSessionId).toHaveBeenCalledTimes(1);
    expect(mockSecurity.clearDerivedKeyCache).toHaveBeenCalledTimes(1);
    expect(authRequiredEvents).toEqual([{ source: 'runtime-api', reason: 'missing_signing_key' }]);
  });

  it('does not clear a valid mobile bridge signed session when no IndexedDB signing key exists', async () => {
    (detectMobileEmbed as jest.Mock).mockReturnValue(true);
    (hasMobileRemoteAuthMaterial as jest.Mock).mockReturnValue(true);
    (global.fetch as jest.Mock).mockImplementation(async () =>
      createMockResponse(200, { settings: { ok: true } })
    );

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    await expect(api.fetchJson('GET', '/system/settings')).resolves.toEqual({
      settings: { ok: true },
    });

    expect(mockSecurity.hasSigningKey).not.toHaveBeenCalled();
    expect(clearRemoteSessionToken).not.toHaveBeenCalled();
    expect(clearRemoteSessionId).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('does not clear remote session state when signing key inspection fails', async () => {
    mockSecurity.hasSigningKey.mockRejectedValueOnce(new Error('IndexedDB unavailable'));
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      throw new Error(`Unexpected fetch after signing inspection failure: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    await expect(api.fetchJson('GET', '/system/settings')).rejects.toMatchObject({
      status: 503,
      body: { reason: 'signing_key_inspection_failed' },
    });

    expect(global.fetch).not.toHaveBeenCalled();
    expect(clearRemoteSessionToken).not.toHaveBeenCalled();
    expect(clearRemoteSessionId).not.toHaveBeenCalled();
    expect(mockSecurity.clearDerivedKeyCache).not.toHaveBeenCalled();
  });

  it('repairs and retries an encrypted client_key_mismatch response for tools/execute', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string, init: RequestInit) => {
      if (String(url).includes('/remote-access/api/auth')) {
        const next = Math.max(1, mockAuthBootstrapCount);
        return createMockResponse(200, {
          authenticated: true,
          authenticatedEmail: 'qa@example.com',
          sessionId: `session-${next}`,
          sessionToken: `token-${next}`,
          serverEncryptionPublicKey: `server-public-${next}`,
        });
      }

      if (String(url).includes('/remote-access/api/tools/execute')) {
        const body = JSON.parse(String(init.body ?? '{}'));
        if (
          init.headers &&
          (init.headers as Record<string, string>)['X-Aglit-Remote-Session'] === 'initial-token'
        ) {
          return createMockResponse(401, {
            _aglitEncrypted: true,
            algorithm: 'AES-256-GCM',
            nonce: 'response-nonce-1',
            ciphertext: 'response-ciphertext-1',
            decrypted: {
              authenticated: false,
              requiresTwoFactor: true,
              reason: 'client_key_mismatch',
              message: 'Encrypted payload could not be decrypted with the active session key.',
            },
          });
        }
        return createMockResponse(200, {
          _aglitEncrypted: true,
          algorithm: 'AES-256-GCM',
          nonce: 'response-nonce-2',
          ciphertext: 'response-ciphertext-2',
          decrypted: {
            jsonrpc: '2.0',
            id: 'tool:1',
            result: { ok: true, encryptedRequestNonce: body.nonce },
          },
        });
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    const result = await api.executeTool(
      {
        jsonrpc: '2.0',
        id: 'tool:1',
        method: 'tools/call',
        params: {
          name: 'p1_task',
          arguments: { action: 'run', taskId: 'task-test' },
        },
        context: { agentId: 'agent-test' },
        _meta: { stream: false },
      },
      'agent-test',
      'device-test'
    );

    const toolCalls = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
      String(url).includes('/remote-access/api/tools/execute')
    );
    expect(toolCalls).toHaveLength(2);
    expect(toolCalls[0][1].headers['X-Aglit-Remote-Session']).toBe('initial-token');
    expect(toolCalls[1][1].headers['X-Aglit-Remote-Session']).toBe('token-1');
    expect(JSON.parse(toolCalls[0][1].body).nonce).toBe('nonce-initial-token');
    expect(JSON.parse(toolCalls[1][1].body).nonce).toBe('nonce-token-1');
    expect(result).toEqual({
      jsonrpc: '2.0',
      id: 'tool:1',
      result: { ok: true, encryptedRequestNonce: 'nonce-token-1' },
    });
  });

  it('repairs and retries an encrypted missing_session response for tools/execute', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string, init: RequestInit) => {
      if (String(url).includes('/remote-access/api/auth')) {
        const next = Math.max(1, mockAuthBootstrapCount);
        return createMockResponse(200, {
          authenticated: true,
          authenticatedEmail: 'qa@example.com',
          sessionId: `session-${next}`,
          sessionToken: `token-${next}`,
          serverEncryptionPublicKey: `server-public-${next}`,
        });
      }

      if (String(url).includes('/remote-access/api/tools/execute')) {
        const body = JSON.parse(String(init.body ?? '{}'));
        if (
          init.headers &&
          (init.headers as Record<string, string>)['X-Aglit-Remote-Session'] === 'initial-token'
        ) {
          return createMockResponse(401, {
            authenticated: false,
            requiresTwoFactor: false,
            reason: 'missing_session',
            message: 'Remote session is required to decrypt payload.',
          });
        }
        return createMockResponse(200, {
          _aglitEncrypted: true,
          algorithm: 'AES-256-GCM',
          nonce: 'response-nonce-ok',
          ciphertext: 'response-ciphertext-ok',
          decrypted: {
            jsonrpc: '2.0',
            id: 'tool:1',
            result: { ok: true, encryptedRequestNonce: body.nonce },
          },
        });
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    const result = await api.executeTool(
      {
        jsonrpc: '2.0',
        id: 'tool:1',
        method: 'tools/call',
        params: {
          name: 'p1_task',
          arguments: { action: 'run', taskId: 'task-test' },
        },
        context: { agentId: 'agent-test' },
        _meta: { stream: false },
      },
      'agent-test',
      'device-test'
    );

    const toolCalls = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
      String(url).includes('/remote-access/api/tools/execute')
    );
    expect(toolCalls).toHaveLength(2);
    expect(toolCalls[0][1].headers['X-Aglit-Remote-Session']).toBe('initial-token');
    expect(toolCalls[1][1].headers['X-Aglit-Remote-Session']).toBe('token-1');
    expect(JSON.parse(toolCalls[0][1].body).nonce).toBe('nonce-initial-token');
    expect(JSON.parse(toolCalls[1][1].body).nonce).toBe('nonce-token-1');
    expect(mockSecurity.authenticateAndCommitBootstrap).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      jsonrpc: '2.0',
      id: 'tool:1',
      result: { ok: true, encryptedRequestNonce: 'nonce-token-1' },
    });
  });

  it('repairs a genuine missing_session once and completes the encrypted approval POST', async () => {
    let approvalAttempt = 0;
    (global.fetch as jest.Mock).mockImplementation(async (url: string, init: RequestInit) => {
      if (String(url).includes('/remote-access/api/auth')) {
        const next = Math.max(1, mockAuthBootstrapCount);
        return createMockResponse(200, {
          authenticated: true,
          authenticatedEmail: 'qa@example.com',
          sessionId: `session-${next}`,
          sessionToken: `token-${next}`,
          serverEncryptionPublicKey: `server-public-${next}`,
        });
      }

      if (String(url).includes('/remote-access/api/tools/approval/approval-test/approve')) {
        approvalAttempt += 1;
        const body = JSON.parse(String(init.body ?? '{}'));
        expect(body._aglitEncrypted).toBe(true);
        expect(body.originalPayload).toEqual({
          agentId: 'agent-test',
          targetSessionId: 'session-test',
        });
        if (approvalAttempt === 1) {
          expect((init.headers as Record<string, string>)['X-Aglit-Remote-Session']).toBe(
            'initial-token'
          );
          return createMockResponse(401, {
            authenticated: false,
            reason: 'missing_session',
          });
        }
        expect((init.headers as Record<string, string>)['X-Aglit-Remote-Session']).toBe('token-1');
        expect(body.nonce).toBe('nonce-token-1');
        return createMockResponse(200, {
          success: true,
          toolExecutionId: 'approval-test',
          status: 'approved',
        });
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    await expect(
      api.approvePendingTool('approval-test', {
        agentId: 'agent-test',
        sessionId: 'session-test',
      })
    ).resolves.toMatchObject({ success: true, status: 'approved' });

    expect(approvalAttempt).toBe(2);
    expect(mockSecurity.authenticateAndCommitBootstrap).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['another employee', 'device-owner'],
    ['selected employee', 'device-test'],
  ])(
    'authenticates a restored chat on %s with its complete scope',
    async (_label, deviceId) => {
      const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { subtle: {} } });
      try {
        (global.fetch as jest.Mock).mockResolvedValue(
          createMockResponse(200, { success: true, conversation: { id: 'saved-chat' } })
        );
        const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
        await api.getChat(
          'saved-chat',
          'agent-owner',
          { includeMessages: false },
          deviceId,
          { revalidateAuthorization: true }
        );
        if (deviceId !== mockRemoteScopeDeviceId) {
          expect(mockScopedRequest).toHaveBeenCalledTimes(1);
          const [scope, path, method] = mockScopedRequest.mock.calls[0];
          expect(scope).toEqual({ deviceId });
          expect(path).toContain(`deviceId=${deviceId}`);
          expect(new URL(String(path), 'https://example.com').searchParams.get('agentId')).toBe('agent-owner');
          expect(method).toBe('GET');
          expect(global.fetch).not.toHaveBeenCalled();
        } else {
          expect(mockScopedRequest).not.toHaveBeenCalled();
          expect(global.fetch).toHaveBeenCalledTimes(1);
          const [path, init] = (global.fetch as jest.Mock).mock.calls[0];
          expect(new URL(String(path)).searchParams.get('deviceId')).toBe(deviceId);
          expect(new URL(String(path)).searchParams.get('agentId')).toBe('agent-owner');
          expect(init.method).toBe('GET');
          expect(init.headers['X-Aglit-Remote-Session']).toBe('initial-token');
        }
      } finally {
        if (originalCrypto) Object.defineProperty(globalThis, 'crypto', originalCrypto);
      }
    }
  );

  it('routes approval and rejection to the saved chat owner after the selected device changes', async () => {
    mockOpenChats[0].deviceId = 'device-owner';
    mockOpenChats[0].agentId = 'agent-owner';
    mockRemoteScopeDeviceId = 'device-other';
    const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: { subtle: {} },
    });
    try {
      const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-selected' });

      await api.approvePendingTool('approval-test', {
        agentId: 'agent-owner',
        sessionId: 'session-test',
      });
      mockRemoteScopeDeviceId = 'device-third';
      await api.rejectPendingTool('approval-test', {
        agentId: 'agent-owner',
        sessionId: 'session-test',
        reason: 'Not authorized',
      });

      expect(mockScopedRequest).toHaveBeenCalledTimes(2);
      for (const [scope, path, method, body] of mockScopedRequest.mock.calls) {
        expect(scope).toEqual({ deviceId: 'device-owner',  });
        expect(path).toContain('deviceId=device-owner');
        expect(path).not.toContain('deviceId=device-other');
        expect(path).not.toContain('deviceId=device-third');
        expect(method).toBe('POST');
        expect(body).toMatchObject({ agentId: 'agent-owner', targetSessionId: 'session-test' });
      }
      expect(mockScopedRequest.mock.calls[1][1]).toContain('/reject');
      expect(mockScopedRequest.mock.calls[1][3]).toMatchObject({ reason: 'Not authorized' });
    } finally {
      if (originalCrypto) Object.defineProperty(globalThis, 'crypto', originalCrypto);
    }
  });

  it('refuses unbound or mismatched cross-device approval before requesting a device', async () => {
    mockOpenChats.length = 0;
    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    await expect(
      api.approvePendingTool('approval-test', {
        agentId: 'agent-test',
        sessionId: 'unknown-session',
      })
    ).rejects.toThrow('saved chat owner');
    await expect(
      api.rejectPendingTool('approval-test', {
        agentId: 'agent-test',
        sessionId: 'unknown-session',
        reason: 'No',
      })
    ).rejects.toThrow('saved chat owner');
    expect(mockScopedRequest).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('routes an explicit hydrated owner without a dock descriptor and keeps session scope in the body', async () => {
    mockOpenChats.length = 0;
    const ownerScope = {
      deviceId: 'owner-device',
      agentId: 'agent-owner',
    };
    mockScopedConversationLookup.mockImplementation((sessionId: string, scope: unknown) =>
      sessionId === 'session-test' && JSON.stringify(scope) === JSON.stringify(ownerScope)
        ? { id: sessionId, agentId: ownerScope.agentId, sessionContext: ownerScope }
        : null
    );
    const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { subtle: {} } });
    try {
      const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-selected' });
      await api.approvePendingTool('approval-test', {
        agentId: 'agent-owner',
        sessionId: 'session-test',
        ownerScope,
      });
      await api.rejectPendingTool('approval-test', {
        agentId: 'agent-owner',
        sessionId: 'session-test',
        reason: 'No',
        ownerScope,
      });
      for (const [scope, path, method, body] of mockScopedRequest.mock.calls) {
        expect(scope).toEqual({ deviceId: 'owner-device',  });
        expect(path).toContain('deviceId=owner-device');
        expect(method).toBe('POST');
        expect(body).toMatchObject({ agentId: 'agent-owner', targetSessionId: 'session-test' });
        expect(body).not.toHaveProperty('ownerScope');
      }
      expect(mockScopedRequest).toHaveBeenCalledTimes(2);
    } finally {
      if (originalCrypto) Object.defineProperty(globalThis, 'crypto', originalCrypto);
    }
  });

  it('does not substitute the selected employee for an omitted approval owner', async () => {
    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-selected' });
    await expect(
      api.approvePendingTool('approval-test', { sessionId: 'session-test' })
    ).rejects.toThrow('Agent ID is required');
    await expect(
      api.rejectPendingTool('approval-test', { sessionId: 'session-test', reason: 'No' })
    ).rejects.toThrow('Agent ID is required');
    await expect(api.approveAllPendingTools('session-test')).rejects.toThrow(
      'Agent ID is required'
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('repairs and retries desktop stream start after web remote invalid_session', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string, init: RequestInit) => {
      if (String(url).includes('/remote-access/api/auth')) {
        const next = Math.max(1, mockAuthBootstrapCount);
        return createMockResponse(200, {
          authenticated: true,
          authenticatedEmail: 'qa@example.com',
          sessionId: `session-${next}`,
          sessionToken: `token-${next}`,
          serverEncryptionPublicKey: `server-public-${next}`,
        });
      }

      if (
        String(url).includes('/remote-access/api/chats/session-test/live-streams/desktop/start')
      ) {
        if (
          init.headers &&
          (init.headers as Record<string, string>)['X-Aglit-Remote-Session'] === 'initial-token'
        ) {
          return createMockResponse(401, {
            authenticated: false,
            requiresTwoFactor: false,
            reason: 'invalid_session',
          });
        }

        return createMockResponse(200, {
          success: true,
          streamId: 'display-1',
          displayId: 1,
          streamTransport: 'webrtc',
        });
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    const result = await api.requestEndpoint(RuntimeApiEndpoint.START_DESKTOP_LIVE_STREAM, {
      input: {
        sessionId: 'session-test',
        displayId: 1,
        streamTransport: 'webrtc',
        agentId: 'agent-test',
      },
      query: {
        agentId: 'agent-test',
        deviceId: 'device-test',
      },
    });

    const startCalls = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
      String(url).includes('/remote-access/api/chats/session-test/live-streams/desktop/start')
    );
    const authCalls = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
      String(url).includes('/remote-access/api/auth')
    );
    expect(startCalls).toHaveLength(2);
    expect(authCalls).toHaveLength(1);
    expect(authCalls[0][1].headers['X-Aglit-Runtime-Session-Id']).toBe('session-test');
    expect(startCalls[0][1].headers['X-Aglit-Remote-Session']).toBe('initial-token');
    expect(startCalls[1][1].headers['X-Aglit-Remote-Session']).toBe('token-1');
    expect(JSON.parse(startCalls[0][1].body).nonce).toBe('nonce-initial-token');
    expect(JSON.parse(startCalls[1][1].body).nonce).toBe('nonce-token-1');
    expect(mockSecurity.authenticateAndCommitBootstrap).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      success: true,
      streamId: 'display-1',
      displayId: 1,
      streamTransport: 'webrtc',
    });
  });

  it('coalesces duplicate desktop start requests across mounted chat surfaces', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (
        String(url).includes(
          '/remote-access/api/chats/session-coalesced/live-streams/desktop/start'
        )
      ) {
        return createMockResponse(200, {
          success: true,
          streamId: 'display-1',
          displayId: 1,
          streamTransport: 'webrtc',
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const request = (api: RuntimeAPI, reason: string, includeDevice: boolean) =>
      api.requestEndpoint(RuntimeApiEndpoint.START_DESKTOP_LIVE_STREAM, {
        input: {
          sessionId: 'session-coalesced',
          displayId: 1,
          streamTransport: 'webrtc',
          agentId: 'agent-test',
          reason,
        },
        query: {
          ...(includeDevice ? { deviceId: 'device-test' } : {}),
        },
      });

    const [first, second] = await Promise.all([
      request(
        new RuntimeAPI({ context: 'remote', agentId: 'agent-test' }),
        'New chat shell autostart',
        true
      ),
      request(
        new RuntimeAPI({ context: 'remote', agentId: 'agent-test' }),
        'Chat dialog autostart',
        false
      ),
    ]);
    const immediateFollowUp = await request(
      new RuntimeAPI({ context: 'remote', agentId: 'agent-test' }),
      'Selected desktop preview mount',
      false
    );

    const startCalls = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
      String(url).includes('/remote-access/api/chats/session-coalesced/live-streams/desktop/start')
    );
    expect(startCalls).toHaveLength(1);
    expect(first).toEqual(second);
    expect(second).toEqual(immediateFollowUp);
  });

  it('authenticates a fresh chat permission read against the chat runtime generation', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis.crypto, 'subtle');
    Object.defineProperty(globalThis.crypto, 'subtle', { configurable: true, value: {} });
    try {
      await new RuntimeAPI({ context: 'remote', agentId: 'agent-test' }).getChat(
        'retained-runtime-chat', 'agent-test', { includeMessages: false }, 'device-test',
        { revalidateAuthorization: true, timeoutMs: 8000 }
      );
      expect(mockScopedRequest).toHaveBeenCalledWith(
        { deviceId: 'device-test' }, expect.stringContaining('/chats/retained-runtime-chat?'),
        'GET', undefined, { sessionId: 'retained-runtime-chat', cache: 'no-store', timeoutMs: 8000 }
      );
    } finally {
      if (descriptor) Object.defineProperty(globalThis.crypto, 'subtle', descriptor);
      else delete (globalThis.crypto as any).subtle;
    }
  });

  it('coalesces identical bounded chat reads across mounted surfaces', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (String(url).includes('/remote-access/api/chats/session-chat-read?')) {
        return createMockResponse(200, {
          success: true,
          conversation: { id: 'session-chat-read', messages: [] },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const read = () =>
      new RuntimeAPI({ context: 'remote', agentId: 'agent-test' }).getChat(
        'session-chat-read',
        'agent-test',
        {
          includeMessages: true,
          includeToolExecutions: true,
          includeFullToolData: false,
          messageLimit: 40,
          messageOffset: 0,
          toolExecutionLimit: 40,
          toolExecutionOffset: 0,
        }
      );

    const [first, second] = await Promise.all([read(), read()]);
    const immediateFollowUp = await read();
    const chatCalls = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
      String(url).includes('/remote-access/api/chats/session-chat-read?')
    );
    expect(chatCalls).toHaveLength(1);
    expect(first).toEqual(second);
    expect(second).toEqual(immediateFollowUp);
  });

  it('repairs and retries desktop stream start after opaque protected remote 401', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string, init: RequestInit) => {
      if (String(url).includes('/remote-access/api/auth')) {
        const next = Math.max(1, mockAuthBootstrapCount);
        return createMockResponse(200, {
          authenticated: true,
          authenticatedEmail: 'qa@example.com',
          sessionId: `session-${next}`,
          sessionToken: `token-${next}`,
          serverEncryptionPublicKey: `server-public-${next}`,
        });
      }

      if (
        String(url).includes('/remote-access/api/chats/session-test/live-streams/desktop/start')
      ) {
        if (
          init.headers &&
          (init.headers as Record<string, string>)['X-Aglit-Remote-Session'] === 'initial-token'
        ) {
          return createMockResponse(401, {
            authenticated: false,
            error: 'Unauthorized',
          });
        }

        return createMockResponse(200, {
          success: true,
          streamId: 'display-1',
          displayId: 1,
          streamTransport: 'webrtc',
        });
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    const result = await api.requestEndpoint(RuntimeApiEndpoint.START_DESKTOP_LIVE_STREAM, {
      input: {
        sessionId: 'session-test',
        displayId: 1,
        streamTransport: 'webrtc',
        agentId: 'agent-test',
      },
      query: {
        agentId: 'agent-test',
        deviceId: 'device-test',
      },
    });

    const startCalls = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
      String(url).includes('/remote-access/api/chats/session-test/live-streams/desktop/start')
    );
    expect(startCalls).toHaveLength(2);
    expect(startCalls[0][1].headers['X-Aglit-Remote-Session']).toBe('initial-token');
    expect(startCalls[1][1].headers['X-Aglit-Remote-Session']).toBe('token-1');
    expect(mockSecurity.authenticateAndCommitBootstrap).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      success: true,
      streamId: 'display-1',
      displayId: 1,
      streamTransport: 'webrtc',
    });
  });

  it('does not replay signed tool execution after a transient tunnel failure', async () => {
    let toolAttempt = 0;
    (global.fetch as jest.Mock).mockImplementation(async (url: string, init: RequestInit) => {
      if (String(url).includes('/remote-access/api/tools/execute')) {
        toolAttempt += 1;
        const body = JSON.parse(String(init.body ?? '{}'));
        if (toolAttempt === 1) {
          return createMockResponse(502, {
            code: 'tunnel_unreachable',
            message: 'We couldn’t reach the remote tunnel for this agent.',
          });
        }
        return createMockResponse(200, {
          _aglitEncrypted: true,
          algorithm: 'AES-256-GCM',
          nonce: 'response-nonce-ok',
          ciphertext: 'response-ciphertext-ok',
          decrypted: {
            jsonrpc: '2.0',
            id: 'tool:1',
            result: { ok: true, encryptedRequestNonce: body.nonce },
          },
        });
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    await expect(
      api.executeTool(
        {
          jsonrpc: '2.0',
          id: 'tool:1',
          method: 'tools/call',
          params: {
            name: 'p1_terminal',
            arguments: { action: 'view' },
          },
          context: { agentId: 'agent-test' },
          _meta: { stream: false },
        },
        'agent-test',
        'device-test'
      )
    ).rejects.toBeDefined();

    const toolCalls = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
      String(url).includes('/remote-access/api/tools/execute')
    );
    expect(toolCalls).toHaveLength(1);
    expect(mockSecurity.encryptPayload).toHaveBeenCalledTimes(1);
    expect(mockSecurity.getSigningHeaders).toHaveBeenCalledTimes(1);
  });

  it('does not retry a transient tunnel failure after its request signal aborts', async () => {
    const controller = new AbortController();
    (global.fetch as jest.Mock).mockImplementation(async () => {
      controller.abort(new DOMException('Remote authentication timed out.', 'TimeoutError'));
      return createMockResponse(503, {
        code: 'tunnel_unreachable',
        message: 'The runtime is unavailable.',
      });
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    await expect(
      api.fetchJson('GET', '/remote-access/api/chats/session-test', undefined, {
        signal: controller.signal,
      })
    ).rejects.toMatchObject({
      name: 'TimeoutError',
      message: 'Remote authentication timed out.',
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('bootstraps mobile remote auth instead of replaying stale material after encrypted response decrypt failure', async () => {
    (detectMobileEmbed as jest.Mock).mockReturnValue(true);
    (hasMobileRemoteAuthMaterial as jest.Mock).mockReturnValue(true);
    (
      window as Window & { ReactNativeWebView?: { postMessage?: (value: string) => void } }
    ).ReactNativeWebView = {
      postMessage: jest.fn(() => {
        window.dispatchEvent(
          new CustomEvent('aglitMobileBridgeRuntimeUpdated', {
            detail: { source: 'test-native-material' },
          })
        );
      }),
    };

    (global.fetch as jest.Mock).mockImplementation(async (url: string, init: RequestInit) => {
      if (String(url).includes('/remote-access/api/auth')) {
        const next = Math.max(1, mockAuthBootstrapCount);
        return createMockResponse(200, {
          authenticated: true,
          authenticatedEmail: 'qa@example.com',
          sessionId: `session-${next}`,
          sessionToken: `token-${next}`,
          serverEncryptionPublicKey: `server-public-${next}`,
        });
      }

      if (String(url).includes('/remote-access/api/tools/execute')) {
        const body = JSON.parse(String(init.body ?? '{}'));
        if (
          init.headers &&
          (init.headers as Record<string, string>)['X-Aglit-Remote-Session'] === 'initial-token'
        ) {
          return createMockResponse(200, {
            _aglitEncrypted: true,
            algorithm: 'AES-256-GCM',
            nonce: 'response-nonce-stale',
            ciphertext: 'response-ciphertext-stale',
            alwaysFailDecrypt: true,
          });
        }
        return createMockResponse(200, {
          _aglitEncrypted: true,
          algorithm: 'AES-256-GCM',
          nonce: 'response-nonce-ok',
          ciphertext: 'response-ciphertext-ok',
          decrypted: {
            jsonrpc: '2.0',
            id: 'tool:1',
            result: { ok: true, encryptedRequestNonce: body.nonce },
          },
        });
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    const result = await api.executeTool(
      {
        jsonrpc: '2.0',
        id: 'tool:1',
        method: 'tools/call',
        params: {
          name: 'p1_task',
          arguments: { action: 'run', taskId: 'task-test' },
        },
        context: { agentId: 'agent-test' },
        _meta: { stream: false },
      },
      'agent-test',
      'device-test'
    );

    const toolCalls = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
      String(url).includes('/remote-access/api/tools/execute')
    );
    const authCalls = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
      String(url).includes('/remote-access/api/auth')
    );
    expect(authCalls).toHaveLength(1);
    expect(toolCalls).toHaveLength(2);
    expect(toolCalls[0][1].headers['X-Aglit-Remote-Session']).toBe('initial-token');
    expect(toolCalls[1][1].headers['X-Aglit-Remote-Session']).toBe('token-1');
    expect(result).toEqual({
      jsonrpc: '2.0',
      id: 'tool:1',
      result: { ok: true, encryptedRequestNonce: 'nonce-token-1' },
    });
  });

  it('repairs and retries when an encrypted 200 response cannot be decrypted', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string, init: RequestInit) => {
      if (String(url).includes('/remote-access/api/auth')) {
        const next = Math.max(1, mockAuthBootstrapCount);
        return createMockResponse(200, {
          authenticated: true,
          authenticatedEmail: 'qa@example.com',
          sessionId: `session-${next}`,
          sessionToken: `token-${next}`,
          serverEncryptionPublicKey: `server-public-${next}`,
        });
      }

      if (String(url).includes('/remote-access/api/tools/execute')) {
        const body = JSON.parse(String(init.body ?? '{}'));
        if (
          init.headers &&
          (init.headers as Record<string, string>)['X-Aglit-Remote-Session'] === 'initial-token'
        ) {
          return createMockResponse(200, {
            _aglitEncrypted: true,
            algorithm: 'AES-256-GCM',
            nonce: 'response-nonce-drifted',
            ciphertext: 'response-ciphertext-drifted',
            failDecryptFor: 'aes-initial',
            alwaysFailDecrypt: true,
          });
        }
        return createMockResponse(200, {
          _aglitEncrypted: true,
          algorithm: 'AES-256-GCM',
          nonce: 'response-nonce-ok',
          ciphertext: 'response-ciphertext-ok',
          decrypted: {
            jsonrpc: '2.0',
            id: 'tool:1',
            result: { ok: true, encryptedRequestNonce: body.nonce },
          },
        });
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    const api = new RuntimeAPI({ context: 'remote', agentId: 'agent-test' });
    const result = await api.executeTool(
      {
        jsonrpc: '2.0',
        id: 'tool:1',
        method: 'tools/call',
        params: {
          name: 'p1_task',
          arguments: { action: 'run', taskId: 'task-test' },
        },
        context: { agentId: 'agent-test' },
        _meta: { stream: false },
      },
      'agent-test',
      'device-test'
    );

    const toolCalls = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
      String(url).includes('/remote-access/api/tools/execute')
    );
    expect(toolCalls).toHaveLength(2);
    expect(toolCalls[0][1].headers['X-Aglit-Remote-Session']).toBe('initial-token');
    expect(toolCalls[1][1].headers['X-Aglit-Remote-Session']).toBe('token-1');
    expect(result).toEqual({
      jsonrpc: '2.0',
      id: 'tool:1',
      result: { ok: true, encryptedRequestNonce: 'nonce-token-1' },
    });
  });
});
