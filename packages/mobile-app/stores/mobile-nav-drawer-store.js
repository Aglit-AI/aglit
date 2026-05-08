import { create } from 'zustand';

export const useMobileNavDrawerStore = create(set => ({
  showNavDrawer: false,
  setShowNavDrawer: value =>
    set(state => ({
      showNavDrawer: typeof value === 'function' ? value(state.showNavDrawer) : value,
    })),
  openNavDrawer: () => set({ showNavDrawer: true }),
  closeNavDrawer: () => set({ showNavDrawer: false }),
}));
