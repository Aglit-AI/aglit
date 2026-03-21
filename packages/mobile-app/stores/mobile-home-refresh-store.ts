import { create } from 'zustand';

type RefreshHandler = () => Promise<void>;

type MobileHomeRefreshStoreState = {
  refreshing: boolean;
  refreshHandler: RefreshHandler | null;
  setRefreshing: (refreshing: boolean) => void;
  setRefreshHandler: (handler: RefreshHandler | null) => void;
  runRefresh: () => Promise<void>;
  clearRefreshState: () => void;
};

export const useMobileHomeRefreshStore = create<MobileHomeRefreshStoreState>((set, get) => ({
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
