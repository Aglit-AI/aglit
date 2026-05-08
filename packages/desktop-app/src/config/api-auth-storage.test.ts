import {
  getPublicRuntimeApiKey,
  getStoredRemoteWorkspaceDeviceId,
  setPublicRuntimeApiKey,
  setStoredRemoteWorkspaceDeviceId,
} from './api-auth-storage';

describe('remote workspace device storage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete (window as any).__REMOTE_WORKSPACE_DEVICE_IDS__;
    delete (window as any).__AGLIT_REMOTE_DEVICE_ID__;
  });

  test('restores stored workspace device IDs for workspace-scoped pages', () => {
    window.history.replaceState({}, '', '/workspaces?workspaceId=ws_demo_123');

    setStoredRemoteWorkspaceDeviceId('device_demo_123');

    expect(getStoredRemoteWorkspaceDeviceId()).toBe('device_demo_123');
  });

  test('persists device IDs across page reload state', () => {
    window.history.replaceState({}, '', '/workspaces?workspaceId=ws_demo_123');

    setStoredRemoteWorkspaceDeviceId('device_from_url');

    delete (window as any).__REMOTE_WORKSPACE_DEVICE_IDS__;

    expect(getStoredRemoteWorkspaceDeviceId()).toBe('device_from_url');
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
