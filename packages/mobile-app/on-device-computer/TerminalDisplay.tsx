import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { Platform, ScrollView, StyleSheet, Text } from 'react-native';
import { IsolatedRenderer, type RendererHandle } from './IsolatedRenderer';
import { TERMINAL_DOCUMENT } from './generated/local-ui-documents';

export type TerminalDisplayHandle = { focus(): void };
/** xterm renders the prompt; its Android input adapter diffs IME composition. Execution stays native. */
export const TerminalDisplay = forwardRef<TerminalDisplayHandle, { text: string; onData(data: string): void }>(function TerminalDisplay({ text, onData }, ref) {
  const renderer = useRef<RendererHandle>(null), scroll = useRef<ScrollView>(null);
  const render = () => renderer.current?.send({ type: 'render', text: text.slice(-64000) });
  useEffect(() => { render(); }, [text]);
  useImperativeHandle(ref, () => ({ focus() { renderer.current?.send({ type: 'focus' }); } }), []);
  if (Platform.OS === 'web') return <ScrollView ref={scroll} style={styles.web} onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}><Text selectable style={styles.text}>{text}</Text></ScrollView>;
  return <IsolatedRenderer ref={renderer} document={TERMINAL_DOCUMENT} onReady={render} onMessage={message => {
    if (message.type === 'change' && typeof message.value === 'string' && message.value.length <= 8192) onData(message.value);
  }} />;
});
const styles = StyleSheet.create({ web: { flex: 1, backgroundColor: '#111827' }, text: { fontFamily: 'monospace', color: '#e2e8f0', fontSize: 13 } });
