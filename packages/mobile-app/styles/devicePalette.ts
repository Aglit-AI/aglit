import { useColorScheme } from 'react-native';

const light = {
  dark: false, canvas: '#f3f4f7', surface: '#ffffff', text: '#171717',
  secondary: '#475569', border: '#cbd5e1', link: '#0369a1', action: '#171717', onAction: '#ffffff',
};
const dark = {
  dark: true, canvas: '#101827', surface: '#172131', text: '#f1f5f9',
  secondary: '#b4c0d2', border: '#64748b', link: '#7dd3fc', action: '#e2e8f0', onAction: '#101827',
};

export function useDevicePalette() {
  return useColorScheme() === 'dark' ? dark : light;
}
