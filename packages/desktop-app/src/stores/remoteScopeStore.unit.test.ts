import { beforeEach, describe, expect, it } from '@jest/globals';

import { useRemoteScopeStore } from './remoteScopeStore';

describe('useRemoteScopeStore', () => {
  beforeEach(() => {
    useRemoteScopeStore.setState({
      cacheEpoch: 0,
      workspaceId: null,
      deviceId: null,
      enabled: false,
      apiBasePath: null,
      pageBasePath: null,
      authReady: false,
      activeContext: null,
    });
  });

  it('does not assign manager presentation metadata to another resolved employee', () => {
    const context = useRemoteScopeStore.getState().applyContext({
      workspaceId: 'workspace-1',
      deviceId: 'agle-device',
      resolvedAgentId: 'agle',
      aglitAccess: {
        primaryAssistantAgentId: 'mike',
        primaryAssistantName: 'Mike',
        primaryAssistantShortDescription: 'Manager',
        primaryAssistantExamplePhrases: ['Delegate work'],
      },
    });
    expect(context?.resolvedAgentId).toBe('agle');
    expect(context?.resolvedAgentName).toBeUndefined();
    expect(context?.resolvedAgentShortDescription).toBeUndefined();
    expect(context?.resolvedAgentExamplePhrases).toBeUndefined();
  });

  it('clears stale resolved context when route scope changes to a different workspace', () => {
    useRemoteScopeStore.setState({
      workspaceId: 'workspace-old',
      deviceId: 'device-1',
      activeContext: {
        workspaceId: 'workspace-old',
        deviceId: 'device-1',
        resolvedAgentId: 'agent-old',
      },
    });

    useRemoteScopeStore.getState().setRouteScope({
      workspaceId: 'workspace-new',
      deviceId: 'device-1',
    });

    expect(useRemoteScopeStore.getState().activeContext).toBeNull();
  });

  it('backfills missing route scope from resolved auth context', () => {
    useRemoteScopeStore.setState({
      workspaceId: null,
      deviceId: 'device-1',
      activeContext: null,
    });

    const context = useRemoteScopeStore.getState().applyContext({
      workspaceId: 'workspace-1',
      deviceId: 'device-1',
      primaryAssistantAgentId: 'agent-1',
    });

    expect(context?.workspaceId).toBe('workspace-1');
    expect(useRemoteScopeStore.getState()).toMatchObject({
      workspaceId: 'workspace-1',
      deviceId: 'device-1',
      activeContext: {
        workspaceId: 'workspace-1',
        deviceId: 'device-1',
        resolvedAgentId: 'agent-1',
      },
    });
  });

  it('retains authenticated employee context when its workspace-free URL is rehydrated', () => {
    useRemoteScopeStore.getState().applyContext({
      workspaceId: 'workspace-1',
      deviceId: 'agle-device',
      resolvedAgentId: 'aglit-agle-agent',
    });
    const context = useRemoteScopeStore.getState().activeContext;
    useRemoteScopeStore.getState().setRouteScope({ deviceId: 'agle-device' });
    expect(useRemoteScopeStore.getState().activeContext).toBe(context);
    expect(useRemoteScopeStore.getState().workspaceId).toBe('workspace-1');

    useRemoteScopeStore.getState().setRouteScope({ deviceId: 'mike-device' });
    expect(useRemoteScopeStore.getState().activeContext).toBeNull();
    expect(useRemoteScopeStore.getState().workspaceId).toBeNull();
  });

  it('clears an unscoped employee identity when switching devices in one workspace', () => {
    useRemoteScopeStore.setState({
      workspaceId: 'workspace-1',
      deviceId: 'mike-device',
      activeContext: { workspaceId: 'workspace-1', resolvedAgentId: 'aglit-mike-agent' },
    });

    useRemoteScopeStore.getState().setRouteScope({
      workspaceId: 'workspace-1',
      deviceId: 'agle-device',
    });

    expect(useRemoteScopeStore.getState().activeContext).toBeNull();
  });

  it('retains context for the same device and workspace', () => {
    const activeContext = { workspaceId: 'workspace-1', resolvedAgentId: 'aglit-agle-agent' };
    useRemoteScopeStore.setState({
      workspaceId: 'workspace-1',
      deviceId: 'agle-device',
      activeContext,
    });

    useRemoteScopeStore
      .getState()
      .setRouteScope({ workspaceId: 'workspace-1', deviceId: 'agle-device' });

    expect(useRemoteScopeStore.getState().activeContext).toBe(activeContext);
  });

  it('binds the employee context to the selected device returned by auth', () => {
    const context = useRemoteScopeStore.getState().applyContext({
      workspaceId: 'workspace-1',
      selectedDeviceId: 'agle-device',
      primaryAssistantAgentId: 'aglit-agle-agent',
    });

    expect(context).toMatchObject({ deviceId: 'agle-device', resolvedAgentId: 'aglit-agle-agent' });
    expect(useRemoteScopeStore.getState().deviceId).toBe('agle-device');
  });

  it('rejects a previous device auth response after switching employees', () => {
    useRemoteScopeStore.setState({ workspaceId: 'workspace-1', deviceId: 'agle-device' });

    const context = useRemoteScopeStore.getState().applyContext({
      workspaceId: 'workspace-1',
      selectedDeviceId: 'mike-device',
      primaryAssistantAgentId: 'aglit-mike-agent',
    });

    expect(context).toBeNull();
    expect(useRemoteScopeStore.getState().activeContext).toBeNull();
    expect(useRemoteScopeStore.getState().deviceId).toBe('agle-device');
  });

  it('preserves selected employee context when a participant device authenticates', () => {
    const activeContext = {
      workspaceId: 'workspace-1',
      deviceId: 'agle-device',
      resolvedAgentId: 'aglit-agle-agent',
      resolvedAgentName: 'Agle',
    };
    useRemoteScopeStore.setState({
      workspaceId: 'workspace-1',
      deviceId: 'agle-device',
      activeContext,
    });

    const result = useRemoteScopeStore.getState().applyContext({
      workspaceId: 'workspace-1',
      deviceId: 'mike-device',
      resolvedAgentId: 'aglit-mike-agent',
      resolvedAgentName: 'Mike',
    });

    expect(result).toBeNull();
    expect(useRemoteScopeStore.getState().activeContext).toBe(activeContext);
    expect(useRemoteScopeStore.getState().deviceId).toBe('agle-device');
  });

  it('rotates the cache epoch and clears scoped auth metadata on account changes', () => {
    useRemoteScopeStore.setState({
      cacheEpoch: 7,
      authReady: true,
      activeContext: {
        workspaceId: 'workspace-1',
        deviceId: 'device-1',
        authenticatedEmail: 'user@example.com',
      },
    });

    useRemoteScopeStore.getState().bumpCacheEpoch();

    expect(useRemoteScopeStore.getState()).toMatchObject({
      cacheEpoch: 8,
      authReady: false,
      activeContext: null,
    });
  });
});
