import { create } from 'zustand';

import type { AnywhereAccessDialogViewState } from '../hooks/dialogs/useAnywhereAccessDialogStore';

type AnywhereAccessDialogStoreState = {
  dialogState: AnywhereAccessDialogViewState | null;
  setDialogState: (value: AnywhereAccessDialogViewState) => void;
};

export const useAnywhereAccessDialogStoreState = create<AnywhereAccessDialogStoreState>(set => ({
  dialogState: null,
  setDialogState: value => set({ dialogState: value }),
}));
