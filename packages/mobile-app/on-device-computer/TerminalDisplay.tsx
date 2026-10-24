import { useEffect, useRef } from 'react';
import { Platform, ScrollView, StyleSheet, Text } from 'react-native';
import { IsolatedRenderer, type RendererHandle } from './IsolatedRenderer';
import { TERMINAL_DOCUMENT } from './generated/local-ui-documents';

/** xterm.js renders output only. Commands still execute through the native bounded terminal API. */
export function TerminalDisplay({ text }: { text: string }) {
  const renderer = useRef<RendererHandle>(null), scroll = useRef<ScrollView>(null);
  const render = () => renderer.current?.send({ type: 'render', text: text.slice(-64000) });
  useEffect(() => { render(); }, [text]);
  if (Platform.OS === 'web') return <ScrollView ref={scroll} style={styles.web} onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}><Text selectable style={styles.text}>{text}</Text></ScrollView>;
  return <IsolatedRenderer ref={renderer} document={TERMINAL_DOCUMENT} onReady={render} onMessage={() => {}} />;
}
const styles = StyleSheet.create({ web: { flex: 1, backgroundColor: '#111827' }, text: { fontFamily: 'monospace', color: '#e2e8f0', fontSize: 13 } });
