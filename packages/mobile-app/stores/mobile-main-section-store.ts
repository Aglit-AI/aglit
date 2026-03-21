import { create } from 'zustand';

type MainSection = 'chat' | 'dashboard';

type MainSectionUpdater = MainSection | ((current: MainSection) => MainSection);

type MobileMainSectionStoreState = {
  selectedMainSection: MainSection;
  setSelectedMainSection: (value: MainSectionUpdater) => void;
  resetSelectedMainSection: () => void;
};

export const useMobileMainSectionStore = create<MobileMainSectionStoreState>(set => ({
  selectedMainSection: 'chat',
  setSelectedMainSection: value =>
    set(state => ({
      selectedMainSection:
        typeof value === 'function'
          ? (value as (current: MainSection) => MainSection)(state.selectedMainSection)
          : value,
    })),
  resetSelectedMainSection: () => set({ selectedMainSection: 'chat' }),
}));
