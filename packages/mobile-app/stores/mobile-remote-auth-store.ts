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
  setRemoteAuthBootstrapReady: value => set({ remoteAuthBootstrapReady: value }),
  setHasActiveRemoteSessionContext: value => set({ hasActiveRemoteSessionContext: value }),
  setShowAnywhereAccessDialog: value => set({ showAnywhereAccessDialog: value }),
  setTwoFactorChallenge: value => set({ twoFactorChallenge: value }),
  setTwoFactorError: value => set({ twoFactorError: value }),
  setIsTwoFactorLoading: value => set({ isTwoFactorLoading: value }),
  setIsTwoFactorVerifying: value => set({ isTwoFactorVerifying: value }),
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
