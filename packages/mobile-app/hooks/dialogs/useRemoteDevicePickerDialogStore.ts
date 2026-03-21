import { useEffect } from 'react';

import type { RemoteDevicePickerEntry } from '../../components/remote-access/RemoteDevicePickerModal';
import { useRemoteDevicePickerDialogStoreState } from '../../stores/remote-device-picker-dialog-store';
import { useChatLandingPickerStateStore } from '../../stores/chat-landing-picker-state-store';
import { useRemoteDevicePickerStateStore } from '../../stores/remote-device-picker-state-store';
import type { mobileAppStyles } from '../../styles/mobileAppStyles';

export type RemoteDevicePickerMode = 'add' | 'switch';

export type RemoteDevicePickerDialogViewState = {
  styles: typeof mobileAppStyles;
  visible: boolean;
  mode: RemoteDevicePickerMode;
  devices: RemoteDevicePickerEntry[];
  remoteDevicesLoading: boolean;
  linkedDeviceIds: Record<string, boolean>;
  deletingRemoteDeviceIds: Record<string, boolean>;
  setVisible: (value: boolean) => void;
  onPressDevice: (device: RemoteDevicePickerEntry, isLinked: boolean) => void;
  onDeleteDevice: (deviceId: string) => void;
  setChatLandingPickerVisible: (value: boolean) => void;
};

export type UseRemoteDevicePickerDialogStoreProps = {
  styles: typeof mobileAppStyles;
  devices: RemoteDevicePickerEntry[];
  remoteDevicesLoading: boolean;
  linkedDeviceIds: Record<string, boolean>;
  onPressDevice: (device: RemoteDevicePickerEntry, isLinked: boolean) => void;
  onDeleteDevice: (deviceId: string) => void;
};

export function useRemoteDevicePickerDialogStore(
  props: UseRemoteDevicePickerDialogStoreProps
): void {
  const setDialogState = useRemoteDevicePickerDialogStoreState(state => state.setDialogState);
  const visible = useRemoteDevicePickerStateStore(state => state.showDevicePicker);
  const mode = useRemoteDevicePickerStateStore(state => state.devicePickerMode);
  const deletingRemoteDeviceIds = useRemoteDevicePickerStateStore(
    state => state.deletingRemoteDeviceIds
  );
  const setVisible = useRemoteDevicePickerStateStore(state => state.setShowDevicePicker);
  const setChatLandingPickerVisible = useChatLandingPickerStateStore(
    state => state.setShowChatLandingAglitPicker
  );

  useEffect(() => {
    const nextState: RemoteDevicePickerDialogViewState = {
      ...props,
      visible,
      mode,
      deletingRemoteDeviceIds,
      setVisible,
      setChatLandingPickerVisible,
    };
    setDialogState(nextState);
  }, [
    deletingRemoteDeviceIds,
    mode,
    props,
    setChatLandingPickerVisible,
    setDialogState,
    setVisible,
    visible,
  ]);
}
