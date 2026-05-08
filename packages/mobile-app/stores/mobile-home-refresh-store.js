import { create } from 'zustand';

export const useMobileHomeRefreshStore = create((set, get) => ({
  refreshing: false,
  refreshHandler: null,
  setRefreshing: refreshing => set({ refreshing }),
  setRefreshHandler: handler => set({ refreshHandler: handler }),
  runRefresh: async () => {
    const handler = get().refreshHandler;
    if (!handler) {
      return;
    }
    await handler();
  },
  clearRefreshState: () => set({ refreshing: false }),
}));
