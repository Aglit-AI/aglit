import { getRemotePublicApiAuthHeaders, setPublicChatAuthSessionId } from './api-auth-storage';

jest.mock('../stores/remoteScopeStore', () => ({
  useRemoteScopeStore: {
    getState: () => ({
      activeContext: { workspaceId: 'workspace-test' },
      enabled: true,
      workspaceId: 'workspace-test',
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
    workspaceId: 'workspace-test',
    apiBasePath: '/remote-access/api',
    authReady: true,
  })),
  isUserRemoteRuntime: jest.fn(() => false),
}));

describe('remote public API auth headers', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/devices/device-test/workspaces/workspace-test/chats');
    document.cookie = 'aglit_public_chat_session=; Max-Age=0; path=/';
    document.cookie = 'aglit_csrf_token=; Max-Age=0; path=/';
    localStorage.clear();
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
});
