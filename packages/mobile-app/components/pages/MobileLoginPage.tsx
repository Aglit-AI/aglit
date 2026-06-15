import { Image, Text, View } from 'react-native';

import { useTypedTranslation } from '../../i18n';
import { useMobileLoginPageStore } from '../../stores/mobile-login-page-store';
import { mobileAppStyles as styles } from '../../styles/mobileAppStyles';
import { MobileEmailAuthDialog } from '../dialogs/MobileEmailAuthDialog';
import { MobileUnauthenticatedHero } from '../home/MobileUnauthenticatedHero';

const AGLIT_BLUE = '#2563eb';
const AGLIT_BLUE_DARK = '#1d4ed8';

const newChatLoginStyles = {
  ...styles,
  heroCard: [
    styles.heroCard,
    {
      width: '92%',
      maxWidth: 420,
      alignSelf: 'center',
      marginHorizontal: 0,
      marginBottom: 0,
      paddingVertical: 24,
      paddingHorizontal: 20,
      borderRadius: 24,
      borderColor: 'rgba(37, 99, 235, 0.18)',
      backgroundColor: '#ffffff',
      shadowColor: AGLIT_BLUE,
      shadowOpacity: 0.16,
      shadowRadius: 24,
      shadowOffset: { width: 0, height: 16 },
      elevation: 7,
      transform: [{ translateY: -42 }],
    },
  ],
  heroCardGradient: [
    styles.heroCardGradient,
    {
      borderRadius: 24,
      backgroundColor: '#ffffff',
      opacity: 1,
    },
  ],
  heroCardAccent: [
    styles.heroCardAccent,
    {
      borderRadius: 24,
      backgroundColor: 'transparent',
      opacity: 0,
    },
  ],
  heroContent: [
    styles.heroContent,
    {
      gap: 12,
    },
  ],
  logoBadgeHero: [
    styles.logoBadgeHero,
    {
      borderColor: 'rgba(37, 99, 235, 0.22)',
      backgroundColor: '#eff6ff',
      paddingVertical: 7,
      paddingHorizontal: 14,
    },
  ],
  logoBadgeLogo: [
    styles.logoBadgeLogo,
    {
      tintColor: AGLIT_BLUE,
    },
  ],
  logoBadgeTextHero: [
    styles.logoBadgeTextHero,
    {
      color: AGLIT_BLUE_DARK,
      letterSpacing: 2.4,
    },
  ],
  heroTitle: [
    styles.heroTitle,
    {
      marginTop: 8,
      color: '#0f172a',
      fontSize: 32,
      lineHeight: 37,
      fontWeight: '800',
      letterSpacing: 0,
    },
  ],
  heroTitleAccent: [
    styles.heroTitleAccent,
    {
      color: AGLIT_BLUE,
    },
  ],
  heroSubtitle: [
    styles.heroSubtitle,
    {
      color: '#525252',
      fontSize: 15,
      lineHeight: 22,
      maxWidth: 280,
    },
  ],
  emailButton: [
    styles.emailButton,
    {
      borderWidth: 1,
      borderColor: AGLIT_BLUE,
      backgroundColor: AGLIT_BLUE,
      shadowColor: AGLIT_BLUE,
      shadowOpacity: 0.22,
      shadowRadius: 14,
      shadowOffset: { width: 0, height: 9 },
      elevation: 4,
    },
  ],
  emailButtonContent: [
    styles.emailButtonContent,
    {
      paddingVertical: 13,
      paddingHorizontal: 18,
    },
  ],
  emailButtonLabel: [
    styles.emailButtonLabel,
    {
      color: '#ffffff',
      fontWeight: '700',
      fontSize: 15,
    },
  ],
  googleButton: [
    styles.googleButton,
    {
      borderWidth: 1,
      borderColor: 'rgba(37, 99, 235, 0.16)',
      backgroundColor: '#ffffff',
      shadowColor: AGLIT_BLUE,
      shadowOpacity: 0.06,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 7 },
      elevation: 2,
    },
  ],
  googleButtonLabel: [
    styles.googleButtonLabel,
    {
      color: '#111111',
      fontWeight: '650',
      fontSize: 15,
    },
  ],
  appleButton: [
    styles.appleButton,
    {
      borderWidth: 1,
      borderColor: AGLIT_BLUE,
      backgroundColor: '#111111',
      shadowColor: '#000000',
      shadowOpacity: 0.12,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 7 },
      elevation: 2,
    },
  ],
  unauthenticatedSection: [
    styles.unauthenticatedSection,
    {
      marginTop: 16,
      gap: 18,
      flexGrow: 0,
    },
  ],
  signInButtonsContainer: [
    styles.signInButtonsContainer,
    {
      gap: 10,
      width: '100%',
    },
  ],
  legalRow: [
    styles.legalRow,
    {
      marginTop: 4,
    },
  ],
  legalLink: [
    styles.legalLink,
    {
      color: '#404040',
      fontSize: 13,
      fontWeight: '600',
    },
  ],
  legalSeparator: [
    styles.legalSeparator,
    {
      color: '#a3a3a3',
    },
  ],
  footerCopyright: [
    styles.footerCopyright,
    {
      color: '#a3a3a3',
      fontSize: 12,
    },
  ],
  anywhereAccessOverlay: [
    styles.anywhereAccessOverlay,
    {
      backgroundColor: 'rgba(23, 23, 23, 0.35)',
    },
  ],
  anywhereAccessContainer: [
    styles.anywhereAccessContainer,
    {
      borderColor: '#e5e5e5',
      backgroundColor: '#ffffff',
    },
  ],
  anywhereAccessTitleBlue: [
    styles.anywhereAccessTitleBlue,
    {
      color: '#111111',
    },
  ],
  anywhereAccessSubtitleBlue: [
    styles.anywhereAccessSubtitleBlue,
    {
      color: '#525252',
    },
  ],
  shieldIconContainer: [
    styles.shieldIconContainer,
    {
      backgroundColor: '#f5f5f5',
      borderWidth: 1,
      borderColor: '#e5e5e5',
    },
  ],
  twoFactorLabelBlue: [
    styles.twoFactorLabelBlue,
    {
      color: '#525252',
    },
  ],
  twoFactorDeviceInput: [
    styles.twoFactorDeviceInput,
    {
      borderColor: '#d4d4d4',
      backgroundColor: '#ffffff',
      color: '#111111',
    },
  ],
  twoFactorCodeInput: [
    styles.twoFactorCodeInput,
    {
      borderColor: '#d4d4d4',
      backgroundColor: '#ffffff',
      color: '#111111',
    },
  ],
  twoFactorHintBlue: [
    styles.twoFactorHintBlue,
    {
      color: '#525252',
    },
  ],
  twoFactorInstructions: [
    styles.twoFactorInstructions,
    {
      color: '#525252',
    },
  ],
  twoFactorFooterHint: [
    styles.twoFactorFooterHint,
    {
      color: '#737373',
    },
  ],
  twoFactorGradientButton: [
    styles.twoFactorGradientButton,
    {
      borderWidth: 1,
      borderColor: AGLIT_BLUE,
      shadowOpacity: 0.12,
      elevation: 3,
    },
  ],
  twoFactorGradientButtonText: [
    styles.twoFactorGradientButtonText,
    {
      color: '#ffffff',
      fontWeight: '700',
    },
  ],
};

function NewChatLoginLogoBadge() {
  return (
    <View
      style={[
        styles.logoBadge,
        styles.logoBadgeHero,
        {
          borderColor: 'rgba(37, 99, 235, 0.22)',
          backgroundColor: '#eff6ff',
          paddingVertical: 7,
          paddingHorizontal: 14,
        },
      ]}
    >
      <Image
        source={require('../../assets/icon-trimmed.png')}
        style={[styles.logoBadgeLogo, styles.logoBadgeLogoHero, { tintColor: AGLIT_BLUE }]}
        resizeMode="contain"
      />
      <Text
        style={[
          styles.logoBadgeText,
          styles.logoBadgeTextHero,
          {
            color: AGLIT_BLUE_DARK,
            letterSpacing: 2.4,
          },
        ]}
      >
        Aglit AI
      </Text>
    </View>
  );
}

export function MobileLoginPage() {
  const { t } = useTypedTranslation();
  const state = useMobileLoginPageStore(store => store.pageState);
  if (!state) {
    return null;
  }

  return (
    <>
      <MobileUnauthenticatedHero
        styles={newChatLoginStyles}
        titleFirstAccent="Aglit AI"
        titleFirstRest=""
        titleSecondAccent=""
        titleSecondRest=""
        titleThirdAccent=""
        titleThirdRest=""
        subtitle="Sign in to your workspace."
        termsLabel={t('settings.terms')}
        privacyLabel={t('settings.privacy')}
        googleLabel={t('common.auth.signInWithGoogle')}
        emailLabel="Login with Company Email"
        appleLabel={t('common.auth.signInWithApple')}
        copyrightLabel={t('webApp.footer.copyright', {
          year: new Date().getFullYear(),
        })}
        logoBadge={<NewChatLoginLogoBadge />}
        {...state}
      />
      <MobileEmailAuthDialog
        visible={state.isEmailLoginVisible}
        styles={newChatLoginStyles}
        authError={state.authError}
        isSigningIn={state.isSigningIn}
        isEmailCodeSent={state.isEmailCodeSent}
        emailDebugCodeHint={state.emailDebugCodeHint}
        isEmailIneligible={state.isEmailIneligible}
        hasRequestedDemoAccess={state.hasRequestedDemoAccess}
        emailAddress={state.emailAddress}
        verificationCode={state.verificationCode}
        emailPlaceholder="allen@aglit.ai"
        verificationCodePlaceholder="000000"
        requestEmailCodeLabel="Email me a code"
        verifyEmailCodeLabel="Sign in with code"
        requestDemoAccessLabel="Request to be added"
        emailCodeSentLabel="Check your inbox for the 6-digit code."
        emailIneligibleLabel="Your company is currently not eligible. Would you like to request to be added?"
        emailDemoRequestSuccessLabel="Thanks - we received your demo request and will reach out soon."
        onClose={state.onHideEmailLogin}
        onEmailAddressChange={state.onEmailAddressChange}
        onVerificationCodeChange={state.onVerificationCodeChange}
        onRequestEmailCode={state.onRequestEmailCode}
        onVerifyEmailCode={state.onVerifyEmailCode}
        onRequestDemoAccess={state.onRequestDemoAccess}
      />
    </>
  );
}
