import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { Platform, StyleSheet, TextInput, View } from 'react-native';
import { IsolatedRenderer, type RendererHandle } from './IsolatedRenderer';
import { EDITOR_DOCUMENT } from './generated/local-ui-documents';
import { useDesktopInputRegistration } from './DesktopInputSurface';

export type CodeEditorHandle = { readValue(): Promise<string> };
type Props = { value: string; filename: string; readOnly?: boolean; active?: boolean; onChangeText(value: string): void };

/** CodeMirror edits text only; Save remains an explicit canonical native file write. */
export const CodeEditor = forwardRef<CodeEditorHandle, Props>(function CodeEditor({ value, filename, readOnly = false, active = true, onChangeText }, forwardedRef) {
  const renderer = useRef<RendererHandle>(null), sequence = useRef(0);
  const bounds = useRef<View>(null);
  const registration = useDesktopInputRegistration({ ref: bounds, visible: active && Platform.OS !== 'web', enabled: !readOnly,
    onFocus: () => { renderer.current?.send({ type: 'focus' }); },
    onInput(input, signal) {
      if (signal?.aborted) return;
      const send = (message: Record<string, unknown>) => {
        if (!renderer.current?.send(message)) throw new Error('Wait for the editor to finish loading');
      };
      if (input.type === 'type') {
        if (input.sensitive) throw new Error('Enter sensitive text on the phone');
        send({ type: 'insert', text: input.text });
      } else if (input.keyEvent !== 'up') {
        const key = input.key.toLowerCase();
        const selectAll = key === 'a' && (input.modifiers?.command || input.modifiers?.control);
        if (input.modifiers?.option || (!selectAll && (input.modifiers?.command || input.modifiers?.control))) return;
        if (selectAll || ['backspace', 'delete', 'arrowleft', 'arrowright', 'arrowup', 'arrowdown', 'enter', 'return', 'tab'].includes(key)) {
          send({ type: 'key', key: selectAll ? 'selectall' : key });
        }
      }
    },
  });
  const pending = useRef(new Map<string, { resolve(value: string): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>());
  const unavailable = () => {
    for (const request of pending.current.values()) { clearTimeout(request.timer); request.reject(new Error('Editor is unavailable')); }
    pending.current.clear();
  };
  useEffect(() => unavailable, []);
  useImperativeHandle(forwardedRef, () => ({
    async readValue() {
      if (Platform.OS === 'web') return value;
      return new Promise<string>((resolve, reject) => {
        const id = `read-${++sequence.current}`;
        const timer = setTimeout(() => { pending.current.delete(id); reject(new Error('Editor did not respond')); }, 3000);
        pending.current.set(id, { resolve, reject, timer });
        if (!renderer.current?.send({ type: 'read', id })) { clearTimeout(timer); pending.current.delete(id); reject(new Error('Wait for the editor to finish loading')); }
      });
    },
  }), [value]);
  const render = () => renderer.current?.send({ type: 'render', value, filename, readOnly });
  useEffect(() => { render(); }, [value, filename, readOnly]);
  if (Platform.OS === 'web') return <TextInput accessibilityLabel="File contents" style={styles.fallback} multiline value={value} onChangeText={onChangeText} autoCapitalize="none" autoCorrect={false} maxLength={262144} editable={!readOnly} />;
  return <View ref={bounds} collapsable={false} style={styles.host} onTouchStart={registration.onFocus}><IsolatedRenderer ref={renderer} document={EDITOR_DOCUMENT} onReady={render} onUnavailable={unavailable} onMessage={message => {
    if (typeof message.value !== 'string' || message.value.length > 262144) return;
    if (message.type === 'change' && !readOnly) onChangeText(message.value);
    if (message.type === 'value' && typeof message.id === 'string') {
      const request = pending.current.get(message.id);
      if (request) { clearTimeout(request.timer); pending.current.delete(message.id); request.resolve(message.value); }
    }
  }} /></View>;
});
const styles = StyleSheet.create({ host: { flex: 1, minHeight: 120 }, fallback: { flex: 1, minHeight: 120, fontFamily: 'monospace', padding: 12, textAlignVertical: 'top' } });
