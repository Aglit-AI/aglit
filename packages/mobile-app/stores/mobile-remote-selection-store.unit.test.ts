import { beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('expo-secure-store', () => ({
  deleteItemAsync: jest.fn(async () => undefined),
  setItemAsync: jest.fn(async () => undefined),
}));
jest.mock('../config/mobileAppConstants', () => ({
  ACTIVE_REMOTE_WORKSPACE_STORAGE_KEY: 'test-active-workspace',
  DEFAULT_CHAT_LANDING_AGLIT_ID: 'default',
}));

import { useMobileRemoteSelectionStore } from './mobile-remote-selection-store';

describe('mobile remote selection store', () => {
  beforeEach(() => {
    useMobileRemoteSelectionStore.setState({
      selectedDeviceId: 'device-old',
      selectedWorkspaceId: 'workspace-old',
    });
  });

  it('publishes a new employee device and workspace in one store update', () => {
    const snapshots: Array<[string | null, string]> = [];
    const unsubscribe = useMobileRemoteSelectionStore.subscribe(state => {
      snapshots.push([state.selectedDeviceId, state.selectedWorkspaceId]);
    });

    useMobileRemoteSelectionStore.getState().setSelection({
      deviceId: 'device-new',
      workspaceId: 'workspace-new',
    });

    expect(snapshots).toEqual([['device-new', 'workspace-new']]);
    expect(useMobileRemoteSelectionStore.getState()).toMatchObject({
      selectedDeviceId: 'device-new',
      selectedWorkspaceId: 'workspace-new',
    });
    unsubscribe();
  });
});
