import { ActivityIndicator, Image, View } from 'react-native';

import { useTypedTranslation } from '../../i18n';
import { useMobileInfoWebDialogStore } from '../../stores/mobile-info-web-dialog-store';
import { mobileAppStyles as styles } from '../../styles/mobileAppStyles';
import { MobileInfoModal } from '../home/MobileAuxiliaryDialogs';

export function MobileInfoWebDialog() {
  const { t } = useTypedTranslation();
  const infoModal = useMobileInfoWebDialogStore(state => state.infoModal);
  const setInfoModal = useMobileInfoWebDialogStore(state => state.setInfoModal);

  const renderInfoLoading = () => (
    <View style={styles.chatLoader} pointerEvents="none">
      <View style={styles.loaderBackground} />
      <View style={styles.loaderContent}>
        <View style={styles.loaderLogoBox}>
          <Image source={require('../../assets/icon.png')} style={styles.loaderLogo} />
        </View>
        <ActivityIndicator size="small" color="#38bdf8" />
      </View>
    </View>
  );

  return (
    <MobileInfoModal
      visible={!!infoModal}
      styles={styles}
      title={infoModal?.title || ''}
      url={infoModal?.url ?? null}
      backLabel={t('common.action.back')}
      renderLoading={renderInfoLoading}
      onClose={() => setInfoModal(null)}
    />
  );
}
