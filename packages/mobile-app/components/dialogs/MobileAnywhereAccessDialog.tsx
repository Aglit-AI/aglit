import { MobileTwoFactorAuthDialog } from '../remote-access/MobileTwoFactorAuthDialog';
import { useAnywhereAccessDialogStoreState } from '../../stores/anywhere-access-dialog-store';

export function MobileAnywhereAccessDialog() {
  const dialogState = useAnywhereAccessDialogStoreState(state => state.dialogState);
  if (!dialogState) {
    return null;
  }

  return (
    <MobileTwoFactorAuthDialog
      visible={dialogState.visible}
      isDesktopUnreachable={
        dialogState.agentsError === dialogState.desktopUnreachableError ||
        dialogState.chatsError === dialogState.desktopUnreachableError
      }
      isConnectionLost={
        dialogState.agentsError === dialogState.connectionLostError ||
        dialogState.chatsError === dialogState.connectionLostError
      }
      onRequestChallenge={() => {
        void dialogState.requestChallenge();
      }}
      onVerify={() => {
        void dialogState.verifyCode();
      }}
      onClose={dialogState.onClose}
      onRetry={dialogState.onRetry}
      onReconnect={dialogState.onReconnect}
      t={dialogState.t}
      styles={dialogState.styles}
      pinInputRefs={dialogState.pinInputRefs}
      setupImageSource={require('../../assets/anywhere-access-setup.png')}
    />
  );
}
