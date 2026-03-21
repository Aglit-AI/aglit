import { RemoteDevicePickerModal } from '../remote-access/RemoteDevicePickerModal';
import { useRemoteDevicePickerDialogStoreState } from '../../stores/remote-device-picker-dialog-store';

export function MobileRemoteDevicePickerDialog() {
  const dialogState = useRemoteDevicePickerDialogStoreState(state => state.dialogState);
  if (!dialogState) {
    return null;
  }

  return (
    <RemoteDevicePickerModal
      visible={dialogState.visible}
      mode={dialogState.mode}
      devices={dialogState.devices}
      remoteDevicesLoading={dialogState.remoteDevicesLoading}
      linkedDeviceIds={dialogState.linkedDeviceIds}
      deletingRemoteDeviceIds={dialogState.deletingRemoteDeviceIds}
      onClose={() => dialogState.setVisible(false)}
      onPressDevice={(device, isLinked) => {
        dialogState.setChatLandingPickerVisible(false);
        dialogState.onPressDevice(device, isLinked);
      }}
      onDeleteDevice={dialogState.onDeleteDevice}
      styles={dialogState.styles}
    />
  );
}
