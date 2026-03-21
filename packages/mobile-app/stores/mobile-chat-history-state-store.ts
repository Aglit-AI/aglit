import { create } from 'zustand';

type ChatPageUpdater = number | ((current: number) => number);

type MobileChatHistoryStateStore = {
  chatPage: number;
  setChatPage: (value: ChatPageUpdater) => void;
  resetChatPage: () => void;
};

export const useMobileChatHistoryStateStore = create<MobileChatHistoryStateStore>(set => ({
  chatPage: 0,
  setChatPage: value =>
    set(state => ({
      chatPage: typeof value === 'function' ? (value as (current: number) => number)(state.chatPage) : value,
    })),
  resetChatPage: () => set({ chatPage: 0 }),
}));
