import { create } from 'zustand';
import { crossWindowSync } from './crossWindowSync';

export type SettingsTab =
  | 'account'
  | 'company'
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

export const useSettingsStore = create<SettingsState>()(
  crossWindowSync<SettingsState>('settings-store', {
    include: ['isOpen', 'defaultTab'],
    debounceMs: 50,
  })(set => ({
    isOpen: false,
    defaultTab: 'account',
    openSettings: (tab?: SettingsTab) => set({ isOpen: true, defaultTab: tab ?? 'account' }),
    closeSettings: () => set({ isOpen: false }),
  }))
);
