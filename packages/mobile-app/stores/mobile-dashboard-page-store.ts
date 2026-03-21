import { create } from 'zustand';
import type { HomePageViewState } from '../hooks/pages/useHomePageStore';

type MobileDashboardPageStoreState = {
  pageState: HomePageViewState | null;
  setPageState: (value: HomePageViewState) => void;
};

export const useMobileDashboardPageStore = create<MobileDashboardPageStoreState>(set => ({
  pageState: null,
  setPageState: value => set({ pageState: value }),
}));
