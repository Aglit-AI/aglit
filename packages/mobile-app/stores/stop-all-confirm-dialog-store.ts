import { create } from 'zustand';

import type { StopAllConfirmDialogViewState } from '../hooks/dialogs/useStopAllConfirmDialogStore';

type StopAllConfirmDialogStoreState = {
  dialogState: StopAllConfirmDialogViewState | null;
  setDialogState: (value: StopAllConfirmDialogViewState) => void;
};

export const useStopAllConfirmDialogStoreState = create<StopAllConfirmDialogStoreState>(set => ({
  dialogState: null,
  setDialogState: value => set({ dialogState: value }),
}));
