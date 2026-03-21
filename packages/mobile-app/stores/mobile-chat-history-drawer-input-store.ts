import { create } from 'zustand';
import type { ChatHistoryDrawerInputState } from '../hooks/dialogs/useChatHistoryDrawerStore';

type MobileChatHistoryDrawerInputStoreState = {
  inputState: ChatHistoryDrawerInputState | null;
  setInputState: (value: ChatHistoryDrawerInputState) => void;
};

export const useMobileChatHistoryDrawerInputStore = create<MobileChatHistoryDrawerInputStoreState>(
  set => ({
    inputState: null,
    setInputState: value => set({ inputState: value }),
  })
);
