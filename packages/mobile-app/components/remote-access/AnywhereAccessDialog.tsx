import React from 'react';
import {
  ActivityIndicator,
  Image,
  Keyboard,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import { LinearGradient } from 'expo-linear-gradient';
import { RefreshCw, ShieldCheck, Sparkles as SparklesIcon, WifiOff, X } from 'lucide-react-native';

import { MobileAppModal } from '../common/MobileAppModal';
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
  landscapeOnly?: boolean;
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
  landscapeOnly = false,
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
    <MobileAppModal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      landscapeOnly={landscapeOnly}
    >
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
                    ? t('mobile.twoFactor.connectionLost')
                    : isDesktopUnreachable
                      ? t('mobile.twoFactor.desktopUnreachable')
                      : t('mobile.twoFactor.verifyDevice')}
                </Text>
                <Text
                  style={[
                    styles.anywhereAccessSubtitle,
                    !isDesktopUnreachable && !isConnectionLost && styles.anywhereAccessSubtitleBlue,
                  ]}
                >
                  {isConnectionLost
                    ? t('mobile.twoFactor.desktopMayHaveRestarted')
                    : isDesktopUnreachable
                      ? t('mobile.twoFactor.enableAnywhereAccess')
                      : t('mobile.twoFactor.enterOneTimeCode')}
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
                  {t('mobile.twoFactor.connectionLostDescription')}
                </Text>
                <View style={styles.setupStepsList}>
                  <View style={styles.setupStep}>
                    <Text style={styles.setupStepNumber}>1</Text>
                    <Text style={styles.setupStepText}>
                      {t('mobile.twoFactor.stepMakeSureRunning')}
                    </Text>
                  </View>
                  <View style={styles.setupStep}>
                    <Text style={styles.setupStepNumber}>2</Text>
                    <Text style={styles.setupStepText}>
                      {t('mobile.twoFactor.stepTapReconnect')}
                    </Text>
                  </View>
                </View>
                <View style={styles.anywhereAccessFooter}>
                  <TouchableOpacity style={styles.anywhereAccessRetryButton} onPress={onReconnect}>
                    <RefreshCw size={14} color="#fff" strokeWidth={2.2} />
                    <Text style={styles.twoFactorVerifyButtonText}>
                      {t('mobile.twoFactor.reconnect')}
                    </Text>
                  </TouchableOpacity>
                </View>
              </>
            ) : isDesktopUnreachable ? (
              <>
                <Text style={styles.twoFactorInstructions}>
                  {t('mobile.twoFactor.desktopUnreachableDescription')}
                </Text>
                <View style={styles.setupStepsList}>
                  <View style={styles.setupStep}>
                    <Text style={styles.setupStepNumber}>1</Text>
                    <Text style={styles.setupStepText}>
                      {t('mobile.twoFactor.stepOpenDesktop')}
                    </Text>
                  </View>
                  <View style={styles.setupStep}>
                    <Text style={styles.setupStepNumber}>2</Text>
                    <Text style={styles.setupStepText}>
                      {t('mobile.twoFactor.stepLoginSameAccount')}
                    </Text>
                  </View>
                  <View style={styles.setupStep}>
                    <Text style={styles.setupStepNumber}>3</Text>
                    <Text style={styles.setupStepText}>
                      {t('mobile.twoFactor.stepGoToSettings')}
                    </Text>
                  </View>
                  <View style={styles.setupStep}>
                    <Text style={styles.setupStepNumber}>4</Text>
                    <Text style={styles.setupStepText}>
                      {t('mobile.twoFactor.stepEnableToggle')}
                    </Text>
                  </View>
                  <View style={styles.setupStep}>
                    <Text style={styles.setupStepNumber}>5</Text>
                    <Text style={styles.setupStepText}>
                      {t('mobile.twoFactor.stepKeepRunning')}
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
                        <Text style={styles.twoFactorLabelBlue}>
                          {t('mobile.twoFactor.sixDigitCode')}
                        </Text>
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
                      <Text style={styles.twoFactorLabelBlue}>
                        {t('mobile.twoFactor.deviceName')}
                      </Text>
                      <TextInput
                        style={styles.twoFactorDeviceInput}
                        value={twoFactorDeviceLabel}
                        onChangeText={setTwoFactorDeviceLabel}
                        placeholder={t('mobile.twoFactor.deviceNamePlaceholder')}
                        placeholderTextColor="#64748b"
                      />
                      <Text style={styles.twoFactorHintBlue}>
                        {t('mobile.twoFactor.deviceNameHint')}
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
                            <Text style={styles.twoFactorGradientButtonText}>
                              {t('mobile.twoFactor.verifying')}
                            </Text>
                          </>
                        ) : (
                          <Text style={styles.twoFactorGradientButtonText}>
                            {t('mobile.twoFactor.verifyAndConnect')}
                          </Text>
                        )}
                      </LinearGradient>
                    </TouchableOpacity>

                    <Text style={styles.twoFactorFooterHint}>
                      {t('mobile.twoFactor.needCodeHint')}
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
                <Text style={styles.twoFactorVerifyButtonText}>{t('common.action.tryAgain')}</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      </View>
    </MobileAppModal>
  );
}
