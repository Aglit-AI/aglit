import { ActivityIndicator, Text, TouchableOpacity, View } from 'react-native';

import { LinearGradient } from 'expo-linear-gradient';

export function MobileBiometricGate(props: any) {
  const {
    hasSession,
    isBiometricUnlocked,
    styles,
    t,
    biometricError,
    onUnlock,
    isBiometricChecking,
  } = props;

  if (!hasSession || isBiometricUnlocked) {
    return null;
  }

  return (
    <View style={styles.biometricOverlayAbsolute} pointerEvents="auto">
      <View style={styles.biometricOverlay}>
        <LinearGradient
          colors={['rgba(2,6,23,0.98)', 'rgba(15,23,42,0.92)']}
          style={styles.biometricCard}
        >
          <Text style={styles.biometricTitle}>{t('mobileApp.biometric.unlockRequired')}</Text>
          <Text style={styles.biometricSubtitle}>{t('mobileApp.biometric.subtitle')}</Text>
          {biometricError ? <Text style={styles.biometricError}>{biometricError}</Text> : null}
          <TouchableOpacity
            style={styles.biometricButton}
            onPress={() => void onUnlock(true)}
            disabled={isBiometricChecking}
          >
            {isBiometricChecking ? (
              <ActivityIndicator color="#0a1628" />
            ) : (
              <Text style={styles.biometricButtonText}>{t('mobileApp.biometric.unlock')}</Text>
            )}
          </TouchableOpacity>
        </LinearGradient>
      </View>
    </View>
  );
}
