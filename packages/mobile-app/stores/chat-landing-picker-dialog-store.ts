import { create } from 'zustand';

import type { ChatLandingPickerDialogViewState } from '../hooks/dialogs/useChatLandingPickerDialogStore';

type ChatLandingPickerDialogStoreState = {
  dialogState: ChatLandingPickerDialogViewState | null;
  setDialogState: (value: ChatLandingPickerDialogViewState) => void;
};

export const useChatLandingPickerDialogStoreState = create<ChatLandingPickerDialogStoreState>(
  set => ({
    dialogState: null,
    setDialogState: value => set({ dialogState: value }),
  })
);
