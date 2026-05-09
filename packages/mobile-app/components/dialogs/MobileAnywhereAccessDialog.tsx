import { useRef } from 'react';
import type { TextInput } from 'react-native';

import { CONNECTION_LOST, DESKTOP_UNREACHABLE } from '../../config/mobileRuntimeConfig';
import { useTypedTranslation } from '../../i18n';
import { useAnywhereAccessStore } from '../../stores/anywhere-access-store';
import { mobileAppStyles as styles } from '../../styles/mobileAppStyles';
import { MobileTwoFactorAuthDialog } from '../remote-access/MobileTwoFactorAuthDialog';

export function MobileAnywhereAccessDialog({ landscapeOnly = false }: { landscapeOnly?: boolean }) {
  const { t } = useTypedTranslation();
  const visible = useAnywhereAccessStore(state => state.showAnywhereAccessDialog);
  const { agentsError, chatsError, requestChallenge, verifyCode, onClose, onRetry, onReconnect } =
    useAnywhereAccessStore(state => state.dialogBindings);
  const pinInputRefs = useRef<Array<TextInput | null>>([null, null, null, null, null, null]);

  return (
    <MobileTwoFactorAuthDialog
      visible={visible}
      isDesktopUnreachable={
        agentsError === DESKTOP_UNREACHABLE || chatsError === DESKTOP_UNREACHABLE
      }
      isConnectionLost={agentsError === CONNECTION_LOST || chatsError === CONNECTION_LOST}
      onRequestChallenge={() => {
        void requestChallenge();
      }}
      onVerify={() => {
        void verifyCode();
      }}
      onClose={onClose}
      onRetry={onRetry}
      onReconnect={onReconnect}
      t={t}
      styles={styles}
      pinInputRefs={pinInputRefs}
      setupImageSource={require('../../assets/anywhere-access-setup.png')}
      landscapeOnly={landscapeOnly}
    />
  );
}
