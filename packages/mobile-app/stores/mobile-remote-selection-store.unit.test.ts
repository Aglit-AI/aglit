import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { useMobileRemoteSelectionStore } from './mobile-remote-selection-store';

describe('mobile remote selection store', () => {
  beforeEach(() => {
    useMobileRemoteSelectionStore.setState({
      selectedDeviceId: 'device-old',
    });
  });

  it('publishes a new employee using only its device in one store update', () => {
    const snapshots: Array<string | null> = [];
    const unsubscribe = useMobileRemoteSelectionStore.subscribe(state => {
      snapshots.push(state.selectedDeviceId);
    });

    useMobileRemoteSelectionStore.getState().setSelection({
      deviceId: 'device-new',
    });

    expect(snapshots).toEqual(['device-new']);
    expect(useMobileRemoteSelectionStore.getState()).toMatchObject({
      selectedDeviceId: 'device-new',
    });
    unsubscribe();
  });
  it('has no workspace selection field or setter', () => {
    expect(useMobileRemoteSelectionStore.getState()).not.toHaveProperty('selectedWorkspaceId');
    expect(useMobileRemoteSelectionStore.getState()).not.toHaveProperty('setSelectedWorkspaceId');
  });
});
