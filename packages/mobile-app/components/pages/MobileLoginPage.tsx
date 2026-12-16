import {MobileAccountServerSetup} from '../account/MobileAccountServerSetup';
import {readMobileAccountServer} from '../../config/accountServerSelection';
import { Platform, Text, View } from 'react-native';
import subscriptionCopy from '../../../host-setup-shared/src/ui/subscription-copy.json';
import productIntro from '../../../host-setup-shared/src/ui/product-intro-copy.json';
import releasePolicy from '../../../host-setup-shared/src/billing/release-policy.json';

import { useTypedTranslation } from '../../i18n';
import { useMemo, useState } from 'react';
import { useDevicePalette } from '../../styles/devicePalette';
import { useMobileLoginPageStore } from '../../stores/mobile-login-page-store';
import { APP_SURFACE_BACKGROUND, mobileAppStyles as styles } from '../../styles/mobileAppStyles';
import { MobileEmailAuthDialog } from '../dialogs/MobileEmailAuthDialog';
import { MobileUnauthenticatedHero } from '../home/MobileUnauthenticatedHero';

const INTERFACE_MONO = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'monospace',
});

const createLoginStyles = (palette: ReturnType<typeof useDevicePalette>) => ({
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
      borderColor: palette.text,
      backgroundColor: palette.dark ? palette.surface : APP_SURFACE_BACKGROUND,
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
      backgroundColor: palette.dark ? palette.surface : APP_SURFACE_BACKGROUND,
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
      backgroundColor: palette.text,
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
      color: palette.text,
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
      color: palette.text,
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
      color: palette.text,
    },
  ],
  heroSubtitle: [
    styles.heroSubtitle,
    {
      alignSelf: 'stretch',
      borderLeftWidth: 0,
      borderLeftColor: '#111111',
      paddingLeft: 0,
      color: palette.secondary,
      fontSize: 14,
      lineHeight: 21,
      textAlign: 'left',
      maxWidth: undefined,
    },
  ],
  requirementNote: [styles.requirementNote, { color: palette.secondary, fontSize: 14, lineHeight: 21, textAlign: 'left', maxWidth: undefined, marginTop: 0 }],
  emailButton: [
    styles.emailButton,
    {
      borderWidth: 1,
      borderRadius: 0,
      borderColor: palette.action,
      backgroundColor: palette.action,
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
      color: palette.onAction,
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
      borderColor: palette.border,
      backgroundColor: palette.dark ? palette.surface : APP_SURFACE_BACKGROUND,
      shadowOpacity: 0,
      elevation: 0,
    },
  ],
  googleButtonLabel: [
    styles.googleButtonLabel,
    {
      color: palette.text,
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
      color: palette.secondary,
      fontFamily: INTERFACE_MONO,
      fontSize: 10,
      fontWeight: '600',
      letterSpacing: 0.5,
    },
  ],
  legalSeparator: [
    styles.legalSeparator,
    {
      color: palette.secondary,
      fontFamily: INTERFACE_MONO,
    },
  ],
  footerCopyright: [
    styles.footerCopyright,
    {
      color: palette.secondary,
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
      borderColor: palette.border,
      backgroundColor: palette.dark ? palette.surface : APP_SURFACE_BACKGROUND,
    },
  ],
  anywhereAccessTitleBlue: [
    styles.anywhereAccessTitleBlue,
    {
      color: palette.text,
      fontFamily: INTERFACE_MONO,
    },
  ],
  anywhereAccessSubtitleBlue: [
    styles.anywhereAccessSubtitleBlue,
    {
      color: palette.secondary,
    },
  ],
  shieldIconContainer: [
    styles.shieldIconContainer,
    {
      borderRadius: 0,
      backgroundColor: palette.action,
      borderWidth: 1,
      borderColor: palette.action,
    },
  ],
  twoFactorLabelBlue: [
    styles.twoFactorLabelBlue,
    {
      color: palette.secondary,
      fontFamily: INTERFACE_MONO,
      fontSize: 10,
      letterSpacing: 0.8,
    },
  ],
  twoFactorDeviceInput: [
    styles.twoFactorDeviceInput,
    {
      borderColor: palette.border,
      borderRadius: 0,
      backgroundColor: palette.surface,
      color: palette.text,
      fontFamily: INTERFACE_MONO,
    },
  ],
  twoFactorCodeInput: [
    styles.twoFactorCodeInput,
    {
      borderColor: palette.border,
      borderRadius: 0,
      backgroundColor: palette.surface,
      color: palette.text,
      fontFamily: INTERFACE_MONO,
    },
  ],
  twoFactorHintBlue: [
    styles.twoFactorHintBlue,
    {
      color: palette.secondary,
    },
  ],
  twoFactorInstructions: [
    styles.twoFactorInstructions,
    {
      color: palette.secondary,
    },
  ],
  twoFactorFooterHint: [
    styles.twoFactorFooterHint,
    {
      color: palette.secondary,
    },
  ],
  twoFactorGradientButton: [
    styles.twoFactorGradientButton,
    {
      borderWidth: 1,
      borderRadius: 0,
      borderColor: palette.action,
      backgroundColor: palette.action,
      shadowOpacity: 0.12,
      elevation: 3,
    },
  ],
  twoFactorGradientButtonText: [
    styles.twoFactorGradientButtonText,
    {
      color: palette.onAction,
      fontWeight: '700',
      fontFamily: INTERFACE_MONO,
      fontSize: 11,
      letterSpacing: 0.7,
      textTransform: 'uppercase',
    },
  ],
  menuCloseButton: [styles.menuCloseButton, { borderColor: palette.border, backgroundColor: palette.raised }],
  twoFactorResendLink: [styles.twoFactorResendLink, { color: palette.link }],
  twoFactorErrorText: [styles.twoFactorErrorText, { color: palette.danger }],
  twoFactorErrorContainer: [styles.twoFactorErrorContainer, { backgroundColor: palette.raised, borderColor: palette.border }],
  emailDemoRequestSuccessText: [styles.emailDemoRequestSuccessText, { color: palette.success }],
});

function NewChatLoginWordmark() {
  const palette = useDevicePalette();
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
            color: palette.text,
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
  const palette = useDevicePalette();
  const newChatLoginStyles = useMemo(() => createLoginStyles(palette), [palette]);
  const { t } = useTypedTranslation();
  const state = useMobileLoginPageStore(store => store.pageState);
  const [serverSelectionVersion, setServerSelectionVersion] = useState(0);
  const companyOrigin = readMobileAccountServer().origin;
  if (!state) {
    return null;
  }

  return (
    <>
      <MobileUnauthenticatedHero
        key={serverSelectionVersion}
        styles={newChatLoginStyles}
        titleFirstAccent=""
        titleFirstRest={productIntro.marketingHeadline}
        titleSecondAccent=""
        titleSecondRest=""
        titleThirdAccent=""
        titleThirdRest=""
        subtitle={companyOrigin ? `Sign in to ${companyOrigin}.` : subscriptionCopy.remoteLoginDescription}
        requirementNote={companyOrigin ? undefined : releasePolicy.paidAccessEnabled ? subscriptionCopy.remoteLoginRequirement : 'Aglit is currently free to use, including Anywhere Access.'}
        onViewPlans={!companyOrigin && releasePolicy.purchasesEnabled ? onViewPlans : undefined}
        termsLabel={t('settings.terms')}
        privacyLabel={t('settings.privacy')}
        googleLabel={t('common.auth.signInWithGoogle')}
        emailLabel="Email"
        appleLabel={t('common.auth.signInWithApple')}
        copyrightLabel={t('webApp.footer.copyright', {
          year: new Date().getFullYear(),
        })}
        logoBadge={<NewChatLoginWordmark />}
        {...state}
      />
      <MobileAccountServerSetup onSaved={() => setServerSelectionVersion(version => version + 1)} />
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
        emailPlaceholder="name@example.com"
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
