import type { ReactNode } from 'react';
import { ActivityIndicator, Platform, Text, TextInput, TouchableOpacity, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

type MobileUnauthenticatedHeroProps = {
  styles: Record<string, any>;
  titlePrefix: string;
  computerLabel: string;
  workForYouLabel: string;
  withLucasLabel: string;
  subtitle: string;
  requirementNote: string;
  authError: string | null;
  isSigningIn: boolean;
  isAppleAuthAvailable: boolean;
  onSignIn: () => void;
  isEmailLoginVisible: boolean;
  isEmailCodeSent: boolean;
  isEmailIneligible: boolean;
  hasRequestedDemoAccess: boolean;
  emailAddress: string;
  verificationCode: string;
  onShowEmailLogin: () => void;
  onHideEmailLogin: () => void;
  onEmailAddressChange: (value: string) => void;
  onVerificationCodeChange: (value: string) => void;
  onRequestEmailCode: () => void;
  onVerifyEmailCode: () => void;
  onRequestDemoAccess: () => void;
  onXSignIn: () => void;
  onFacebookSignIn: () => void;
  onAppleSignIn: () => void;
  onOpenTerms: () => void;
  onOpenPrivacy: () => void;
  termsLabel: string;
  privacyLabel: string;
  googleLabel: string;
  emailLabel: string;
  emailPlaceholder: string;
  verificationCodePlaceholder: string;
  requestEmailCodeLabel: string;
  verifyEmailCodeLabel: string;
  requestDemoAccessLabel: string;
  emailBackLabel: string;
  emailCodeSentLabel: string;
  emailIneligibleLabel: string;
  emailDemoRequestSuccessLabel: string;
  xLabel: string;
  facebookLabel: string;
  appleLabel: string;
  copyrightLabel: string;
  logoBadge: ReactNode;
};

export function MobileUnauthenticatedHero({
  styles,
  titlePrefix,
  computerLabel,
  workForYouLabel,
  withLucasLabel,
  subtitle,
  requirementNote,
  authError,
  isSigningIn,
  isAppleAuthAvailable,
  onSignIn,
  isEmailLoginVisible,
  isEmailCodeSent,
  isEmailIneligible,
  hasRequestedDemoAccess,
  emailAddress,
  verificationCode,
  onShowEmailLogin,
  onHideEmailLogin,
  onEmailAddressChange,
  onVerificationCodeChange,
  onRequestEmailCode,
  onVerifyEmailCode,
  onRequestDemoAccess,
  onXSignIn,
  onFacebookSignIn,
  onAppleSignIn,
  onOpenTerms,
  onOpenPrivacy,
  termsLabel,
  privacyLabel,
  googleLabel,
  emailLabel,
  emailPlaceholder,
  verificationCodePlaceholder,
  requestEmailCodeLabel,
  verifyEmailCodeLabel,
  requestDemoAccessLabel,
  emailBackLabel,
  emailCodeSentLabel,
  emailIneligibleLabel,
  emailDemoRequestSuccessLabel,
  xLabel,
  facebookLabel,
  appleLabel,
  copyrightLabel,
  logoBadge,
}: MobileUnauthenticatedHeroProps) {
  return (
    <View style={styles.heroCard}>
      <View style={styles.heroCardGradient} />
      <View style={styles.heroCardAccent} />
      <View style={styles.heroContent}>
        {logoBadge}
        <Text style={styles.heroTitle}>
          {titlePrefix} <Text style={styles.heroTitleAccent}>{computerLabel}</Text>
          {'\n'}
          {workForYouLabel}
        </Text>
        <Text style={styles.heroSubtitle}>
          <Text style={styles.heroSubtitleAccent}>{withLucasLabel}</Text> {subtitle}
        </Text>
        <Text style={styles.requirementNote}>{requirementNote}</Text>

        {authError ? <Text style={styles.errorText}>{authError}</Text> : null}

        <View style={styles.unauthenticatedSection}>
          <View style={styles.signInButtonsContainer}>
            <TouchableOpacity
              style={[styles.googleButton, isSigningIn && styles.googleButtonDisabled]}
              disabled={isSigningIn}
              onPress={onSignIn}
              activeOpacity={0.85}
            >
              <View style={styles.googleButtonContent}>
                {isSigningIn ? (
                  <ActivityIndicator color="#4285F4" />
                ) : (
                  <>
                    <Svg width={20} height={20} viewBox="0 0 24 24">
                      <Path
                        fill="#4285F4"
                        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                      />
                      <Path
                        fill="#34A853"
                        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                      />
                      <Path
                        fill="#FBBC05"
                        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                      />
                      <Path
                        fill="#EA4335"
                        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                      />
                    </Svg>
                    <Text style={styles.googleButtonLabel}>{googleLabel}</Text>
                  </>
                )}
              </View>
            </TouchableOpacity>

            {Platform.OS === 'ios' ? (
              <TouchableOpacity
                style={[
                  styles.appleButton,
                  (isSigningIn || !isAppleAuthAvailable) && styles.appleButtonDisabled,
                ]}
                disabled={isSigningIn || !isAppleAuthAvailable}
                onPress={onAppleSignIn}
                activeOpacity={0.85}
              >
                <View style={styles.appleButtonContent}>
                  {isSigningIn ? (
                    <ActivityIndicator color="#ffffff" />
                  ) : (
                    <>
                      <Svg width={18} height={18} viewBox="0 0 24 24">
                        <Path
                          fill="#ffffff"
                          d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"
                        />
                      </Svg>
                      <Text style={styles.appleButtonLabel}>{appleLabel}</Text>
                    </>
                  )}
                </View>
              </TouchableOpacity>
            ) : null}

            <TouchableOpacity
              style={[styles.xButton, isSigningIn && styles.xButtonDisabled]}
              disabled={isSigningIn}
              onPress={onXSignIn}
              activeOpacity={0.85}
            >
              <View style={styles.xButtonContent}>
                {isSigningIn ? (
                  <ActivityIndicator color="#ffffff" />
                ) : (
                  <>
                    <Text style={styles.xButtonIcon}>X</Text>
                    <Text style={styles.xButtonLabel}>{xLabel}</Text>
                  </>
                )}
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.facebookButton, isSigningIn && styles.facebookButtonDisabled]}
              disabled={isSigningIn}
              onPress={onFacebookSignIn}
              activeOpacity={0.85}
            >
              <View style={styles.facebookButtonContent}>
                {isSigningIn ? (
                  <ActivityIndicator color="#ffffff" />
                ) : (
                  <>
                    <Svg width={20} height={20} viewBox="0 0 24 24">
                      <Path
                        fill="#ffffff"
                        d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.03 1.79-4.7 4.53-4.7 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.95.93-1.95 1.88v2.26h3.32l-.53 3.49h-2.79V24C19.61 23.1 24 18.1 24 12.07z"
                      />
                    </Svg>
                    <Text style={styles.facebookButtonLabel}>{facebookLabel}</Text>
                  </>
                )}
              </View>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.emailButton, isSigningIn && styles.emailButtonDisabled]}
              disabled={isSigningIn}
              onPress={onShowEmailLogin}
              activeOpacity={0.85}
            >
              <View style={styles.emailButtonContent}>
                {isSigningIn && isEmailLoginVisible ? (
                  <ActivityIndicator color="#ffffff" />
                ) : (
                  <Text style={styles.emailButtonLabel}>{emailLabel}</Text>
                )}
              </View>
            </TouchableOpacity>

            {isEmailLoginVisible ? (
              <View style={styles.emailLoginCard}>
                <TextInput
                  style={styles.emailLoginInput}
                  value={emailAddress}
                  onChangeText={onEmailAddressChange}
                  placeholder={emailPlaceholder}
                  placeholderTextColor="#94a3b8"
                  keyboardType="email-address"
                  textContentType="emailAddress"
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!isSigningIn}
                />
                {isEmailIneligible ? (
                  <>
                    <Text style={styles.emailEligibilityText}>{emailIneligibleLabel}</Text>
                    {hasRequestedDemoAccess ? (
                      <Text style={styles.emailDemoRequestSuccessText}>
                        {emailDemoRequestSuccessLabel}
                      </Text>
                    ) : (
                      <TouchableOpacity
                        style={[
                          styles.emailLoginPrimaryButton,
                          isSigningIn && styles.emailButtonDisabled,
                        ]}
                        disabled={isSigningIn}
                        onPress={onRequestDemoAccess}
                        activeOpacity={0.85}
                      >
                        <View style={styles.emailLoginPrimaryButtonContent}>
                          {isSigningIn ? (
                            <ActivityIndicator color="#111111" />
                          ) : (
                            <Text style={styles.emailLoginPrimaryButtonLabel}>
                              {requestDemoAccessLabel}
                            </Text>
                          )}
                        </View>
                      </TouchableOpacity>
                    )}
                  </>
                ) : isEmailCodeSent ? (
                  <>
                    <Text style={styles.emailCodeSentText}>{emailCodeSentLabel}</Text>
                    <TextInput
                      style={styles.emailLoginInput}
                      value={verificationCode}
                      onChangeText={onVerificationCodeChange}
                      placeholder={verificationCodePlaceholder}
                      placeholderTextColor="#94a3b8"
                      keyboardType="number-pad"
                      textContentType="oneTimeCode"
                      autoCapitalize="none"
                      autoCorrect={false}
                      maxLength={6}
                      editable={!isSigningIn}
                    />
                  </>
                ) : null}
                <View style={styles.emailLoginActionRow}>
                  {!isEmailIneligible ? (
                    <TouchableOpacity
                      style={[
                        styles.emailLoginPrimaryButton,
                        isSigningIn && styles.emailButtonDisabled,
                      ]}
                      disabled={isSigningIn}
                      onPress={isEmailCodeSent ? onVerifyEmailCode : onRequestEmailCode}
                      activeOpacity={0.85}
                    >
                      <View style={styles.emailLoginPrimaryButtonContent}>
                        {isSigningIn ? (
                          <ActivityIndicator color="#111111" />
                        ) : (
                          <Text style={styles.emailLoginPrimaryButtonLabel}>
                            {isEmailCodeSent ? verifyEmailCodeLabel : requestEmailCodeLabel}
                          </Text>
                        )}
                      </View>
                    </TouchableOpacity>
                  ) : (
                    <View style={styles.emailLoginActionSpacer} />
                  )}
                  <TouchableOpacity
                    style={styles.emailLoginBackButton}
                    disabled={isSigningIn}
                    onPress={onHideEmailLogin}
                    activeOpacity={0.85}
                  >
                    <Text style={styles.emailLoginBackButtonLabel}>{emailBackLabel}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}
          </View>

          <View style={styles.legalRow}>
            <TouchableOpacity onPress={onOpenTerms}>
              <Text style={styles.legalLink}>{termsLabel}</Text>
            </TouchableOpacity>
            <Text style={styles.legalSeparator}>•</Text>
            <TouchableOpacity onPress={onOpenPrivacy}>
              <Text style={styles.legalLink}>{privacyLabel}</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.footerCopyrightContainer}>
            <Text style={styles.footerCopyright}>{copyrightLabel}</Text>
          </View>
        </View>
      </View>
    </View>
  );
}
