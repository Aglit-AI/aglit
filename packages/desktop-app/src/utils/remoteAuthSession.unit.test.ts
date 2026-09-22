import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { logoutRemoteAuthSession } from './remoteAuthSession';

describe('logoutRemoteAuthSession', () => {
  it('invalidates optimistic remote authentication state', async () => {
    const remoteScope = useRemoteScopeStore.getState();
    remoteScope.setRuntime({ enabled: true, authReady: true });
    remoteScope.applyContext({
      authenticatedEmail: 'person@example.com',
      workspaceId: 'workspace-a',
      deviceId: 'device-a',
    });

    expect(useRemoteScopeStore.getState().authReady).toBe(true);
    expect(useRemoteScopeStore.getState().activeContext).not.toBeNull();

    await logoutRemoteAuthSession({});

    expect(useRemoteScopeStore.getState().authReady).toBe(false);
    expect(useRemoteScopeStore.getState().activeContext).toBeNull();
  });
});