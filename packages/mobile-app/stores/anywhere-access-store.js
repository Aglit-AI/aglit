import { Platform } from 'react-native';

import * as Device from 'expo-device';
import { create } from 'zustand';

const buildDefaultTwoFactorDeviceLabel = () => {
  const brand = Device.brand || '';
  const model = Device.modelName || Device.modelId || '';
  const os = Platform.OS === 'ios' ? 'iOS' : 'Android';
  const parts = [brand, model, os].filter(p => p && p.trim().length > 0);
  return parts.length > 0 ? parts.join(' ') : 'Mobile Device';
};
export const useAnywhereAccessStore = create(set => ({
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
    set(state => ({ dialogBindings: { ...state.dialogBindings, ...value } })),
  resetTwoFactorForm: () =>
    set({
      twoFactorChallenge: null,
      twoFactorCode: '',
      twoFactorError: null,
    }),
}));
