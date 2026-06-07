import { getPublicRuntimeApiKey, setPublicRuntimeApiKey } from './api-auth-storage';

describe('public runtime auth storage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete (window as any).__AGLIT_REMOTE_DEVICE_ID__;
    delete (window as any).__PUBLIC_RUNTIME_API_KEYS__;
  });

  test('persists scoped public API keys for workspace-scoped pages', () => {
    window.history.replaceState({}, '', '/devices/device_demo_123/chats?workspaceId=ws_demo_123');

    setPublicRuntimeApiKey('sk_workspace_123');

    expect(getPublicRuntimeApiKey()).toBe('sk_workspace_123');
  });

  test('restores scoped public API keys from workspace URL params', () => {
    window.history.replaceState(
      {},
      '',
      '/devices/device_demo_123/chats?workspaceId=ws_demo_123&apiKey=sk_workspace_from_url'
    );

    expect(getPublicRuntimeApiKey()).toBe('sk_workspace_from_url');
  });
});
