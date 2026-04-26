import {
  getStoredRemoteWorkspaceDeviceId,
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
});
