import { create } from 'zustand';

export type LoginPageViewState = {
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
};

type MobileLoginPageStoreState = {
  pageState: LoginPageViewState | null;
  setPageState: (value: LoginPageViewState) => void;
};

export const useMobileLoginPageStore = create<MobileLoginPageStoreState>(set => ({
  pageState: null,
  setPageState: value => set({ pageState: value }),
}));
