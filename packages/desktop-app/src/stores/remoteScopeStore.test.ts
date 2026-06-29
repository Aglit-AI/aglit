import { describe, expect, it } from '@jest/globals';

import { useRemoteScopeStore } from './remoteScopeStore';

describe('useRemoteScopeStore', () => {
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
});
