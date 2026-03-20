import {
  ApprovalDialog,
  ChatLandingAglitPickerModal,
  MobileInfoModal,
  StopAllConfirmDialog,
} from '../home/MobileAuxiliaryDialogs';
import { MobileTwoFactorAuthDialog } from '../remote-access/MobileTwoFactorAuthDialog';
import {
  type RemoteDevicePickerEntry,
  RemoteDevicePickerModal,
} from '../remote-access/RemoteDevicePickerModal';

export function MobileAppOverlays(props: any) {
  const {
    navigationDrawer,
    accountDrawer,
    showChatLandingAglitPicker,
    styles,
    chatLandingAglitRefreshing,
    chatLandingPickerSections,
    chatLandingPickerTab,
    selectedChatLandingAglit,
    currentComputerName,
    activeRemoteDeviceId,
    onCloseChatLandingAglitPicker,
    onChangeChatLandingPickerTab,
    onRefreshChatLandingAglits,
    onSelectChatLandingAglit,
    infoModal,
    t,
    renderChatLoadingScreen,
    onCloseInfoModal,
    showStopAllConfirm,
    isStoppingAll,
    onCloseStopAllConfirm,
    onConfirmStopAll,
    showDevicePicker,
    devicePickerMode,
    devicePickerDevices,
    remoteDevicesLoading,
    linkedDeviceIds,
    deletingRemoteDeviceIds,
    onCloseDevicePicker,
    onPressDevice,
    onDeleteDevice,
    showApprovalDialog,
    pendingApprovals,
    approvalPage,
    onCloseApprovalDialog,
    onSelectApproval,
    onPrevApprovalPage,
    onNextApprovalPage,
    showAnywhereAccessDialog,
    isDesktopUnreachable,
    isConnectionLost,
    onRequestTwoFactorChallenge,
    onVerifyTwoFactor,
    onCloseAnywhereAccessDialog,
    onRetryAnywhereAccessDialog,
    onReconnectAnywhereAccessDialog,
    pinInputRefs,
    setupImageSource,
  } = props;

  return (
    <>
      {navigationDrawer}
      <ChatLandingAglitPickerModal
        visible={showChatLandingAglitPicker}
        styles={styles}
        refreshing={chatLandingAglitRefreshing}
        sections={chatLandingPickerSections}
        selectedId={selectedChatLandingAglit.id}
        tab={chatLandingPickerTab}
        onTabChange={onChangeChatLandingPickerTab}
        devices={devicePickerDevices as RemoteDevicePickerEntry[]}
        remoteDevicesLoading={remoteDevicesLoading}
        activeDeviceId={activeRemoteDeviceId}
        linkedDeviceIds={linkedDeviceIds}
        currentComputerName={currentComputerName}
        onClose={onCloseChatLandingAglitPicker}
        onRefresh={onRefreshChatLandingAglits}
        onSelect={onSelectChatLandingAglit}
        onSelectDevice={onPressDevice}
      />
      {accountDrawer}
      <MobileInfoModal
        visible={!!infoModal}
        styles={styles}
        title={infoModal?.title || ''}
        url={infoModal?.url ?? null}
        backLabel={t('common.action.back')}
        renderLoading={renderChatLoadingScreen}
        onClose={onCloseInfoModal}
      />
      <StopAllConfirmDialog
        visible={showStopAllConfirm}
        styles={styles}
        title={t('mobile.stopAllTitle')}
        message={t('mobile.stopAllMessage')}
        cancelLabel={t('common.action.cancel')}
        confirmLabel={t('mobile.stopAll')}
        busy={isStoppingAll}
        onClose={onCloseStopAllConfirm}
        onConfirm={onConfirmStopAll}
      />
      <RemoteDevicePickerModal
        visible={showDevicePicker}
        mode={devicePickerMode}
        devices={devicePickerDevices}
        remoteDevicesLoading={remoteDevicesLoading}
        linkedDeviceIds={linkedDeviceIds}
        deletingRemoteDeviceIds={deletingRemoteDeviceIds}
        onClose={onCloseDevicePicker}
        onPressDevice={onPressDevice}
        onDeleteDevice={onDeleteDevice}
        styles={styles}
      />
      <ApprovalDialog
        visible={showApprovalDialog}
        styles={styles}
        title={t('mobile.pendingApprovals')}
        emptyLabel={t('mobile.noPendingApprovals')}
        hint="Tap a conversation to review and approve the pending tool."
        approvals={pendingApprovals}
        page={approvalPage}
        onClose={onCloseApprovalDialog}
        onSelectApproval={onSelectApproval}
        onPrevPage={onPrevApprovalPage}
        onNextPage={onNextApprovalPage}
      />
      <MobileTwoFactorAuthDialog
        visible={showAnywhereAccessDialog}
        isDesktopUnreachable={isDesktopUnreachable}
        isConnectionLost={isConnectionLost}
        onRequestChallenge={onRequestTwoFactorChallenge}
        onVerify={onVerifyTwoFactor}
        onClose={onCloseAnywhereAccessDialog}
        onRetry={onRetryAnywhereAccessDialog}
        onReconnect={onReconnectAnywhereAccessDialog}
        t={t}
        styles={styles}
        pinInputRefs={pinInputRefs}
        setupImageSource={setupImageSource}
      />
    </>
  );
}
