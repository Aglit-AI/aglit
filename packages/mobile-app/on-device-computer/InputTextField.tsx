import { useRef, useState } from 'react';
import { TextInput, type TextInputProps } from 'react-native';
import { useDesktopInputRegistration } from './DesktopInputSurface';

/** Only this owned field receives streamed text; no global keyboard injection. */
export function InputTextField({ value = '', onChangeText, onSubmit, inputVisible = true, ...props }: Omit<TextInputProps, 'value' | 'onChangeText'> & {
  value: string;
  onChangeText(value: string): void;
  onSubmit?(): void;
  inputVisible?: boolean;
}) {
  const field = useRef<TextInput>(null);
  const current = useRef(value);
  current.current = value;
  const range = useRef({ start: value.length, end: value.length });
  const [selection, setSelection] = useState(range.current);
  const select = (start: number, end = start) => {
    range.current = { start, end }; setSelection(range.current);
  };
  const change = (next: string, cursor: number) => {
    current.current = next; select(cursor); onChangeText(next);
  };
  const registration = useDesktopInputRegistration({ ref: field, visible: inputVisible, enabled: props.editable !== false,
    onFocus: () => {
      field.current?.focus();
      if (props.selectTextOnFocus) select(0, current.current.length);
    },
    onInput(input, signal) {
      if (signal?.aborted) return;
      const text = current.current, limit = props.maxLength ?? 8192;
      const start = Math.min(range.current.start, text.length), end = Math.min(range.current.end, text.length);
      if (input.type === 'type') {
        if (input.sensitive) throw new Error('Enter sensitive text on the phone');
        const inserted = input.text.slice(0, Math.max(0, limit - text.length + end - start));
        change(text.slice(0, start) + inserted + text.slice(end), start + inserted.length);
        return;
      }
      if (input.keyEvent === 'up') return;
      const key = input.key.toLowerCase();
      if ((input.modifiers?.command || input.modifiers?.control) && key === 'a') { select(0, text.length); return; }
      if (input.modifiers?.command || input.modifiers?.control || input.modifiers?.option) return;
      if (key === 'enter' || key === 'return') onSubmit?.();
      else if (key === 'backspace') {
        const from = start === end ? Math.max(0, start - (/[\uDC00-\uDFFF]/.test(text[start - 1] ?? '') && start > 1 ? 2 : 1)) : start;
        change(text.slice(0, from) + text.slice(end), from);
      } else if (key === 'delete') {
        const to = start === end ? Math.min(text.length, end + (/[\uD800-\uDBFF]/.test(text[end] ?? '') ? 2 : 1)) : end;
        change(text.slice(0, start) + text.slice(to), start);
      } else if (key === 'arrowleft') select(Math.max(0, start === end ? start - 1 : start));
      else if (key === 'arrowright') select(Math.min(text.length, start === end ? end + 1 : end));
      else if (key === 'home') select(0);
      else if (key === 'end') select(text.length);
    },
  });
  return <TextInput {...props} ref={field} value={value} selection={selection}
    onChangeText={next => { current.current = next; onChangeText(next); }}
    onSelectionChange={event => { range.current = event.nativeEvent.selection; setSelection(range.current); props.onSelectionChange?.(event); }}
    onFocus={event => { registration.onFocus(); props.onFocus?.(event); }}
    onBlur={event => { registration.onBlur(); props.onBlur?.(event); }}
    onSubmitEditing={event => { onSubmit?.(); props.onSubmitEditing?.(event); }} />;
}
