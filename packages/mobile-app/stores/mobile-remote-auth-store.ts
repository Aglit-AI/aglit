import { create } from 'zustand';

type MobileRemoteAuthTwoFactorChallenge = {
  challengeId: string;
  deviceLabel: string;
  expiresAt: string;
  deviceId?: string;
  _challengeDeviceId?: string;
} | null;

type MobileRemoteAuthStoreState = {
  remoteAuthBootstrapReady: boolean;
  hasActiveRemoteSessionContext: boolean;
  showAnywhereAccessDialog: boolean;
  twoFactorChallenge: MobileRemoteAuthTwoFactorChallenge;
  twoFactorError: string | null;
  isTwoFactorLoading: boolean;
  isTwoFactorVerifying: boolean;
  setRemoteAuthBootstrapReady: (value: boolean) => void;
  setHasActiveRemoteSessionContext: (value: boolean) => void;
  setShowAnywhereAccessDialog: (value: boolean) => void;
  setTwoFactorChallenge: (value: MobileRemoteAuthTwoFactorChallenge) => void;
  setTwoFactorError: (value: string | null) => void;
  setIsTwoFactorLoading: (value: boolean) => void;
  setIsTwoFactorVerifying: (value: boolean) => void;
  reset: () => void;
};

export const useMobileRemoteAuthStore = create<MobileRemoteAuthStoreState>(set => ({
  remoteAuthBootstrapReady: false,
  hasActiveRemoteSessionContext: false,
  showAnywhereAccessDialog: false,
  twoFactorChallenge: null,
  twoFactorError: null,
  isTwoFactorLoading: false,
  isTwoFactorVerifying: false,
  setRemoteAuthBootstrapReady: value =>
    set(state =>
      state.remoteAuthBootstrapReady === value ? state : { remoteAuthBootstrapReady: value }
    ),
  setHasActiveRemoteSessionContext: value =>
    set(state =>
      state.hasActiveRemoteSessionContext === value
        ? state
        : { hasActiveRemoteSessionContext: value }
    ),
  setShowAnywhereAccessDialog: value =>
    set(state =>
      state.showAnywhereAccessDialog === value ? state : { showAnywhereAccessDialog: value }
    ),
  setTwoFactorChallenge: value =>
    set(state => (state.twoFactorChallenge === value ? state : { twoFactorChallenge: value })),
  setTwoFactorError: value =>
    set(state => (state.twoFactorError === value ? state : { twoFactorError: value })),
  setIsTwoFactorLoading: value =>
    set(state => (state.isTwoFactorLoading === value ? state : { isTwoFactorLoading: value })),
  setIsTwoFactorVerifying: value =>
    set(state => (state.isTwoFactorVerifying === value ? state : { isTwoFactorVerifying: value })),
  reset: () =>
    set({
      remoteAuthBootstrapReady: false,
      hasActiveRemoteSessionContext: false,
      showAnywhereAccessDialog: false,
      twoFactorChallenge: null,
      twoFactorError: null,
      isTwoFactorLoading: false,
      isTwoFactorVerifying: false,
    }),
}));
