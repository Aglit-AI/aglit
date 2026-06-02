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

type UnavailableDeviceDialogData = {
  visible: boolean;
  deviceName: string | null;
  message: string | null;
};

type RemoteDevicePickerState = {
  showDevicePicker: boolean;
  devicePickerMode: DevicePickerMode;
  deletingRemoteDeviceIds: Record<string, boolean>;
  selectingRemoteDeviceId: string | null;
  unavailableDeviceDialog: UnavailableDeviceDialogData;
  dialogData: RemoteDevicePickerDialogData;
  setShowDevicePicker: (value: boolean) => void;
  setDevicePickerMode: (value: DevicePickerMode) => void;
  setDeletingRemoteDeviceIds: (value: DeletingRemoteDeviceIdsUpdater) => void;
  setSelectingRemoteDeviceId: (deviceId: string | null) => void;
  setUnavailableDeviceDialog: (value: Partial<UnavailableDeviceDialogData>) => void;
  setDialogData: (value: RemoteDevicePickerDialogData) => void;
};

export const useRemoteDevicePickerStateStore = create<RemoteDevicePickerState>(set => ({
  showDevicePicker: false,
  devicePickerMode: 'add',
  deletingRemoteDeviceIds: {},
  selectingRemoteDeviceId: null,
  unavailableDeviceDialog: {
    visible: false,
    deviceName: null,
    message: null,
  },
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
  setSelectingRemoteDeviceId: deviceId =>
    set({
      selectingRemoteDeviceId:
        typeof deviceId === 'string' && deviceId.trim().length > 0 ? deviceId.trim() : null,
    }),
  setUnavailableDeviceDialog: value =>
    set(state => ({
      unavailableDeviceDialog: {
        ...state.unavailableDeviceDialog,
        ...value,
      },
    })),
  setDialogData: value => set({ dialogData: value }),
}));
