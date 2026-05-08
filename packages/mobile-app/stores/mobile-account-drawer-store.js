import { create } from 'zustand';

export const useMobileAccountDrawerStore = create(set => ({
  showAccountDrawer: false,
  setShowAccountDrawer: value =>
    set(state => ({
      showAccountDrawer: typeof value === 'function' ? value(state.showAccountDrawer) : value,
    })),
  openAccountDrawer: () => set({ showAccountDrawer: true }),
  closeAccountDrawer: () => set({ showAccountDrawer: false }),
}));
