import { useTypedTranslation } from '../../i18n';
import { useMobileLoginPageStore } from '../../stores/mobile-login-page-store';
import { mobileAppStyles as styles } from '../../styles/mobileAppStyles';
import { LogoBadge } from '../common/LogoBadge';
import { MobileEmailAuthDialog } from '../dialogs/MobileEmailAuthDialog';
import { MobileUnauthenticatedHero } from '../home/MobileUnauthenticatedHero';

export function MobileLoginPage() {
  const { t } = useTypedTranslation();
  const state = useMobileLoginPageStore(store => store.pageState);
  if (!state) {
    return null;
  }

  return (
    <>
      <MobileUnauthenticatedHero
        styles={styles}
        titleFirstAccent="Real"
        titleFirstRest="computers."
        titleSecondAccent="Real"
        titleSecondRest="intelligence."
        titleThirdAccent="Real"
        titleThirdRest="results."
        subtitle="Have your own AI worker do anything, anytime, anywhere."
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
        {...state}
      />
      <MobileEmailAuthDialog
        visible={state.isEmailLoginVisible}
        styles={styles}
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
