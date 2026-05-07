import { create } from 'zustand';
import { crossWindowSync } from './crossWindowSync';

export type SettingsTab =
  | 'menu'
  | 'account'
  | 'company'
  | 'anywhere-access'
  | 'preferences'
  | 'accessibility'
  | 'ai'
  | 'system'
  | 'developer';

interface SettingsState {
  isOpen: boolean;
  defaultTab: SettingsTab;
  defaultSection: string | null;
  openSettings: (tab?: SettingsTab, section?: string | null) => void;
  closeSettings: () => void;
}

export const useSettingsStore = create<SettingsState>()(
  crossWindowSync<SettingsState>('settings-store', {
    include: ['isOpen', 'defaultTab', 'defaultSection'],
    debounceMs: 50,
  })(set => ({
    isOpen: false,
    defaultTab: 'menu',
    defaultSection: null,
    openSettings: (tab?: SettingsTab, section?: string | null) =>
      set({
        isOpen: true,
        defaultTab: tab ?? 'menu',
        defaultSection: section ?? null,
      }),
    closeSettings: () => set({ isOpen: false, defaultSection: null }),
  }))
);
