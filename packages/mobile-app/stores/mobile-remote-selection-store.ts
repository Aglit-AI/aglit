import { create } from 'zustand';

type MobileRemoteSelectionState = {
  selectedDeviceId: string | null;
  setSelectedDeviceId: (
    deviceId: string | null | ((current: string | null) => string | null)
  ) => void;
  setSelection: (selection: { deviceId: string }) => void;
};

const normalizeDeviceId = (deviceId: string | null): string | null => {
  const trimmed = typeof deviceId === 'string' ? deviceId.trim() : '';
  return trimmed.length > 0 ? trimmed : null;
};

export const useMobileRemoteSelectionStore = create<MobileRemoteSelectionState>(set => ({
  selectedDeviceId: null,
  setSelectedDeviceId: deviceId =>
    set(state => ({
      selectedDeviceId: normalizeDeviceId(
        typeof deviceId === 'function' ? deviceId(state.selectedDeviceId) : deviceId
      ),
    })),
  setSelection: selection =>
    set(() => {
      const selectedDeviceId = normalizeDeviceId(selection.deviceId);
      return { selectedDeviceId };
    }),
}));
