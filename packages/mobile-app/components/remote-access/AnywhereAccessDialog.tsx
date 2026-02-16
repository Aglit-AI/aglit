import React from 'react';
import {
  ActivityIndicator,
  Image,
  Keyboard,
  Modal,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import { LinearGradient } from 'expo-linear-gradient';
import { RefreshCw, ShieldCheck, Sparkles as SparklesIcon, WifiOff, X } from 'lucide-react-native';

import { useAnywhereAccessStore } from '../../stores/anywhere-access-store';

type AnywhereAccessDialogProps = {
  visible: boolean;
  isDesktopUnreachable: boolean;
  isConnectionLost: boolean;
  onRequestChallenge: () => void;
  onVerify: () => void;
  onClose: () => void;
  onRetry: () => void;
  onReconnect: () => void;
  t: (key: any) => string;
  styles: any;
  pinInputRefs: React.MutableRefObject<Array<TextInput | null>>;
  setupImageSource: number;
};

export function AnywhereAccessDialog({
  visible,
  isDesktopUnreachable,
  isConnectionLost,
  onRequestChallenge,
  onVerify,
  onClose,
  onRetry,
  onReconnect,
  t,
  styles,
  pinInputRefs,
  setupImageSource,
}: AnywhereAccessDialogProps): React.JSX.Element {
  const twoFactorChallenge = useAnywhereAccessStore(state => state.twoFactorChallenge);
  const twoFactorCode = useAnywhereAccessStore(state => state.twoFactorCode);
  const twoFactorDeviceLabel = useAnywhereAccessStore(state => state.twoFactorDeviceLabel);
  const twoFactorError = useAnywhereAccessStore(state => state.twoFactorError);
  const isTwoFactorLoading = useAnywhereAccessStore(state => state.isTwoFactorLoading);
  const isTwoFactorVerifying = useAnywhereAccessStore(state => state.isTwoFactorVerifying);
  const setTwoFactorCode = useAnywhereAccessStore(state => state.setTwoFactorCode);
  const setTwoFactorDeviceLabel = useAnywhereAccessStore(state => state.setTwoFactorDeviceLabel);
  const setTwoFactorError = useAnywhereAccessStore(state => state.setTwoFactorError);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.anywhereAccessOverlay}>
        <View style={styles.anywhereAccessContainer}>
          <View
            style={[
              styles.anywhereAccessHeader,
              !isDesktopUnreachable && !isConnectionLost && styles.anywhereAccessHeaderBlue,
            ]}
          >
            <View style={styles.anywhereAccessHeaderContent}>
              {isDesktopUnreachable || isConnectionLost ? (
                <WifiOff
                  size={16}
                  color={isConnectionLost ? '#f59e0b' : '#f59e0b'}
                  strokeWidth={2.2}
                />
              ) : (
                <View style={styles.shieldIconContainer}>
                  <ShieldCheck size={20} color="#93c5fd" strokeWidth={2} />
                </View>
              )}
              <View style={styles.anywhereAccessHeaderText}>
                <Text
                  style={[
                    styles.anywhereAccessTitle,
                    !isDesktopUnreachable && !isConnectionLost && styles.anywhereAccessTitleBlue,
                  ]}
                >
                  {isConnectionLost
                    ? 'Connection Lost'
                    : isDesktopUnreachable
                      ? 'Desktop Unreachable'
                      : 'Verify this device'}
                </Text>
                <Text
                  style={[
                    styles.anywhereAccessSubtitle,
                    !isDesktopUnreachable && !isConnectionLost && styles.anywhereAccessSubtitleBlue,
                  ]}
                >
                  {isConnectionLost
                    ? 'Your desktop app may have restarted'
                    : isDesktopUnreachable
                      ? 'Enable Anywhere Access on your desktop'
                      : 'Enter the one-time code from your desktop app'}
                </Text>
              </View>
            </View>
            <TouchableOpacity style={styles.menuCloseButton} onPress={onClose}>
              <X
                size={20}
                color={isDesktopUnreachable || isConnectionLost ? '#94a3b8' : '#93c5fd'}
                strokeWidth={2.2}
              />
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.twoFactorScrollView}
            contentContainerStyle={styles.twoFactorContent}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {isConnectionLost ? (
              <>
                <Text style={styles.twoFactorInstructions}>
                  The connection to your desktop app was lost. This usually happens when the desktop
                  app restarts.
                </Text>
                <View style={styles.setupStepsList}>
                  <View style={styles.setupStep}>
                    <Text style={styles.setupStepNumber}>1</Text>
                    <Text style={styles.setupStepText}>Make sure your desktop app is running</Text>
                  </View>
                  <View style={styles.setupStep}>
                    <Text style={styles.setupStepNumber}>2</Text>
                    <Text style={styles.setupStepText}>
                      Tap "Reconnect" below to re-establish the connection
                    </Text>
                  </View>
                </View>
                <View style={styles.anywhereAccessFooter}>
                  <TouchableOpacity style={styles.anywhereAccessRetryButton} onPress={onReconnect}>
                    <RefreshCw size={14} color="#fff" strokeWidth={2.2} />
                    <Text style={styles.twoFactorVerifyButtonText}>Reconnect</Text>
                  </TouchableOpacity>
                </View>
              </>
            ) : isDesktopUnreachable ? (
              <>
                <Text style={styles.twoFactorInstructions}>
                  Your desktop app is not reachable. To use Anywhere Access:
                </Text>
                <View style={styles.setupStepsList}>
                  <View style={styles.setupStep}>
                    <Text style={styles.setupStepNumber}>1</Text>
                    <Text style={styles.setupStepText}>
                      Open the Aglit AI desktop app on your computer
                    </Text>
                  </View>
                  <View style={styles.setupStep}>
                    <Text style={styles.setupStepNumber}>2</Text>
                    <Text style={styles.setupStepText}>
                      Login with the same account you use on mobile
                    </Text>
                  </View>
                  <View style={styles.setupStep}>
                    <Text style={styles.setupStepNumber}>3</Text>
                    <Text style={styles.setupStepText}>Go to Settings (gear icon in sidebar)</Text>
                  </View>
                  <View style={styles.setupStep}>
                    <Text style={styles.setupStepNumber}>4</Text>
                    <Text style={styles.setupStepText}>
                      Find "Anywhere Access" and enable the toggle
                    </Text>
                  </View>
                  <View style={styles.setupStep}>
                    <Text style={styles.setupStepNumber}>5</Text>
                    <Text style={styles.setupStepText}>
                      Keep the desktop app running while using mobile
                    </Text>
                  </View>
                </View>
                <View style={styles.screenshotContainer}>
                  <Image
                    source={setupImageSource}
                    style={styles.screenshotImage}
                    resizeMode="contain"
                  />
                </View>
              </>
            ) : (
              <>
                {isTwoFactorLoading && !twoFactorChallenge ? (
                  <View style={styles.twoFactorLoadingContainer}>
                    <ActivityIndicator size="small" color="#60a5fa" />
                    <Text style={styles.twoFactorLoadingText}>
                      {t('mobile.connectingToDesktop')}
                    </Text>
                  </View>
                ) : (
                  <>
                    <View style={styles.twoFactorInputGroup}>
                      <View style={styles.twoFactorLabelRow}>
                        <Text style={styles.twoFactorLabelBlue}>6-DIGIT CODE</Text>
                        <TouchableOpacity
                          onPress={onRequestChallenge}
                          disabled={isTwoFactorLoading}
                        >
                          <Text
                            style={[
                              styles.twoFactorResendLink,
                              isTwoFactorLoading && styles.twoFactorResendButtonTextDisabled,
                            ]}
                          >
                            {isTwoFactorLoading ? t('mobile.sending') : t('mobile.sendNewCode')}
                          </Text>
                        </TouchableOpacity>
                      </View>
                      <TextInput
                        ref={ref => {
                          pinInputRefs.current[0] = ref;
                        }}
                        style={styles.twoFactorCodeInput}
                        value={twoFactorCode}
                        onChangeText={text => {
                          const digits = text.replace(/\D/g, '').slice(0, 6);
                          setTwoFactorCode(digits);
                          setTwoFactorError(null);
                        }}
                        keyboardType="number-pad"
                        maxLength={6}
                        autoFocus
                        autoCorrect={false}
                        autoCapitalize="none"
                        textContentType="oneTimeCode"
                        placeholder="000000"
                        placeholderTextColor="rgba(96, 165, 250, 0.3)"
                      />
                    </View>

                    <View style={styles.twoFactorInputGroup}>
                      <Text style={styles.twoFactorLabelBlue}>DEVICE NAME</Text>
                      <TextInput
                        style={styles.twoFactorDeviceInput}
                        value={twoFactorDeviceLabel}
                        onChangeText={setTwoFactorDeviceLabel}
                        placeholder="Friendly name for this device"
                        placeholderTextColor="#64748b"
                      />
                      <Text style={styles.twoFactorHintBlue}>
                        This name appears in the desktop app when approving remote devices.
                      </Text>
                    </View>

                    {twoFactorError && (
                      <View style={styles.twoFactorErrorContainer}>
                        <Text style={styles.twoFactorErrorText}>{twoFactorError}</Text>
                      </View>
                    )}

                    <TouchableOpacity
                      style={[
                        styles.twoFactorGradientButton,
                        (isTwoFactorVerifying ||
                          isTwoFactorLoading ||
                          !twoFactorChallenge ||
                          twoFactorCode.length !== 6) &&
                          styles.twoFactorButtonDisabled,
                      ]}
                      onPress={() => {
                        Keyboard.dismiss();
                        onVerify();
                      }}
                      disabled={
                        isTwoFactorVerifying ||
                        isTwoFactorLoading ||
                        !twoFactorChallenge ||
                        twoFactorCode.length !== 6
                      }
                      activeOpacity={0.8}
                    >
                      <LinearGradient
                        colors={['#2563eb', '#0ea5e9', '#06b6d4']}
                        start={{ x: 0, y: 0 }}
                        end={{ x: 1, y: 0 }}
                        style={styles.twoFactorGradientInner}
                      >
                        {isTwoFactorVerifying ? (
                          <>
                            <ActivityIndicator size="small" color="#fff" />
                            <Text style={styles.twoFactorGradientButtonText}>Verifying...</Text>
                          </>
                        ) : (
                          <Text style={styles.twoFactorGradientButtonText}>Verify & Connect</Text>
                        )}
                      </LinearGradient>
                    </TouchableOpacity>

                    <Text style={styles.twoFactorFooterHint}>
                      Need the code? Open the Aglit desktop app and look for the Anywhere Access
                      approval dialog.
                    </Text>
                  </>
                )}
              </>
            )}
          </ScrollView>

          {isDesktopUnreachable && (
            <View style={styles.anywhereAccessFooter}>
              <TouchableOpacity style={styles.anywhereAccessRetryButton} onPress={onRetry}>
                <SparklesIcon size={14} color="#fff" strokeWidth={2.2} />
                <Text style={styles.twoFactorVerifyButtonText}>Try Again</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}
