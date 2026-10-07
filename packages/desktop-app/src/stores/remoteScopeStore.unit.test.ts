import { beforeEach, describe, expect, it } from '@jest/globals';

import { useRemoteScopeStore } from './remoteScopeStore';

describe('useRemoteScopeStore', () => {
  beforeEach(() => {
    useRemoteScopeStore.setState({
      cacheEpoch: 0,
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

  it('ignores browser workspace selectors for the same authenticated employee', () => {
    useRemoteScopeStore.setState({
      deviceId: 'device-1',
      activeContext: {
        deviceId: 'device-1',
        resolvedAgentId: 'agent-old',
      },
    });

    useRemoteScopeStore.getState().setRouteScope({
      deviceId: 'device-1',
    });

    expect(useRemoteScopeStore.getState().activeContext?.resolvedAgentId).toBe('agent-old');
    expect(useRemoteScopeStore.getState().workspaceId).toBe('workspace-old');
  });

  it('backfills missing route scope from resolved auth context', () => {
    useRemoteScopeStore.setState({
      deviceId: 'device-1',
      activeContext: null,
    });

    const context = useRemoteScopeStore.getState().applyContext({
      deviceId: 'device-1',
      primaryAssistantAgentId: 'agent-1',
    });

    expect(context?.workspaceId).toBe('workspace-1');
    expect(useRemoteScopeStore.getState()).toMatchObject({
      deviceId: 'device-1',
      activeContext: {
        deviceId: 'device-1',
        resolvedAgentId: 'agent-1',
      },
    });
  });

  it('retains authenticated employee context when its workspace-free URL is rehydrated', () => {
    useRemoteScopeStore.getState().applyContext({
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
      deviceId: 'mike-device',
      activeContext: {  resolvedAgentId: 'aglit-mike-agent' },
    });

    useRemoteScopeStore.getState().setRouteScope({
      deviceId: 'agle-device',
    });

    expect(useRemoteScopeStore.getState().activeContext).toBeNull();
  });

  it('retains context for the same device and workspace', () => {
    const activeContext = {  resolvedAgentId: 'aglit-agle-agent' };
    useRemoteScopeStore.setState({
      deviceId: 'agle-device',
      activeContext,
    });

    useRemoteScopeStore
      .getState()
      .setRouteScope({  deviceId: 'agle-device' });

    expect(useRemoteScopeStore.getState().activeContext).toBe(activeContext);
  });

  it('binds the employee context to the selected device returned by auth', () => {
    const context = useRemoteScopeStore.getState().applyContext({
      selectedDeviceId: 'agle-device',
      primaryAssistantAgentId: 'aglit-agle-agent',
    });

    expect(context).toMatchObject({ deviceId: 'agle-device', resolvedAgentId: 'aglit-agle-agent' });
    expect(useRemoteScopeStore.getState().deviceId).toBe('agle-device');
  });

  it('rejects a previous device auth response after switching employees', () => {
    useRemoteScopeStore.setState({  deviceId: 'agle-device' });

    const context = useRemoteScopeStore.getState().applyContext({
      selectedDeviceId: 'mike-device',
      primaryAssistantAgentId: 'aglit-mike-agent',
    });

    expect(context).toBeNull();
    expect(useRemoteScopeStore.getState().activeContext).toBeNull();
    expect(useRemoteScopeStore.getState().deviceId).toBe('agle-device');
  });

  it('preserves selected employee context when a participant device authenticates', () => {
    const activeContext = {
      deviceId: 'agle-device',
      resolvedAgentId: 'aglit-agle-agent',
      resolvedAgentName: 'Agle',
    };
    useRemoteScopeStore.setState({
      deviceId: 'agle-device',
      activeContext,
    });

    const result = useRemoteScopeStore.getState().applyContext({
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
