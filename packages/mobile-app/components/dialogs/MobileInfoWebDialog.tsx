import { MobileInfoModal } from '../home/MobileAuxiliaryDialogs';
import { useMobileInfoWebDialog } from '../../hooks/dialogs/useMobileInfoWebDialog';

export function MobileInfoWebDialog() {
  const dialogState = useMobileInfoWebDialog();
  if (!dialogState) {
    return null;
  }

  const { infoModal, styles, t, renderChatLoadingScreen, onCloseInfoModal } = dialogState;

  return (
    <MobileInfoModal
      visible={!!infoModal}
      styles={styles}
      title={infoModal?.title || ''}
      url={infoModal?.url ?? null}
      backLabel={t('common.action.back')}
      renderLoading={renderChatLoadingScreen}
      onClose={onCloseInfoModal}
    />
  );
}
