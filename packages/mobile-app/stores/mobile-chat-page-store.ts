import { create } from 'zustand';
import type { NewChatPageViewState } from '../hooks/pages/useNewChatPageStore';

type MobileChatPageStoreState = {
  pageState: NewChatPageViewState | null;
  setPageState: (value: NewChatPageViewState) => void;
};

export const useMobileChatPageStore = create<MobileChatPageStoreState>(set => ({
  pageState: null,
  setPageState: value => set({ pageState: value }),
}));
