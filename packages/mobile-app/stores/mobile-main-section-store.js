import { create } from 'zustand';

export const useMobileMainSectionStore = create(set => ({
  selectedMainSection: 'chat',
  setSelectedMainSection: value =>
    set(state => ({
      selectedMainSection: typeof value === 'function' ? value(state.selectedMainSection) : value,
    })),
  resetSelectedMainSection: () => set({ selectedMainSection: 'chat' }),
}));
