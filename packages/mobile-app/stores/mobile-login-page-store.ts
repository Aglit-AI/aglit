import { create } from 'zustand';
import { areShallowEqual } from './page-state-store-utils';

export type LoginPageViewState = {
  requirementNote?: string;
  authError: string | null;
  isSigningIn: boolean;
  isAppleAuthAvailable: boolean;
  onSignIn: () => void;
  isEmailLoginVisible: boolean;
  isEmailCodeSent: boolean;
  emailDebugCodeHint?: string | null;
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
};

type MobileLoginPageStoreState = {
  pageState: LoginPageViewState | null;
  setPageState: (value: LoginPageViewState) => void;
};

export const useMobileLoginPageStore = create<MobileLoginPageStoreState>(set => ({
  pageState: null,
  setPageState: value =>
    set(state =>
      areShallowEqual(
        state.pageState as Record<string, unknown> | null,
        value as Record<string, unknown>
      )
        ? state
        : { pageState: value }
    ),
}));
