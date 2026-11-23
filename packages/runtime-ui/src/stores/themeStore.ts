import { create } from 'zustand';
import appearancePalette from '../../../types/src/appearance-palette.json';

type Theme = 'light' | 'dark';
export type ThemePreference = Theme | 'system';

interface ThemeState {
  theme: Theme;
  preference: ThemePreference;
  setPreference: (preference: ThemePreference) => void;
}

const storageKey = 'aglit:appearance';
const systemTheme = typeof window === 'undefined' ? undefined : window.matchMedia?.('(prefers-color-scheme: dark)');

const readPreference = (): ThemePreference => {
  try {
    const value = window.localStorage.getItem(storageKey);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
};

const resolveTheme = (preference: ThemePreference): Theme =>
  preference === 'system' ? (systemTheme?.matches ? 'dark' : 'light') : preference;

const applyTheme = (theme: Theme) => {
  if (typeof document === 'undefined') {
    return;
  }
  const root = document.documentElement;
  root.style.colorScheme = theme;
  document.querySelectorAll('meta[name="theme-color"]').forEach(meta => meta.setAttribute('content', appearancePalette[theme].canvas));
  for (const [role, color] of Object.entries(appearancePalette[theme])) {
    const name = role.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
    root.style.setProperty(`--appearance-${name}`, color);
    root.style.setProperty(`--aglit-color-${name}`, color);
    const rgb = color.slice(1).match(/../g)?.map(part => parseInt(part, 16)).join(' ');
    if (rgb) root.style.setProperty(`--aglit-color-${name}-rgb`, rgb);
  }
  if (theme === 'dark') {
    root.classList.add('dark');
    root.classList.remove('light');
  } else {
    root.classList.remove('dark');
    root.classList.add('light');
  }
};

const updateAppearance = (preference: ThemePreference) => {
  const theme = resolveTheme(preference);
  applyTheme(theme);
  useThemeStore.setState({ preference, theme });
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('aglit:appearance-change', { detail: { preference, theme } }));
};

export const useThemeStore = create<ThemeState>(() => {
  const preference = readPreference();
  return {
    preference,
    theme: resolveTheme(preference),
    setPreference: (nextPreference) => {
      updateAppearance(nextPreference);
      try {
        if (nextPreference === 'system') window.localStorage.removeItem(storageKey);
        else window.localStorage.setItem(storageKey, nextPreference);
      } catch {
        return;
      }
    },
  };
});

applyTheme(useThemeStore.getState().theme);
if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('aglit:appearance-change', { detail: { preference: useThemeStore.getState().preference, theme: useThemeStore.getState().theme } }));

const onSystemThemeChange = () => {
  if (useThemeStore.getState().preference === 'system') updateAppearance('system');
};

const onStorageChange = (event: StorageEvent) => {
  if (event.key === storageKey || event.key === null) updateAppearance(readPreference());
};

if (typeof window !== 'undefined') {
  systemTheme?.addEventListener('change', onSystemThemeChange);
  window.addEventListener('storage', onStorageChange);
  if (import.meta.hot) import.meta.hot.dispose(() => {
    systemTheme?.removeEventListener('change', onSystemThemeChange);
    window.removeEventListener('storage', onStorageChange);
  });
}
