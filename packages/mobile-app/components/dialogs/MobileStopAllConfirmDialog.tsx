import { useTypedTranslation } from '../../i18n';
import { useStopAllDialogStateStore } from '../../stores/stop-all-dialog-state-store';
import { mobileAppStyles as styles } from '../../styles/mobileAppStyles';
import { StopAllConfirmDialog } from '../home/MobileAuxiliaryDialogs';

export function MobileStopAllConfirmDialog() {
  const { t } = useTypedTranslation();
  const visible = useStopAllDialogStateStore(state => state.showStopAllConfirm);
  const busy = useStopAllDialogStateStore(state => state.isStoppingAll);
  const setVisible = useStopAllDialogStateStore(state => state.setShowStopAllConfirm);
  const confirmStopAll = useStopAllDialogStateStore(state => state.confirmStopAll);

  return (
    <StopAllConfirmDialog
      visible={visible}
      styles={styles}
      title={t('mobile.stopAllTitle')}
      message={t('mobile.stopAllMessage')}
      cancelLabel={t('common.action.cancel')}
      confirmLabel={t('mobile.stopAll')}
      busy={busy}
      onClose={() => setVisible(false)}
      onConfirm={() => {
        void confirmStopAll();
      }}
    />
  );
}
