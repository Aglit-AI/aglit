import { create } from 'zustand';

type AccountDrawerUpdater = boolean | ((current: boolean) => boolean);

type MobileAccountDrawerStoreState = {
  showAccountDrawer: boolean;
  setShowAccountDrawer: (value: AccountDrawerUpdater) => void;
  openAccountDrawer: () => void;
  closeAccountDrawer: () => void;
};

export const useMobileAccountDrawerStore = create<MobileAccountDrawerStoreState>(set => ({
  showAccountDrawer: false,
  setShowAccountDrawer: value =>
    set(state => ({
      showAccountDrawer:
        typeof value === 'function'
          ? (value as (current: boolean) => boolean)(state.showAccountDrawer)
          : value,
    })),
  openAccountDrawer: () => set({ showAccountDrawer: true }),
  closeAccountDrawer: () => set({ showAccountDrawer: false }),
}));
