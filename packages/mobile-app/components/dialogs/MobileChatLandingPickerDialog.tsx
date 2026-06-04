import { useChatLandingPickerStateStore } from '../../stores/chat-landing-picker-state-store';
import { ChatLandingAglitPickerModal } from '../home/MobileAuxiliaryDialogs';

export function MobileChatLandingPickerDialog({
  landscapeOnly = false,
}: {
  landscapeOnly?: boolean;
}) {
  const visible = useChatLandingPickerStateStore(state => state.showChatLandingAglitPicker);
  const refreshing = useChatLandingPickerStateStore(state => state.chatLandingAglitRefreshing);
  const tab = useChatLandingPickerStateStore(state => state.chatLandingPickerTab);
  const setVisible = useChatLandingPickerStateStore(state => state.setShowChatLandingAglitPicker);
  const setTab = useChatLandingPickerStateStore(state => state.setChatLandingPickerTab);
  const dialogData = useChatLandingPickerStateStore(state => state.dialogData);

  return (
    <ChatLandingAglitPickerModal
      visible={visible}
      styles={dialogData.styles}
      refreshing={refreshing}
      sections={dialogData.sections}
      selectedId={dialogData.selectedId}
      tab={tab}
      onTabChange={setTab}
      devices={dialogData.devices}
      remoteDevicesLoading={dialogData.remoteDevicesLoading}
      activeDeviceId={dialogData.activeDeviceId}
      linkedDeviceIds={dialogData.linkedDeviceIds}
      currentComputerName={dialogData.currentComputerName}
      currentComputerNameLoading={dialogData.currentComputerNameLoading}
      workspacesLoading={dialogData.workspacesLoading}
      onClose={() => setVisible(false)}
      onRefresh={() => {
        void dialogData.refresh();
      }}
      onSelect={dialogData.selectWorkspace}
      onSelectDevice={dialogData.selectDevice}
      onOpenComputerSetup={dialogData.openComputerSetup}
      landscapeOnly={landscapeOnly}
    />
  );
}
