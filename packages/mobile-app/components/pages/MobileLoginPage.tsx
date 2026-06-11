import { useTypedTranslation } from '../../i18n';
import { useMobileLoginPageStore } from '../../stores/mobile-login-page-store';
import { mobileAppStyles as styles } from '../../styles/mobileAppStyles';
import { LogoBadge } from '../common/LogoBadge';
import { MobileEmailAuthDialog } from '../dialogs/MobileEmailAuthDialog';
import { MobileUnauthenticatedHero } from '../home/MobileUnauthenticatedHero';

const monochromeLoginStyles = {
  ...styles,
  heroCard: [
    styles.heroCard,
    {
      borderRadius: 0,
      borderColor: '#ffffff',
      backgroundColor: '#000000',
      shadowOpacity: 0,
      elevation: 0,
    },
  ],
  heroCardGradient: [
    styles.heroCardGradient,
    {
      borderRadius: 0,
      backgroundColor: '#000000',
      opacity: 1,
    },
  ],
  heroCardAccent: [
    styles.heroCardAccent,
    {
      opacity: 0,
    },
  ],
  logoBadgeHero: [
    styles.logoBadgeHero,
    {
      borderColor: '#ffffff',
      backgroundColor: '#000000',
    },
  ],
  logoBadgeTextHero: [
    styles.logoBadgeTextHero,
    {
      color: '#ffffff',
      letterSpacing: 2,
    },
  ],
  heroTitle: [
    styles.heroTitle,
    {
      color: '#ffffff',
    },
  ],
  heroTitleAccent: [
    styles.heroTitleAccent,
    {
      color: '#ffffff',
    },
  ],
  heroSubtitle: [
    styles.heroSubtitle,
    {
      color: '#d4d4d4',
    },
  ],
  emailButton: [
    styles.emailButton,
    {
      borderWidth: 1,
      borderColor: '#ffffff',
      backgroundColor: '#ffffff',
      shadowOpacity: 0,
      elevation: 0,
    },
  ],
  emailButtonLabel: [
    styles.emailButtonLabel,
    {
      color: '#000000',
      fontWeight: '700',
    },
  ],
  legalLink: [
    styles.legalLink,
    {
      color: '#ffffff',
    },
  ],
  legalSeparator: [
    styles.legalSeparator,
    {
      color: '#737373',
    },
  ],
  footerCopyright: [
    styles.footerCopyright,
    {
      color: '#737373',
    },
  ],
  anywhereAccessOverlay: [
    styles.anywhereAccessOverlay,
    {
      backgroundColor: 'rgba(0, 0, 0, 0.88)',
    },
  ],
  anywhereAccessContainer: [
    styles.anywhereAccessContainer,
    {
      borderColor: '#ffffff',
      backgroundColor: '#000000',
    },
  ],
  anywhereAccessTitleBlue: [
    styles.anywhereAccessTitleBlue,
    {
      color: '#ffffff',
    },
  ],
  anywhereAccessSubtitleBlue: [
    styles.anywhereAccessSubtitleBlue,
    {
      color: '#d4d4d4',
    },
  ],
  shieldIconContainer: [
    styles.shieldIconContainer,
    {
      backgroundColor: '#111111',
      borderWidth: 1,
      borderColor: '#ffffff',
    },
  ],
  twoFactorLabelBlue: [
    styles.twoFactorLabelBlue,
    {
      color: '#d4d4d4',
    },
  ],
  twoFactorDeviceInput: [
    styles.twoFactorDeviceInput,
    {
      borderColor: '#ffffff',
      backgroundColor: '#000000',
      color: '#ffffff',
    },
  ],
  twoFactorCodeInput: [
    styles.twoFactorCodeInput,
    {
      borderColor: '#ffffff',
      backgroundColor: '#000000',
      color: '#ffffff',
    },
  ],
  twoFactorHintBlue: [
    styles.twoFactorHintBlue,
    {
      color: '#d4d4d4',
    },
  ],
  twoFactorInstructions: [
    styles.twoFactorInstructions,
    {
      color: '#d4d4d4',
    },
  ],
  twoFactorFooterHint: [
    styles.twoFactorFooterHint,
    {
      color: '#d4d4d4',
    },
  ],
  twoFactorGradientButton: [
    styles.twoFactorGradientButton,
    {
      borderWidth: 1,
      borderColor: '#ffffff',
      shadowOpacity: 0,
      elevation: 0,
    },
  ],
  twoFactorGradientButtonText: [
    styles.twoFactorGradientButtonText,
    {
      color: '#000000',
      fontWeight: '700',
    },
  ],
};

export function MobileLoginPage() {
  const { t } = useTypedTranslation();
  const state = useMobileLoginPageStore(store => store.pageState);
  if (!state) {
    return null;
  }

  return (
    <>
      <MobileUnauthenticatedHero
        styles={monochromeLoginStyles}
        titleFirstAccent="Aglit"
        titleFirstRest="mobile."
        titleSecondAccent=""
        titleSecondRest=""
        titleThirdAccent=""
        titleThirdRest=""
        subtitle="Sign in to continue."
        termsLabel={t('settings.terms')}
        privacyLabel={t('settings.privacy')}
        googleLabel={t('common.auth.signInWithGoogle')}
        emailLabel="Login with Corporate Email"
        xLabel="Continue with X"
        facebookLabel="Continue with Facebook"
        appleLabel={t('common.auth.signInWithApple')}
        copyrightLabel={t('webApp.footer.copyright', {
          year: new Date().getFullYear(),
        })}
        logoBadge={<LogoBadge variant="hero" />}
        showSocialButtons={false}
        {...state}
      />
      <MobileEmailAuthDialog
        visible={state.isEmailLoginVisible}
        styles={monochromeLoginStyles}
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
