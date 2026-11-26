import { useMemo } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { useDevicePalette } from '../styles/devicePalette';

const mono = Platform.OS === 'ios' ? 'Menlo' : 'monospace';
const createStyles = (palette: ReturnType<typeof useDevicePalette>) => StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.canvas },
  windowSurface: { backgroundColor: palette.canvas },
  flex: { flex: 1 },
  content: { padding: 20, gap: 16, width: '100%', maxWidth: 680, alignSelf: 'center' },
  header: { paddingHorizontal: 18, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: palette.border, gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wrap: { flexWrap: 'wrap' },
  spread: { justifyContent: 'space-between' },
  title: { color: palette.text, fontSize: 28, lineHeight: 34, fontWeight: '700' },
  heading: { color: palette.text, fontSize: 18, fontWeight: '600' },
  body: { color: palette.secondary, fontSize: 15, lineHeight: 22 },
  small: { color: palette.secondary, fontSize: 12, lineHeight: 18 },
  label: { color: palette.text, fontSize: 14, fontWeight: '600', marginBottom: 6 },
  input: { color: palette.text, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 8, padding: 12, fontSize: 15, minHeight: 46 },
  button: { backgroundColor: palette.action, borderRadius: 8, minHeight: 44, paddingHorizontal: 16, paddingVertical: 12, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: palette.onAction, fontSize: 14, fontWeight: '600' },
  secondary: { backgroundColor: palette.raised },
  secondaryText: { color: palette.text, fontWeight: '600' },
  disabled: { opacity: 0.45 },
  link: { paddingVertical: 8, minHeight: 38, justifyContent: 'center' },
  linkText: { color: palette.link, fontSize: 14, fontWeight: '600' },
  panel: { padding: 18, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 10, gap: 10 },
  selected: { borderColor: palette.accent, borderWidth: 2 },
  tabs: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: palette.border, backgroundColor: palette.surface },
  tab: { flex: 1, minHeight: 48, paddingVertical: 14, alignItems: 'center', borderBottomWidth: 2, borderBottomColor: 'transparent' },
  activeTab: { borderBottomColor: palette.accent },
  tabText: { color: palette.secondary, fontSize: 14, fontWeight: '600' },
  terminal: { flex: 1, backgroundColor: palette.code, padding: 12 },
  terminalText: { fontFamily: mono, color: palette.onCode, fontSize: 13, lineHeight: 20 },
  editor: { flex: 1, minHeight: 220, textAlignVertical: 'top', fontFamily: mono, fontSize: 13, lineHeight: 20, color: palette.text },
  fileRow: { minHeight: 56, borderBottomWidth: 1, borderBottomColor: palette.border, paddingVertical: 12, gap: 3 },
  error: { color: palette.danger, fontSize: 14, lineHeight: 20 },
  success: { color: palette.success, fontSize: 14, lineHeight: 20 },
  message: { borderBottomWidth: 1, borderBottomColor: palette.border, paddingVertical: 14, gap: 6 },
  composer: { padding: 12, borderTopWidth: 1, borderTopColor: palette.border, gap: 8 },
  browser: { flex: 1, backgroundColor: palette.canvas, gap: 8, paddingTop: 12 },
  hidden: { position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden', left: 0, bottom: 0 },
});

export function useComputerStyles() {
  const palette = useDevicePalette();
  return useMemo(() => createStyles(palette), [palette]);
}
