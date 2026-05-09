import { useChatLandingPickerStateStore } from '../../stores/chat-landing-picker-state-store';
import { useRemoteDevicePickerStateStore } from '../../stores/remote-device-picker-state-store';
import { RemoteDevicePickerModal } from '../remote-access/RemoteDevicePickerModal';

export function MobileRemoteDevicePickerDialog({ landscapeOnly = false }: { landscapeOnly?: boolean }) {
  const visible = useRemoteDevicePickerStateStore(state => state.showDevicePicker);
  const mode = useRemoteDevicePickerStateStore(state => state.devicePickerMode);
  const deletingRemoteDeviceIds = useRemoteDevicePickerStateStore(
    state => state.deletingRemoteDeviceIds
  );
  const setVisible = useRemoteDevicePickerStateStore(state => state.setShowDevicePicker);
  const dialogData = useRemoteDevicePickerStateStore(state => state.dialogData);
  const setChatLandingPickerVisible = useChatLandingPickerStateStore(
    state => state.setShowChatLandingAglitPicker
  );

  return (
    <RemoteDevicePickerModal
      visible={visible}
      mode={mode}
      devices={dialogData.devices}
      remoteDevicesLoading={dialogData.remoteDevicesLoading}
      linkedDeviceIds={dialogData.linkedDeviceIds}
      deletingRemoteDeviceIds={deletingRemoteDeviceIds}
      onClose={() => setVisible(false)}
      onPressDevice={(device, isLinked) => {
        setChatLandingPickerVisible(false);
        dialogData.onPressDevice(device, isLinked);
      }}
      onDeleteDevice={dialogData.onDeleteDevice}
      onOpenComputerSetup={dialogData.onOpenComputerSetup}
      styles={dialogData.styles}
      landscapeOnly={landscapeOnly}
    />
  );
}
