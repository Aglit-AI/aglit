import { create } from 'zustand';
import { crossWindowSync } from './crossWindowSync';

export type SettingsTab =
  | 'menu'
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
    defaultTab: 'menu',
    openSettings: (tab?: SettingsTab) => set({ isOpen: true, defaultTab: tab ?? 'menu' }),
    closeSettings: () => set({ isOpen: false }),
  }))
);
