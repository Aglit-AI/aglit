import { StopAllConfirmDialog } from '../home/MobileAuxiliaryDialogs';
import { useStopAllConfirmDialogStoreState } from '../../stores/stop-all-confirm-dialog-store';

export function MobileStopAllConfirmDialog() {
  const dialogState = useStopAllConfirmDialogStoreState(state => state.dialogState);
  if (!dialogState) {
    return null;
  }

  return (
    <StopAllConfirmDialog
      visible={dialogState.visible}
      styles={dialogState.styles}
      title={dialogState.t('mobile.stopAllTitle')}
      message={dialogState.t('mobile.stopAllMessage')}
      cancelLabel={dialogState.t('common.action.cancel')}
      confirmLabel={dialogState.t('mobile.stopAll')}
      busy={dialogState.busy}
      onClose={() => dialogState.setVisible(false)}
      onConfirm={() => {
        void dialogState.confirm();
      }}
    />
  );
}
