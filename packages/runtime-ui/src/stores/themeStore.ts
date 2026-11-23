import { create } from 'zustand';

type Theme = 'light' | 'dark';

interface ThemeState {
  theme: Theme;
}

const applyTheme = (theme: Theme) => {
  if (typeof document === 'undefined') {
    return;
  }
  const root = document.documentElement;
  root.style.colorScheme = theme;
  if (theme === 'dark') {
    root.classList.add('dark');
    root.classList.remove('light');
  } else {
    root.classList.remove('dark');
    root.classList.add('light');
  }
};

const preference = typeof window === 'undefined' ? undefined : window.matchMedia?.('(prefers-color-scheme: dark)');
export const useThemeStore = create<ThemeState>(() => ({ theme: preference?.matches ? 'dark' : 'light' }));

// Apply theme on initial load
applyTheme(useThemeStore.getState().theme);

const onPreferenceChange = (event: MediaQueryListEvent) => {
  const theme = event.matches ? 'dark' : 'light';
  applyTheme(theme);
  useThemeStore.setState({ theme });
};
preference?.addEventListener('change', onPreferenceChange);
if (import.meta.hot) import.meta.hot.dispose(() => preference?.removeEventListener('change', onPreferenceChange));
