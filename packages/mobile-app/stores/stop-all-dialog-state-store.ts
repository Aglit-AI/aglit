import { create } from 'zustand';

type StopAllDialogState = {
  showStopAllConfirm: boolean;
  isStoppingAll: boolean;
  setShowStopAllConfirm: (value: boolean) => void;
  setIsStoppingAll: (value: boolean) => void;
};

export const useStopAllDialogStateStore = create<StopAllDialogState>(set => ({
  showStopAllConfirm: false,
  isStoppingAll: false,
  setShowStopAllConfirm: value => set({ showStopAllConfirm: value }),
  setIsStoppingAll: value => set({ isStoppingAll: value }),
}));
