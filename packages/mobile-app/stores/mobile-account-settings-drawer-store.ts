import { create } from 'zustand';
import type { AccountSettingsDrawerViewState } from '../hooks/dialogs/useAccountSettingsDrawerStore';

type MobileAccountSettingsDrawerStoreState = {
  drawerState: AccountSettingsDrawerViewState | null;
  setDrawerState: (value: AccountSettingsDrawerViewState) => void;
};

export const useMobileAccountSettingsDrawerStore = create<MobileAccountSettingsDrawerStoreState>(set => ({
  drawerState: null,
  setDrawerState: value => set({ drawerState: value }),
}));
