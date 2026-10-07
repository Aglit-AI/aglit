import {
  getRemotePublicApiAuthHeaders,
  getRemoteSessionClientId,
  getRemoteSessionToken,
  getRemoteSessionId,
  getRemoteSessionBinding,
  setRemoteSessionBinding,
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT,
  setPublicChatAuthSessionId,
  setRemoteSessionToken,
} from './api-auth-storage';

jest.mock('../stores/remoteScopeStore', () => ({
  useRemoteScopeStore: {
    getState: () => ({
      activeContext: {  },
      enabled: true,
    }),
  },
}));

jest.mock('./remote-route-paths', () => ({
  REMOTE_DEVICE_PATH_PREFIX: '/devices',
  isRemoteChatRoutePath: jest.fn(() => true),
  isRemoteDevHostLocation: jest.fn(() => false),
  isRemoteDeviceRoutePath: jest.fn(() => true),
  isRemoteBrowserRoutePath: jest.fn(() => false),
  matchRemoteRoute: jest.fn(() => ({ matched: true })),
}));

jest.mock('./remote-runtime', () => ({
  getRemoteRuntime: jest.fn(() => ({
    enabled: true,
    apiBasePath: '/remote-access/api',
    authReady: true,
  })),
  isUserRemoteRuntime: jest.fn(() => false),
}));

describe('remote public API auth headers', () => {
  it('binds credentials to employee, client and session without a workspace selector', () => {
    const binding = {
      version: 1 as const,
      deviceId: 'device-test',
      clientInstanceId: 'client-test',
      sessionId: 'session-test',
      sessionToken: 'token-test',
    };
    setRemoteSessionBinding(binding);
    expect(getRemoteSessionBinding()).toEqual(binding);
    setRemoteSessionBinding({ ...binding,  });
    expect(getRemoteSessionBinding()).toEqual(binding);
    localStorage.setItem('aglit.remoteSession.binding.v1', JSON.stringify({ ...binding, deviceId: '' }));
    expect(getRemoteSessionBinding()).toBeNull();
  });
  beforeEach(() => {
    window.history.replaceState({}, '', '/employees/device-test/chats');
    document.cookie = 'aglit_public_chat_session=; Max-Age=0; path=/';
    document.cookie = 'aglit_csrf_token=; Max-Age=0; path=/';
    localStorage.clear();
    delete (window as any).__AGLIT_REMOTE_CLIENT_ID__;
    delete (window as any).__AGLIT_REMOTE_SESSION_TOKEN__;
    delete (window as Window & { ReactNativeWebView?: unknown }).ReactNativeWebView;
  });

  it('attaches remote public session and CSRF headers for generated public API calls', () => {
    setPublicChatAuthSessionId('remote-session-test');
    document.cookie = 'aglit_csrf_token=csrf-test; path=/';

    expect(getRemotePublicApiAuthHeaders()).toEqual(
      expect.objectContaining({
        'x-aglit-public-chat-session': 'remote-session-test',
        'X-AGLIT-CSRF': 'csrf-test',
      })
    );
  });

  it('hands the public auth session to the native mobile bridge', () => {
    const postMessage = jest.fn();
    (
      window as Window & { ReactNativeWebView?: { postMessage: (value: string) => void } }
    ).ReactNativeWebView = { postMessage };

    setPublicChatAuthSessionId('remote-session-test');

    expect(postMessage).toHaveBeenCalledWith(
      JSON.stringify({ type: 'publicAuthSessionId', sessionId: 'remote-session-test' })
    );
  });

  it('adopts newer shared remote credentials over stale per-tab caches', () => {
    window.localStorage.setItem('aglit.remoteSession.clientId', 'shared-client');
    (window as any).__AGLIT_REMOTE_CLIENT_ID__ = 'stale-tab-client';
    setRemoteSessionToken('shared-token');
    (window as any).__AGLIT_REMOTE_SESSION_TOKEN__ = 'stale-tab-token';

    expect(getRemoteSessionClientId()).toBe('shared-client');
    expect(getRemoteSessionToken()).toBe('shared-token');
    expect((window as any).__AGLIT_REMOTE_CLIENT_ID__).toBe('shared-client');
    expect((window as any).__AGLIT_REMOTE_SESSION_TOKEN__).toBe('shared-token');
  });

  it.each([
    ['token', '__AGLIT_REMOTE_SESSION_TOKEN__', getRemoteSessionToken],
    ['sessionId', '__AGLIT_REMOTE_SESSION_ID__', getRemoteSessionId],
    ['clientId', '__AGLIT_REMOTE_CLIENT_ID__', getRemoteSessionClientId],
  ] as const)('notifies %s adoption once when a listener reads credentials synchronously', (key, cacheKey, read) => {
    localStorage.setItem(`aglit.remoteSession.${key}`, 'new-shared-value');
    (window as any)[cacheKey] = 'old-tab-value';
    const observed: (string | null)[] = [];
    const listener = () => {
      // The bound keeps a regression from overflowing the test process stack.
      if (observed.length < 3) {
        observed.push((window as any)[cacheKey]);
        expect(read()).toBe('new-shared-value');
      }
    };
    window.addEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, listener);
    try {
      expect(read()).toBe('new-shared-value');
      expect(observed).toEqual(['new-shared-value']);
    } finally {
      window.removeEventListener(REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT, listener);
    }
  });
});
