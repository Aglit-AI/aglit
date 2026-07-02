import { beforeEach, describe, expect, it } from '@jest/globals';

import { useRemoteScopeStore } from './remoteScopeStore';

describe('useRemoteScopeStore', () => {
  beforeEach(() => {
    useRemoteScopeStore.setState({
      workspaceId: null,
      deviceId: null,
      enabled: false,
      apiBasePath: null,
      pageBasePath: null,
      authReady: false,
      activeContext: null,
    });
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
});
