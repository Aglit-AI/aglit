import { create } from 'zustand';

type DevicePickerMode = 'add' | 'switch';
type DeletingRemoteDeviceIdsUpdater =
  | Record<string, boolean>
  | ((current: Record<string, boolean>) => Record<string, boolean>);

type RemoteDevicePickerState = {
  showDevicePicker: boolean;
  devicePickerMode: DevicePickerMode;
  deletingRemoteDeviceIds: Record<string, boolean>;
  setShowDevicePicker: (value: boolean) => void;
  setDevicePickerMode: (value: DevicePickerMode) => void;
  setDeletingRemoteDeviceIds: (value: DeletingRemoteDeviceIdsUpdater) => void;
};

export const useRemoteDevicePickerStateStore = create<RemoteDevicePickerState>(set => ({
  showDevicePicker: false,
  devicePickerMode: 'add',
  deletingRemoteDeviceIds: {},
  setShowDevicePicker: value => set({ showDevicePicker: value }),
  setDevicePickerMode: value => set({ devicePickerMode: value }),
  setDeletingRemoteDeviceIds: value =>
    set(state => ({
      deletingRemoteDeviceIds:
        typeof value === 'function' ? value(state.deletingRemoteDeviceIds) : value,
    })),
}));
