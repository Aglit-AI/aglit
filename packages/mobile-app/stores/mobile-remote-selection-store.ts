import { create } from 'zustand';
import * as SecureStore from 'expo-secure-store';

import {
  ACTIVE_REMOTE_WORKSPACE_STORAGE_KEY,
  DEFAULT_CHAT_LANDING_AGLIT_ID,
} from '../config/mobileAppConstants';

type MobileRemoteSelectionState = {
  selectedDeviceId: string | null;
  selectedWorkspaceId: string;
  setSelectedDeviceId: (
    deviceId: string | null | ((current: string | null) => string | null)
  ) => void;
  setSelectedWorkspaceId: (workspaceId: string | ((current: string) => string)) => void;
  setSelection: (selection: { deviceId: string; workspaceId: string }) => void;
};

const normalizeDeviceId = (deviceId: string | null): string | null => {
  const trimmed = typeof deviceId === 'string' ? deviceId.trim() : '';
  return trimmed.length > 0 ? trimmed : null;
};

const normalizeWorkspaceId = (workspaceId: string | null | undefined): string => {
  const trimmed = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  return trimmed.length > 0 ? trimmed : DEFAULT_CHAT_LANDING_AGLIT_ID;
};

const persistSelectedWorkspaceId = (workspaceId: string) => {
  if (workspaceId === DEFAULT_CHAT_LANDING_AGLIT_ID) {
    void SecureStore.deleteItemAsync(ACTIVE_REMOTE_WORKSPACE_STORAGE_KEY).catch(() => {});
    return;
  }
  void SecureStore.setItemAsync(ACTIVE_REMOTE_WORKSPACE_STORAGE_KEY, workspaceId).catch(() => {});
};

export const useMobileRemoteSelectionStore = create<MobileRemoteSelectionState>(set => ({
  selectedDeviceId: null,
  selectedWorkspaceId: DEFAULT_CHAT_LANDING_AGLIT_ID,
  setSelectedDeviceId: deviceId =>
    set(state => ({
      selectedDeviceId: normalizeDeviceId(
        typeof deviceId === 'function' ? deviceId(state.selectedDeviceId) : deviceId
      ),
    })),
  setSelectedWorkspaceId: workspaceId =>
    set(state => {
      const selectedWorkspaceId = normalizeWorkspaceId(
        typeof workspaceId === 'function' ? workspaceId(state.selectedWorkspaceId) : workspaceId
      );
      persistSelectedWorkspaceId(selectedWorkspaceId);
      return { selectedWorkspaceId };
    }),
  setSelection: selection =>
    set(() => {
      const selectedDeviceId = normalizeDeviceId(selection.deviceId);
      const selectedWorkspaceId = normalizeWorkspaceId(selection.workspaceId);
      persistSelectedWorkspaceId(selectedWorkspaceId);
      return { selectedDeviceId, selectedWorkspaceId };
    }),
}));
