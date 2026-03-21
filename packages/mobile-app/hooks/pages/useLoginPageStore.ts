import { useEffect, type ReactNode } from 'react';

import type { TypedTFunction } from '../../i18n';
import { mobileAppStyles } from '../../styles/mobileAppStyles';
import { useMobileLoginPageStore } from '../../stores/mobile-login-page-store';

type LoginPageAuthState = {
  authError: string | null;
  isSigningIn: boolean;
  isAppleAuthAvailable: boolean;
};

type LoginPageAuthActions = {
  handleSignIn: () => void;
  handleXSignIn: () => void;
  handleFacebookSignIn: () => void;
  handleAppleSignIn: () => void;
  handleTermsPress: () => void;
  handlePrivacyPress: () => void;
};

export type UseLoginPageStoreProps = {
  styles: typeof mobileAppStyles;
  t: TypedTFunction;
  auth: LoginPageAuthState;
  actions: LoginPageAuthActions;
  desktopRequirementCopy: string;
  logoBadge: ReactNode;
};

export type LoginPageViewState = {
  styles: typeof mobileAppStyles;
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
  onXSignIn: () => void;
  onFacebookSignIn: () => void;
  onAppleSignIn: () => void;
  onOpenTerms: () => void;
  onOpenPrivacy: () => void;
  termsLabel: string;
  privacyLabel: string;
  googleLabel: string;
  xLabel: string;
  facebookLabel: string;
  appleLabel: string;
  copyrightLabel: string;
  logoBadge: ReactNode;
};

export function useLoginPageStore(props: UseLoginPageStoreProps): void {
  const { styles, t, auth, actions, desktopRequirementCopy, logoBadge } = props;
  const setPageState = useMobileLoginPageStore(state => state.setPageState);

  useEffect(() => {
    const nextState: LoginPageViewState = {
      styles,
      titlePrefix: t('webApp.marketing.hero.titlePrefix'),
      computerLabel: t('mobileApp.hero.computer'),
      workForYouLabel: t('mobileApp.hero.workForYou'),
      withLucasLabel: t('mobileApp.hero.withLucas'),
      subtitle: t('mobileApp.hero.anythingAnywhereAnytime'),
      requirementNote: desktopRequirementCopy,
      authError: auth.authError,
      isSigningIn: auth.isSigningIn,
      isAppleAuthAvailable: auth.isAppleAuthAvailable,
      onSignIn: actions.handleSignIn,
      onXSignIn: actions.handleXSignIn,
      onFacebookSignIn: actions.handleFacebookSignIn,
      onAppleSignIn: actions.handleAppleSignIn,
      onOpenTerms: actions.handleTermsPress,
      onOpenPrivacy: actions.handlePrivacyPress,
      termsLabel: t('settings.terms'),
      privacyLabel: t('settings.privacy'),
      googleLabel: t('common.auth.signInWithGoogle'),
      xLabel: 'Continue with X',
      facebookLabel: 'Continue with Facebook',
      appleLabel: t('common.auth.signInWithApple'),
      copyrightLabel: t('webApp.footer.copyright', {
        year: new Date().getFullYear(),
      }),
      logoBadge,
    };
    setPageState(nextState);
  }, [actions, auth, desktopRequirementCopy, logoBadge, setPageState, styles, t]);
}
