import { ChatLandingAglitPickerModal } from '../home/MobileAuxiliaryDialogs';
import { useChatLandingPickerDialogStoreState } from '../../stores/chat-landing-picker-dialog-store';

export function MobileChatLandingPickerDialog() {
  const dialogState = useChatLandingPickerDialogStoreState(state => state.dialogState);
  if (!dialogState) {
    return null;
  }

  return (
    <ChatLandingAglitPickerModal
      visible={dialogState.visible}
      styles={dialogState.styles}
      refreshing={dialogState.refreshing}
      sections={dialogState.sections}
      selectedId={dialogState.selectedId}
      tab={dialogState.tab}
      onTabChange={dialogState.setTab}
      devices={dialogState.devices}
      remoteDevicesLoading={dialogState.remoteDevicesLoading}
      activeDeviceId={dialogState.activeDeviceId}
      linkedDeviceIds={dialogState.linkedDeviceIds}
      currentComputerName={dialogState.currentComputerName}
      onClose={() => dialogState.setVisible(false)}
      onRefresh={() => {
        void dialogState.refresh();
      }}
      onSelect={dialogState.selectWorkspace}
      onSelectDevice={(device, isLinked) => {
        dialogState.setVisible(false);
        dialogState.selectDevice(device, isLinked);
      }}
    />
  );
}
