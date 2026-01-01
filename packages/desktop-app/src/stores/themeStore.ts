import { create } from 'zustand';

import { crossWindowSync } from './crossWindowSync';

type Theme = 'light' | 'dark';

interface ThemeState {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
}

const applyTheme = (theme: Theme) => {
  if (typeof document === 'undefined') {
    return;
  }
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
};

export const useThemeStore = create<ThemeState>()(
  crossWindowSync<ThemeState>('theme-store', {
    include: ['theme'],
  })((set, get) => ({
    theme: 'dark',
    setTheme: theme => {
      applyTheme(theme);
      set({ theme });
    },
    toggleTheme: () => {
      const nextTheme: Theme = get().theme === 'dark' ? 'light' : 'dark';
      applyTheme(nextTheme);
      set({ theme: nextTheme });
    },
  }))
);

// Apply theme on initial load
applyTheme(useThemeStore.getState().theme);

// Also apply theme when receiving sync from other windows
useThemeStore.subscribe(state => {
  applyTheme(state.theme);
});
