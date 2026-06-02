import { useChatLandingPickerStateStore } from '../../stores/chat-landing-picker-state-store';
import { useRemoteDevicePickerStateStore } from '../../stores/remote-device-picker-state-store';
import {
  RemoteDevicePickerModal,
  UnavailableDeviceDialog,
} from '../remote-access/RemoteDevicePickerModal';

export function MobileRemoteDevicePickerDialog({
  landscapeOnly = false,
}: {
  landscapeOnly?: boolean;
}) {
  const visible = useRemoteDevicePickerStateStore(state => state.showDevicePicker);
  const mode = useRemoteDevicePickerStateStore(state => state.devicePickerMode);
  const deletingRemoteDeviceIds = useRemoteDevicePickerStateStore(
    state => state.deletingRemoteDeviceIds
  );
  const selectingRemoteDeviceId = useRemoteDevicePickerStateStore(
    state => state.selectingRemoteDeviceId
  );
  const setVisible = useRemoteDevicePickerStateStore(state => state.setShowDevicePicker);
  const unavailableDeviceDialog = useRemoteDevicePickerStateStore(
    state => state.unavailableDeviceDialog
  );
  const setUnavailableDeviceDialog = useRemoteDevicePickerStateStore(
    state => state.setUnavailableDeviceDialog
  );
  const dialogData = useRemoteDevicePickerStateStore(state => state.dialogData);
  const setChatLandingPickerVisible = useChatLandingPickerStateStore(
    state => state.setShowChatLandingAglitPicker
  );

  return (
    <>
      <RemoteDevicePickerModal
        visible={visible}
        mode={mode}
        devices={dialogData.devices}
        remoteDevicesLoading={dialogData.remoteDevicesLoading}
        linkedDeviceIds={dialogData.linkedDeviceIds}
        deletingRemoteDeviceIds={deletingRemoteDeviceIds}
        selectingRemoteDeviceId={selectingRemoteDeviceId}
        onClose={() => setVisible(false)}
        onPressDevice={(device, isLinked) => {
          setChatLandingPickerVisible(false);
          void dialogData.onPressDevice(device, isLinked);
        }}
        onDeleteDevice={dialogData.onDeleteDevice}
        onOpenComputerSetup={dialogData.onOpenComputerSetup}
        styles={dialogData.styles}
        landscapeOnly={landscapeOnly}
      />
      <UnavailableDeviceDialog
        visible={unavailableDeviceDialog.visible}
        deviceName={unavailableDeviceDialog.deviceName}
        message={unavailableDeviceDialog.message}
        onClose={() =>
          setUnavailableDeviceDialog({ visible: false, deviceName: null, message: null })
        }
        styles={dialogData.styles}
        landscapeOnly={landscapeOnly}
      />
    </>
  );
}
