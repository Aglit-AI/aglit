import { create } from 'zustand';

export type SettingsTab =
  | 'account'
  | 'preferences'
  | 'accessibility'
  | 'ai'
  | 'system'
  | 'developer';

interface SettingsState {
  isOpen: boolean;
  defaultTab: SettingsTab;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
}

export const useSettingsStore = create<SettingsState>(set => ({
  isOpen: false,
  defaultTab: 'account',
  openSettings: (tab?: SettingsTab) => set({ isOpen: true, defaultTab: tab ?? 'account' }),
  closeSettings: () => set({ isOpen: false }),
}));
