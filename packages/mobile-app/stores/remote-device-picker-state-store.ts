import { create } from 'zustand';

import type { RemoteDevicePickerEntry } from '../components/remote-access/RemoteDevicePickerModal';
import { mobileAppStyles } from '../styles/mobileAppStyles';

export type DevicePickerMode = 'add' | 'switch';
type DeletingRemoteDeviceIdsUpdater =
  | Record<string, boolean>
  | ((current: Record<string, boolean>) => Record<string, boolean>);

export type RemoteDevicePickerDialogData = {
  styles: typeof mobileAppStyles;
  devices: RemoteDevicePickerEntry[];
  remoteDevicesLoading: boolean;
  linkedDeviceIds: Record<string, boolean>;
  onPressDevice: (device: RemoteDevicePickerEntry, isLinked: boolean) => void;
  onDeleteDevice: (deviceId: string) => void;
  onOpenComputerSetup: () => void;
};

type RemoteDevicePickerState = {
  showDevicePicker: boolean;
  devicePickerMode: DevicePickerMode;
  deletingRemoteDeviceIds: Record<string, boolean>;
  dialogData: RemoteDevicePickerDialogData;
  setShowDevicePicker: (value: boolean) => void;
  setDevicePickerMode: (value: DevicePickerMode) => void;
  setDeletingRemoteDeviceIds: (value: DeletingRemoteDeviceIdsUpdater) => void;
  setDialogData: (value: RemoteDevicePickerDialogData) => void;
};

export const useRemoteDevicePickerStateStore = create<RemoteDevicePickerState>(set => ({
  showDevicePicker: false,
  devicePickerMode: 'add',
  deletingRemoteDeviceIds: {},
  dialogData: {
    styles: mobileAppStyles,
    devices: [],
    remoteDevicesLoading: false,
    linkedDeviceIds: {},
    onPressDevice: () => {},
    onDeleteDevice: () => {},
    onOpenComputerSetup: () => {},
  },
  setShowDevicePicker: value => set({ showDevicePicker: value }),
  setDevicePickerMode: value => set({ devicePickerMode: value }),
  setDeletingRemoteDeviceIds: value =>
    set(state => ({
      deletingRemoteDeviceIds:
        typeof value === 'function' ? value(state.deletingRemoteDeviceIds) : value,
    })),
  setDialogData: value => set({ dialogData: value }),
}));
