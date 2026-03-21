import { create } from 'zustand';

import type { RemoteDevicePickerDialogViewState } from '../hooks/dialogs/useRemoteDevicePickerDialogStore';

type RemoteDevicePickerDialogStoreState = {
  dialogState: RemoteDevicePickerDialogViewState | null;
  setDialogState: (value: RemoteDevicePickerDialogViewState) => void;
};

export const useRemoteDevicePickerDialogStoreState = create<RemoteDevicePickerDialogStoreState>(
  set => ({
    dialogState: null,
    setDialogState: value => set({ dialogState: value }),
  })
);
