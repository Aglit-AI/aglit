import { create } from 'zustand';

type NavDrawerUpdater = boolean | ((current: boolean) => boolean);

type MobileNavDrawerStoreState = {
  showNavDrawer: boolean;
  setShowNavDrawer: (value: NavDrawerUpdater) => void;
  openNavDrawer: () => void;
  closeNavDrawer: () => void;
};

export const useMobileNavDrawerStore = create<MobileNavDrawerStoreState>(set => ({
  showNavDrawer: false,
  setShowNavDrawer: value =>
    set(state => ({
      showNavDrawer:
        typeof value === 'function'
          ? (value as (current: boolean) => boolean)(state.showNavDrawer)
          : value,
    })),
  openNavDrawer: () => set({ showNavDrawer: true }),
  closeNavDrawer: () => set({ showNavDrawer: false }),
}));
