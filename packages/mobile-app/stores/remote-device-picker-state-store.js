import { create } from 'zustand';

import { mobileAppStyles } from '../styles/mobileAppStyles';

export const useRemoteDevicePickerStateStore = create(set => ({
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
