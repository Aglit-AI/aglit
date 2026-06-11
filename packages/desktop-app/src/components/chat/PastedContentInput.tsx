import {
  type CSSProperties,
  type ClipboardEvent,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useRef,
} from 'react';

import { dataTransferHasFiles, getFilesFromFileList } from './shared/chatInputAttachmentUtils';

const PASTE_TAG_START = '<x_aglit_ai_pasted>';
const PASTE_TAG_END = '</x_aglit_ai_pasted>';

/** Detect if user is on a touch-primary device (mobile/tablet) */
const isTouchDevice = (): boolean => {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(pointer: coarse)').matches;
};

interface PastedContentInputProps {
  value: string;
  onChange: (value: string) => void;
  onPasteFiles?: (files: File[]) => boolean | void;
  onDropFiles?: (files: File[]) => boolean | void;
  onInputLatencySample?: (sample: { latencyMs: number; textLength: number }) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  placeholder?: string;
  placeholderMaxLines?: number;
  className?: string;
  style?: CSSProperties;
  disabled?: boolean;
  inputRef?: RefObject<HTMLDivElement | null>;
}

/** Normalize pasted input back into plain text */
const sanitizeText = (text: string): string => text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

/** Strip special tags elsewhere in the app */
function stripPastedTags(text: string): string {
  return text
    .replace(new RegExp(PASTE_TAG_START, 'g'), '')
    .replace(new RegExp(PASTE_TAG_END, 'g'), '');
}

/** Ensure the caret lands at the end when we need to force focus */
function placeCaretAtEnd(container: HTMLElement): void {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  const length = container.textContent?.length ?? 0;
  range.setStart(container, 0);
  range.setEnd(container, length);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

function getClipboardImageFiles(event: ClipboardEvent<HTMLDivElement>): File[] {
  const files = Array.from(event.clipboardData.files || []).filter(file =>
    file.type.toLowerCase().startsWith('image/')
  );
  if (files.length > 0) {
    return files;
  }

  return Array.from(event.clipboardData.items || [])
    .filter(item => item.kind === 'file' && item.type.toLowerCase().startsWith('image/'))
    .map(item => item.getAsFile())
    .filter((file): file is File => file instanceof File);
}

export const PastedContentInput = memo(function PastedContentInput({
  value,
  onChange,
  onPasteFiles,
  onDropFiles,
  onInputLatencySample,
  onKeyDown,
  placeholder,
  placeholderMaxLines,
  className,
  style,
  disabled,
  inputRef,
}: PastedContentInputProps) {
  const internalRef = useRef<HTMLDivElement>(null);
  const containerRef = inputRef || internalRef;
  const lastValueRef = useRef(value);
  const isDev = typeof process !== 'undefined' ? process.env.NODE_ENV !== 'production' : false;

  // Sync external value into the contenteditable
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const domValue = container.textContent ?? '';
    if (value === lastValueRef.current && value === domValue) return;
    if (isDev) {
      console.log('[PastedContentInput] sync external value', {
        nextValueLength: value.length,
        previousValueLength: lastValueRef.current.length,
        domValueLength: domValue.length,
      });
    }
    lastValueRef.current = value;
    if (domValue !== value) {
      container.textContent = value;
    }
  }, [containerRef, isDev, value]);

  const emitChange = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const text = container.textContent ?? '';
    if (text === lastValueRef.current && text === value) {
      return;
    }
    const startedAt =
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : null;
    if (isDev) {
      console.log('[PastedContentInput] emitChange', {
        nextTextLength: text.length,
        previousValueLength: lastValueRef.current.length,
        propValueLength: value.length,
        textPreview: text.slice(0, 120),
      });
    }
    lastValueRef.current = text;
    onChange(text);
    if (startedAt != null && typeof requestAnimationFrame === 'function' && onInputLatencySample) {
      requestAnimationFrame(() => {
        const latencyMs = performance.now() - startedAt;
        onInputLatencySample({ latencyMs, textLength: text.length });
      });
    }
  }, [containerRef, isDev, onChange, onInputLatencySample, value]);

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLDivElement>) => {
      const imageFiles = getClipboardImageFiles(event);
      if (imageFiles.length > 0 && onPasteFiles) {
        event.preventDefault();
        const handled = onPasteFiles(imageFiles);
        if (handled !== false) {
          return;
        }
      }

      event.preventDefault();
      const text = sanitizeText(event.clipboardData.getData('text/plain') ?? '');
      const container = containerRef.current;
      if (!container) return;
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0);
        range.deleteContents();
        range.insertNode(document.createTextNode(text));
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
      } else {
        container.appendChild(document.createTextNode(text));
      }
      emitChange();
    },
    [containerRef, emitChange, onPasteFiles]
  );

  const handleDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!onDropFiles || !dataTransferHasFiles(event.dataTransfer)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'copy';
    },
    [onDropFiles]
  );

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!onDropFiles || !dataTransferHasFiles(event.dataTransfer)) {
        return;
      }
      const files = getFilesFromFileList(event.dataTransfer.files);
      if (files.length === 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const handled = onDropFiles(files);
      if (handled === false) {
        return;
      }
      event.currentTarget.focus();
    },
    [onDropFiles]
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      // On mobile (touch devices), Enter inserts a newline instead of sending
      // On desktop, Shift+Enter inserts a newline
      const shouldInsertNewline = event.key === 'Enter' && (event.shiftKey || isTouchDevice());
      if (shouldInsertNewline) {
        event.preventDefault();
        const selection = window.getSelection();
        // Prefer native line break insertion when supported
        const inserted = document.queryCommandSupported('insertLineBreak')
          ? document.execCommand('insertLineBreak')
          : false;

        if (!inserted && selection && selection.rangeCount > 0) {
          const range = selection.getRangeAt(0);
          range.deleteContents();
          const newline = document.createTextNode('\n');
          range.insertNode(newline);
          range.setStartAfter(newline);
          range.setEndAfter(newline);
          selection.removeAllRanges();
          selection.addRange(range);
        } else if (!selection || selection.rangeCount === 0) {
          const container = containerRef.current;
          if (container) {
            container.appendChild(document.createTextNode('\n'));
            placeCaretAtEnd(container);
          }
        }
        emitChange();
        return;
      }
      // On desktop, Enter without Shift sends the message
      if (event.key === 'Enter' && !event.shiftKey && !isTouchDevice()) {
        onKeyDown?.(event);
        return;
      }
      onKeyDown?.(event);
    },
    [emitChange, onKeyDown]
  );

  const handleClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (event.currentTarget === containerRef.current) {
        // Ensure the editable gains focus and caret, even when clicking padding
        event.currentTarget.focus();
        if (event.currentTarget.textContent === '') {
          placeCaretAtEnd(event.currentTarget);
        }
      }
    },
    [containerRef]
  );

  const handleBlur = useCallback(
    (_event: FocusEvent<HTMLDivElement>) => {
      emitChange();
    },
    [emitChange]
  );

  const handleKeyUp = useCallback(
    (_event: KeyboardEvent<HTMLDivElement>) => {
      emitChange();
    },
    [emitChange]
  );

  return (
    <>
      <style>
        {`
          .pasted-content-input:empty::before {
            content: attr(data-placeholder);
            color: rgba(82, 82, 91, 0.68);
            pointer-events: none;
          }
          .pasted-content-input:focus {
            outline: none;
          }
          .pasted-content-input--clamped:empty::before {
            display: -webkit-box;
            -webkit-line-clamp: var(--pasted-placeholder-lines, 2);
            -webkit-box-orient: vertical;
            overflow: hidden;
            text-overflow: ellipsis;
          }
        `}
      </style>
      <div
        ref={containerRef}
        contentEditable={!disabled}
        onInput={emitChange}
        onPaste={handlePaste}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onClick={handleClick}
        onBlur={handleBlur}
        data-placeholder={placeholder}
        className={`pasted-content-input ${placeholderMaxLines && placeholderMaxLines > 1 ? 'pasted-content-input--clamped ' : ''}${className || ''}`}
        style={{
          ...(placeholderMaxLines && placeholderMaxLines > 1
            ? ({
                ['--pasted-placeholder-lines' as string]: String(placeholderMaxLines),
              } as CSSProperties)
            : {}),
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          overflowY: 'auto',
          cursor: 'text',
          ...style,
        }}
        tabIndex={0}
        suppressContentEditableWarning
      />
    </>
  );
});

export { stripPastedTags, PASTE_TAG_START, PASTE_TAG_END };
