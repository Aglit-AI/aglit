import { create } from 'zustand';

export type SettingsTab =
  | 'menu'
  | 'account'
  | 'teams'
  | 'billing'
  | 'company'
  | 'devices'
  | 'appearance'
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

// A Settings dialog belongs to the window that opened it.
export const useSettingsStore = create<SettingsState>()(set => ({
  isOpen: false,
  defaultTab: 'menu',
  defaultSection: null,
  openSettings: (tab?: SettingsTab, section?: string | null) =>
    set({
      isOpen: true,
      defaultTab: tab === 'account' && section === 'account-teams' ? 'teams' : tab ?? 'menu',
      defaultSection: tab === 'account' && section === 'account-teams' ? null : section ?? null,
    }),
  closeSettings: () => set({ isOpen: false, defaultSection: null }),
}));
