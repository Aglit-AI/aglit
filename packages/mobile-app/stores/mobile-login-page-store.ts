import { create } from 'zustand';
import type { LoginPageViewState } from '../hooks/pages/useLoginPageStore';

type MobileLoginPageStoreState = {
  pageState: LoginPageViewState | null;
  setPageState: (value: LoginPageViewState) => void;
};

export const useMobileLoginPageStore = create<MobileLoginPageStoreState>(set => ({
  pageState: null,
  setPageState: value => set({ pageState: value }),
}));
