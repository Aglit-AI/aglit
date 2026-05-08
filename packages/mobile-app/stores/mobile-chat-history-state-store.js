import { create } from 'zustand';

export const useMobileChatHistoryStateStore = create(set => ({
  chatPage: 0,
  drawerInputState: null,
  setChatPage: value =>
    set(state => ({
      chatPage: typeof value === 'function' ? value(state.chatPage) : value,
    })),
  setDrawerInputState: value =>
    set(state => ({
      drawerInputState: {
        ...(state.drawerInputState ?? {}),
        ...value,
      },
    })),
  resetChatPage: () => set({ chatPage: 0 }),
}));
