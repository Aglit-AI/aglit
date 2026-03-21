import { create } from 'zustand';

import type { ApprovalsDialogViewState } from '../hooks/dialogs/useApprovalsDialogStore';

type ApprovalsDialogStoreState = {
  dialogState: ApprovalsDialogViewState | null;
  setDialogState: (value: ApprovalsDialogViewState) => void;
};

export const useApprovalsDialogStoreState = create<ApprovalsDialogStoreState>(set => ({
  dialogState: null,
  setDialogState: value => set({ dialogState: value }),
}));
