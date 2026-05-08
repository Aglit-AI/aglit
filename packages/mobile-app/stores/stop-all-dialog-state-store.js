import { create } from 'zustand';

export const useStopAllDialogStateStore = create(set => ({
  showStopAllConfirm: false,
  isStoppingAll: false,
  confirmStopAll: async () => {},
  setShowStopAllConfirm: value => set({ showStopAllConfirm: value }),
  setIsStoppingAll: value => set({ isStoppingAll: value }),
  setConfirmStopAll: value => set({ confirmStopAll: value }),
}));
