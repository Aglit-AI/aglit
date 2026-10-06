import * as Device from 'expo-device';
import { Platform } from 'react-native';
import { create } from 'zustand';

import { runAnywhereAccessSessionRepair } from '../remote-access/anywhereAccessSessionRepair';

export type DialogBindings = {
  agentsError: string | null;
  chatsError: string | null;
  requestChallenge: () => Promise<void>;
  bootstrapKeys: (reason?: string) => Promise<boolean>;
  repairSessionAuth: (reason?: string) => Promise<boolean>;
  verifyCode: () => Promise<void>;
  onClose: () => void;
  onRetry: () => void;
  onReconnect: () => void;
};

export type RemoteTwoFactorChallenge = {
  challengeId: string;
  deviceLabel: string;
  expiresAt: string;
  deviceId?: string;
  _challengeDeviceId?: string;
};

type AnywhereAccessStoreState = {
  showAnywhereAccessDialog: boolean;
  twoFactorChallenge: RemoteTwoFactorChallenge | null;
  twoFactorCode: string;
  twoFactorDeviceLabel: string;
  twoFactorError: string | null;
  isTwoFactorLoading: boolean;
  isTwoFactorVerifying: boolean;
  dialogBindings: DialogBindings;
  setShowAnywhereAccessDialog: (value: boolean) => void;
  setTwoFactorChallenge: (value: RemoteTwoFactorChallenge | null) => void;
  setTwoFactorCode: (value: string) => void;
  setTwoFactorDeviceLabel: (value: string) => void;
  setTwoFactorError: (value: string | null) => void;
  setIsTwoFactorLoading: (value: boolean) => void;
  setIsTwoFactorVerifying: (value: boolean) => void;
  setDialogBindings: (value: Partial<DialogBindings>) => void;
  resetTwoFactorForm: () => void;
};

const buildDefaultTwoFactorDeviceLabel = (): string => {
  const brand = Device.brand || '';
  const model = Device.modelName || Device.modelId || '';
  const os = Platform.OS === 'ios' ? 'iOS' : 'Android';
  const parts = [brand, model, os].filter(p => p && p.trim().length > 0);
  return parts.length > 0 ? parts.join(' ') : 'Mobile Device';
};

export const useAnywhereAccessStore = create<AnywhereAccessStoreState>(set => ({
  showAnywhereAccessDialog: false,
  twoFactorChallenge: null,
  twoFactorCode: '',
  twoFactorDeviceLabel: buildDefaultTwoFactorDeviceLabel(),
  twoFactorError: null,
  isTwoFactorLoading: false,
  isTwoFactorVerifying: false,
  dialogBindings: {
    agentsError: null,
    chatsError: null,
    requestChallenge: async () => {},
    bootstrapKeys: async () => false,
    repairSessionAuth: async () => false,
    verifyCode: async () => {},
    onClose: () => {},
    onRetry: () => {},
    onReconnect: () => {},
  },
  setShowAnywhereAccessDialog: value => set({ showAnywhereAccessDialog: value }),
  setTwoFactorChallenge: value => set({ twoFactorChallenge: value }),
  setTwoFactorCode: value => set({ twoFactorCode: value }),
  setTwoFactorDeviceLabel: value => set({ twoFactorDeviceLabel: value }),
  setTwoFactorError: value => set({ twoFactorError: value }),
  setIsTwoFactorLoading: value => set({ isTwoFactorLoading: value }),
  setIsTwoFactorVerifying: value => set({ isTwoFactorVerifying: value }),
  setDialogBindings: value =>
    set(state => {
      const nextDialogBindings = { ...state.dialogBindings, ...value };
      const hasChanges = (Object.keys(nextDialogBindings) as Array<keyof DialogBindings>).some(
        key => !Object.is(state.dialogBindings[key], nextDialogBindings[key])
      );
      return hasChanges ? { dialogBindings: nextDialogBindings } : state;
    }),
  resetTwoFactorForm: () =>
    set({
      twoFactorChallenge: null,
      twoFactorCode: '',
      twoFactorError: null,
    }),
}));

export async function bootstrapOrRepairAnywhereAccessSession(reason?: string): Promise<boolean> {
  return runAnywhereAccessSessionRepair(useAnywhereAccessStore.getState().dialogBindings, reason);
}
