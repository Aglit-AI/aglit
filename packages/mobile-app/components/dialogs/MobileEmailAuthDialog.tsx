import {
  ActivityIndicator,
  Keyboard,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

import { LinearGradient } from 'expo-linear-gradient';
import { Mail, Sparkles as SparklesIcon, X } from 'lucide-react-native';

import { MobileAppModal } from '../common/MobileAppModal';

type MobileEmailAuthDialogProps = {
  visible: boolean;
  styles: any;
  authError: string | null;
  isSigningIn: boolean;
  isEmailCodeSent: boolean;
  isEmailIneligible: boolean;
  hasRequestedDemoAccess: boolean;
  emailAddress: string;
  verificationCode: string;
  emailPlaceholder: string;
  verificationCodePlaceholder: string;
  requestEmailCodeLabel: string;
  verifyEmailCodeLabel: string;
  requestDemoAccessLabel: string;
  emailCodeSentLabel: string;
  emailDebugCodeHint?: string | null;
  emailIneligibleLabel: string;
  emailDemoRequestSuccessLabel: string;
  onClose: () => void;
  onEmailAddressChange: (value: string) => void;
  onVerificationCodeChange: (value: string) => void;
  onRequestEmailCode: () => void;
  onVerifyEmailCode: () => void;
  onRequestDemoAccess: () => void;
};

export function MobileEmailAuthDialog({
  visible,
  styles,
  authError,
  isSigningIn,
  isEmailCodeSent,
  isEmailIneligible,
  hasRequestedDemoAccess,
  emailAddress,
  verificationCode,
  emailPlaceholder,
  verificationCodePlaceholder,
  requestEmailCodeLabel,
  verifyEmailCodeLabel,
  requestDemoAccessLabel,
  emailCodeSentLabel,
  emailDebugCodeHint,
  emailIneligibleLabel,
  emailDemoRequestSuccessLabel,
  onClose,
  onEmailAddressChange,
  onVerificationCodeChange,
  onRequestEmailCode,
  onVerifyEmailCode,
  onRequestDemoAccess,
}: MobileEmailAuthDialogProps): React.JSX.Element {
  const title = isEmailIneligible
    ? 'Request access'
    : isEmailCodeSent
      ? 'Verify your email'
      : 'Login with Corporate Email';
  const subtitle = isEmailIneligible
    ? 'Your company is not enabled yet.'
    : isEmailCodeSent
      ? 'Enter the 6-digit code we emailed you.'
      : 'Enter your corporate email to receive a one-time sign-in code.';

  return (
    <MobileAppModal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.anywhereAccessOverlay}>
        <View style={[styles.anywhereAccessContainer, styles.emailAuthContainer]}>
          <View style={[styles.anywhereAccessHeader, styles.anywhereAccessHeaderBlue]}>
            <View style={styles.anywhereAccessHeaderContent}>
              <View style={styles.shieldIconContainer}>
                <Mail size={20} color="#93c5fd" strokeWidth={2} />
              </View>
              <View style={styles.anywhereAccessHeaderText}>
                <Text style={[styles.anywhereAccessTitle, styles.anywhereAccessTitleBlue]}>
                  {title}
                </Text>
                <Text style={[styles.anywhereAccessSubtitle, styles.anywhereAccessSubtitleBlue]}>
                  {subtitle}
                </Text>
              </View>
            </View>
            <TouchableOpacity style={styles.menuCloseButton} onPress={onClose}>
              <X size={20} color="#93c5fd" strokeWidth={2.2} />
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.emailAuthScrollView}
            contentContainerStyle={styles.emailAuthContent}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            <View style={styles.twoFactorInputGroup}>
              <Text style={styles.twoFactorLabelBlue}>WORK EMAIL</Text>
              <TextInput
                style={styles.twoFactorDeviceInput}
                value={emailAddress}
                onChangeText={onEmailAddressChange}
                placeholder={emailPlaceholder}
                placeholderTextColor="#64748b"
                keyboardType="email-address"
                textContentType="emailAddress"
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus={!isEmailCodeSent}
                editable={!isSigningIn}
              />
            </View>

            {isEmailIneligible ? (
              <>
                <Text style={styles.twoFactorInstructions}>{emailIneligibleLabel}</Text>
                {hasRequestedDemoAccess ? (
                  <Text style={styles.emailDemoRequestSuccessText}>
                    {emailDemoRequestSuccessLabel}
                  </Text>
                ) : null}
              </>
            ) : isEmailCodeSent ? (
              <>
                <View style={styles.twoFactorInputGroup}>
                  <View style={styles.twoFactorLabelRow}>
                    <Text style={styles.twoFactorLabelBlue}>6-DIGIT CODE</Text>
                    <TouchableOpacity onPress={onRequestEmailCode} disabled={isSigningIn}>
                      <Text
                        style={[
                          styles.twoFactorResendLink,
                          isSigningIn && styles.twoFactorResendButtonTextDisabled,
                        ]}
                      >
                        {isSigningIn ? 'SENDING' : 'RESEND'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  <TextInput
                    style={styles.twoFactorCodeInput}
                    value={verificationCode}
                    onChangeText={onVerificationCodeChange}
                    placeholder={verificationCodePlaceholder}
                    placeholderTextColor="rgba(96, 165, 250, 0.3)"
                    keyboardType="number-pad"
                    textContentType="oneTimeCode"
                    autoCapitalize="none"
                    autoCorrect={false}
                    maxLength={6}
                    autoFocus
                    editable={!isSigningIn}
                  />
                  <Text style={styles.twoFactorFooterHint}>{emailCodeSentLabel}</Text>
                  {emailDebugCodeHint ? (
                    <Text style={styles.twoFactorFooterHint}>{emailDebugCodeHint}</Text>
                  ) : null}
                </View>
              </>
            ) : (
              <Text style={styles.twoFactorHintBlue}>
                We&apos;ll send a one-time code to this address.
              </Text>
            )}

            {authError ? (
              <View style={styles.twoFactorErrorContainer}>
                <Text style={styles.twoFactorErrorText}>{authError}</Text>
              </View>
            ) : null}

            <TouchableOpacity
              style={[
                styles.twoFactorGradientButton,
                (isSigningIn ||
                  (!isEmailIneligible &&
                    (!emailAddress.trim() ||
                      (isEmailCodeSent && verificationCode.length !== 6)))) &&
                  styles.twoFactorButtonDisabled,
              ]}
              onPress={() => {
                Keyboard.dismiss();
                if (isEmailIneligible) {
                  onRequestDemoAccess();
                  return;
                }
                if (isEmailCodeSent) {
                  onVerifyEmailCode();
                  return;
                }
                onRequestEmailCode();
              }}
              disabled={
                isSigningIn ||
                (!isEmailIneligible &&
                  (!emailAddress.trim() || (isEmailCodeSent && verificationCode.length !== 6)))
              }
              activeOpacity={0.8}
            >
              <LinearGradient
                colors={['#2563eb', '#0ea5e9', '#06b6d4']}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 0 }}
                style={styles.twoFactorGradientInner}
              >
                {isSigningIn ? (
                  <>
                    <ActivityIndicator size="small" color="#fff" />
                    <Text style={styles.twoFactorGradientButtonText}>
                      {isEmailIneligible
                        ? 'Submitting...'
                        : isEmailCodeSent
                          ? 'Signing in...'
                          : 'Sending code...'}
                    </Text>
                  </>
                ) : (
                  <>
                    {isEmailIneligible ? (
                      <SparklesIcon size={14} color="#fff" strokeWidth={2.2} />
                    ) : null}
                    <Text style={styles.twoFactorGradientButtonText}>
                      {isEmailIneligible
                        ? requestDemoAccessLabel
                        : isEmailCodeSent
                          ? verifyEmailCodeLabel
                          : requestEmailCodeLabel}
                    </Text>
                  </>
                )}
              </LinearGradient>
            </TouchableOpacity>
          </ScrollView>
        </View>
      </View>
    </MobileAppModal>
  );
}
