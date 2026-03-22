import { create } from 'zustand';

type ConfirmStopAllHandler = () => Promise<void>;

type StopAllDialogState = {
  showStopAllConfirm: boolean;
  isStoppingAll: boolean;
  confirmStopAll: ConfirmStopAllHandler;
  setShowStopAllConfirm: (value: boolean) => void;
  setIsStoppingAll: (value: boolean) => void;
  setConfirmStopAll: (value: ConfirmStopAllHandler) => void;
};

export const useStopAllDialogStateStore = create<StopAllDialogState>(set => ({
  showStopAllConfirm: false,
  isStoppingAll: false,
  confirmStopAll: async () => {},
  setShowStopAllConfirm: value => set({ showStopAllConfirm: value }),
  setIsStoppingAll: value => set({ isStoppingAll: value }),
  setConfirmStopAll: value => set({ confirmStopAll: value }),
}));
