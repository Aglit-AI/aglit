import { create } from 'zustand';

import { DEFAULT_CHAT_LANDING_AGLIT_ID } from '../config/mobileAppConstants';

const normalizeDeviceId = deviceId => {
  const trimmed = typeof deviceId === 'string' ? deviceId.trim() : '';
  return trimmed.length > 0 ? trimmed : null;
};
const normalizeWorkspaceId = workspaceId => {
  const trimmed = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  return trimmed.length > 0 ? trimmed : DEFAULT_CHAT_LANDING_AGLIT_ID;
};
export const useMobileRemoteSelectionStore = create(set => ({
  selectedDeviceId: null,
  selectedWorkspaceId: DEFAULT_CHAT_LANDING_AGLIT_ID,
  setSelectedDeviceId: deviceId =>
    set(state => ({
      selectedDeviceId: normalizeDeviceId(
        typeof deviceId === 'function' ? deviceId(state.selectedDeviceId) : deviceId
      ),
    })),
  setSelectedWorkspaceId: workspaceId =>
    set(state => ({
      selectedWorkspaceId: normalizeWorkspaceId(
        typeof workspaceId === 'function' ? workspaceId(state.selectedWorkspaceId) : workspaceId
      ),
    })),
}));
