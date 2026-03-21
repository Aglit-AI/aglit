import { create } from 'zustand';
import type { InfoWebDialogViewState } from '../hooks/dialogs/useInfoWebDialogStore';

type MobileInfoWebDialogStoreState = {
  dialogState: InfoWebDialogViewState | null;
  setDialogState: (value: InfoWebDialogViewState) => void;
};

export const useMobileInfoWebDialogStore = create<MobileInfoWebDialogStoreState>(set => ({
  dialogState: null,
  setDialogState: value => set({ dialogState: value }),
}));
