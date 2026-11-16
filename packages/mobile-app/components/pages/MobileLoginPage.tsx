import {MobileAccountServerSetup} from '../account/MobileAccountServerSetup';
import {readMobileAccountServer} from '../../config/accountServerSelection';
import { Platform, Text, View } from 'react-native';
import subscriptionCopy from '../../../host-setup-shared/src/ui/subscription-copy.json';
import productIntro from '../../../host-setup-shared/src/ui/product-intro-copy.json';
import releasePolicy from '../../../host-setup-shared/src/billing/release-policy.json';

import { useTypedTranslation } from '../../i18n';
import { useMobileLoginPageStore } from '../../stores/mobile-login-page-store';
import { APP_SURFACE_BACKGROUND, mobileAppStyles as styles } from '../../styles/mobileAppStyles';
import { MobileEmailAuthDialog } from '../dialogs/MobileEmailAuthDialog';
import { MobileUnauthenticatedHero } from '../home/MobileUnauthenticatedHero';

const INTERFACE_MONO = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'monospace',
});

const newChatLoginStyles = {
  ...styles,
  heroCard: [
    styles.heroCard,
    {
      width: '100%',
      maxWidth: 420,
      alignSelf: 'center',
      marginHorizontal: 0,
      marginBottom: 0,
      paddingVertical: 30,
      paddingHorizontal: 22,
      borderRadius: 2,
      borderWidth: 2,
      borderColor: '#111111',
      backgroundColor: APP_SURFACE_BACKGROUND,
      shadowColor: '#000000',
      shadowOpacity: 0.24,
      shadowRadius: 0,
      shadowOffset: { width: 10, height: 12 },
      elevation: 9,
    },
  ],
  heroCardGradient: [
    styles.heroCardGradient,
    {
      borderRadius: 0,
      backgroundColor: APP_SURFACE_BACKGROUND,
      opacity: 1,
    },
  ],
  heroCardAccent: [
    styles.heroCardAccent,
    {
      top: 0,
      right: 0,
      bottom: undefined,
      height: 5,
      borderRadius: 0,
      backgroundColor: '#111111',
      opacity: 1,
    },
  ],
  heroContent: [
    styles.heroContent,
    {
      gap: 15,
      alignItems: 'stretch',
    },
  ],
  logoBadgeHero: [
    styles.logoBadgeHero,
    {
      alignSelf: 'flex-start',
      borderWidth: 0,
      borderRadius: 0,
      borderColor: 'transparent',
      backgroundColor: 'transparent',
      paddingVertical: 0,
      paddingHorizontal: 0,
    },
  ],
  logoBadgeTextHero: [
    styles.logoBadgeTextHero,
    {
      color: '#111827',
      fontFamily: INTERFACE_MONO,
      fontSize: 9,
      fontWeight: '800',
      letterSpacing: 1.5,
    },
  ],
  heroTitle: [
    styles.heroTitle,
    {
      marginTop: 8,
      color: '#090909',
      fontSize: 38,
      lineHeight: 39,
      fontWeight: '800',
      letterSpacing: -1.8,
      textAlign: 'left',
    },
  ],
  heroTitleAccent: [
    styles.heroTitleAccent,
    {
      color: '#090909',
    },
  ],
  heroSubtitle: [
    styles.heroSubtitle,
    {
      alignSelf: 'stretch',
      borderLeftWidth: 0,
      borderLeftColor: '#111111',
      paddingLeft: 0,
      color: '#525252',
      fontSize: 14,
      lineHeight: 21,
      textAlign: 'left',
      maxWidth: undefined,
    },
  ],
  requirementNote: [styles.requirementNote, { color: '#525252', fontSize: 14, lineHeight: 21, textAlign: 'left', maxWidth: undefined, marginTop: 0 }],
  emailButton: [
    styles.emailButton,
    {
      borderWidth: 1,
      borderRadius: 0,
      borderColor: '#111111',
      backgroundColor: '#111111',
      shadowOpacity: 0,
      elevation: 0,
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
      fontFamily: INTERFACE_MONO,
      fontSize: 11,
      letterSpacing: 0.8,
      textTransform: 'uppercase',
    },
  ],
  googleButton: [
    styles.googleButton,
    {
      borderWidth: 1,
      borderRadius: 0,
      borderColor: '#111111',
      backgroundColor: APP_SURFACE_BACKGROUND,
      shadowOpacity: 0,
      elevation: 0,
    },
  ],
  googleButtonLabel: [
    styles.googleButtonLabel,
    {
      color: '#111111',
      fontWeight: '650',
      fontFamily: INTERFACE_MONO,
      fontSize: 11,
      letterSpacing: 0.6,
    },
  ],
  appleButton: [
    styles.appleButton,
    {
      borderWidth: 1,
      borderRadius: 0,
      borderColor: '#111111',
      backgroundColor: '#111111',
      shadowOpacity: 0,
      elevation: 0,
    },
  ],
  appleButtonLabel: [
    styles.appleButtonLabel,
    {
      fontFamily: INTERFACE_MONO,
      fontSize: 11,
      fontWeight: '700',
      letterSpacing: 0.6,
    },
  ],
  unauthenticatedSection: [
    styles.unauthenticatedSection,
    {
      marginTop: 8,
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
      fontFamily: INTERFACE_MONO,
      fontSize: 10,
      fontWeight: '600',
      letterSpacing: 0.5,
    },
  ],
  legalSeparator: [
    styles.legalSeparator,
    {
      color: '#a3a3a3',
      fontFamily: INTERFACE_MONO,
    },
  ],
  footerCopyright: [
    styles.footerCopyright,
    {
      color: '#a3a3a3',
      fontFamily: INTERFACE_MONO,
      fontSize: 10,
      letterSpacing: 0.5,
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
      borderWidth: 2,
      borderRadius: 2,
      borderColor: '#111111',
      backgroundColor: APP_SURFACE_BACKGROUND,
    },
  ],
  anywhereAccessTitleBlue: [
    styles.anywhereAccessTitleBlue,
    {
      color: '#111111',
      fontFamily: INTERFACE_MONO,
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
      borderRadius: 0,
      backgroundColor: '#111111',
      borderWidth: 1,
      borderColor: '#111111',
    },
  ],
  twoFactorLabelBlue: [
    styles.twoFactorLabelBlue,
    {
      color: '#525252',
      fontFamily: INTERFACE_MONO,
      fontSize: 10,
      letterSpacing: 0.8,
    },
  ],
  twoFactorDeviceInput: [
    styles.twoFactorDeviceInput,
    {
      borderColor: '#d4d4d4',
      borderRadius: 0,
      backgroundColor: '#ffffff',
      color: '#111111',
      fontFamily: INTERFACE_MONO,
    },
  ],
  twoFactorCodeInput: [
    styles.twoFactorCodeInput,
    {
      borderColor: '#d4d4d4',
      borderRadius: 0,
      backgroundColor: '#ffffff',
      color: '#111111',
      fontFamily: INTERFACE_MONO,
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
      borderRadius: 0,
      borderColor: '#111111',
      backgroundColor: '#111111',
      shadowOpacity: 0.12,
      elevation: 3,
    },
  ],
  twoFactorGradientButtonText: [
    styles.twoFactorGradientButtonText,
    {
      color: '#ffffff',
      fontWeight: '700',
      fontFamily: INTERFACE_MONO,
      fontSize: 11,
      letterSpacing: 0.7,
      textTransform: 'uppercase',
    },
  ],
};

function NewChatLoginWordmark() {
  return (
    <View
      style={[
        styles.logoBadge,
        styles.logoBadgeHero,
        {
          alignSelf: 'flex-start',
          borderWidth: 0,
          borderRadius: 0,
          borderColor: 'transparent',
          backgroundColor: 'transparent',
          paddingVertical: 0,
          paddingHorizontal: 0,
        },
      ]}
    >
      <Text
        style={[
          styles.logoBadgeText,
          styles.logoBadgeTextHero,
          {
            color: '#111111',
            fontFamily: INTERFACE_MONO,
            fontSize: 9,
            fontWeight: '800',
            letterSpacing: 1.5,
          },
        ]}
      >
        AGLIT / VIRTUAL WORKFORCE
      </Text>
    </View>
  );
}

export function MobileLoginPage({ onViewPlans }: { onViewPlans?: () => void }) {
  const { t } = useTypedTranslation();
  const state = useMobileLoginPageStore(store => store.pageState);
  if (!state) {
    return null;
  }

  return (
    <>
      {readMobileAccountServer().origin?<View style={{padding:24,paddingTop:56}}><Text style={{fontSize:28,fontWeight:'700'}}>Company sign-in</Text><Text style={{marginTop:12,color:'#555'}}>Your account is hosted at {readMobileAccountServer().origin}</Text></View>:<MobileUnauthenticatedHero
        styles={newChatLoginStyles}
        titleFirstAccent=""
        titleFirstRest={productIntro.marketingHeadline}
        titleSecondAccent=""
        titleSecondRest=""
        titleThirdAccent=""
        titleThirdRest=""
        subtitle={subscriptionCopy.remoteLoginDescription}
        requirementNote={releasePolicy.paidAccessEnabled ? subscriptionCopy.remoteLoginRequirement : productIntro.freeReleaseNotice}
        onViewPlans={releasePolicy.purchasesEnabled ? onViewPlans : undefined}
        termsLabel={t('settings.terms')}
        privacyLabel={t('settings.privacy')}
        googleLabel={t('common.auth.signInWithGoogle')}
        emailLabel="Login with Corporate Email"
        appleLabel={t('common.auth.signInWithApple')}
        copyrightLabel={t('webApp.footer.copyright', {
          year: new Date().getFullYear(),
        })}
        logoBadge={<NewChatLoginWordmark />}
        {...state}
      />}
      <MobileAccountServerSetup/>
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
        requestDemoAccessLabel="Request email access"
        emailCodeSentLabel="Check your inbox for the 6-digit code."
        emailIneligibleLabel="This email is not enabled yet. Would you like to request email-only access?"
        emailDemoRequestSuccessLabel="Thanks - we received your email access request and will reach out soon."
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
