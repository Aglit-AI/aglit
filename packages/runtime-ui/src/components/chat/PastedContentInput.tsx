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
  submissionVersion?: number;
  ariaLabel?: string;
  onPasteFiles?: (files: File[]) => boolean | void;
  onDropFiles?: (files: File[]) => boolean | void;
  onInputLatencySample?: (sample: { latencyMs: number; textLength: number }) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  placeholder?: string;
  placeholderMaxLines?: number;
  singleLine?: boolean;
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
  const lastChild = container.lastChild;
  if (lastChild?.nodeType === Node.TEXT_NODE) {
    range.setStart(lastChild, lastChild.textContent?.length ?? 0);
  } else {
    range.setStart(container, container.childNodes.length);
  }
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

type TextSelectionOffsets = {
  anchorOffset: number;
  focusOffset: number;
};

const isStaleParentEchoOfActiveEdit = (
  domValue: string,
  value: string,
  lastLocalValue: string,
  lastPropValue: string
): boolean => {
  if (domValue !== lastLocalValue || value === domValue) {
    return false;
  }
  if (domValue.length > lastPropValue.length) {
    return (
      value.length >= lastPropValue.length &&
      value.length <= domValue.length &&
      domValue.startsWith(value) &&
      value.startsWith(lastPropValue)
    );
  }
  if (domValue.length < lastPropValue.length) {
    return (
      value.length <= lastPropValue.length &&
      value.length >= domValue.length &&
      lastPropValue.startsWith(value) &&
      value.startsWith(domValue)
    );
  }
  return value === lastPropValue;
};

const isSelectionInside = (container: HTMLElement, node: Node | null): boolean =>
  Boolean(node && (node === container || container.contains(node)));

const getTextOffset = (container: HTMLElement, node: Node, offset: number): number => {
  if (node === container) {
    let textOffset = 0;
    const childLimit = Math.min(offset, container.childNodes.length);
    for (let index = 0; index < childLimit; index += 1) {
      textOffset += container.childNodes[index]?.textContent?.length ?? 0;
    }
    return textOffset;
  }

  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let textOffset = 0;
  let current = walker.nextNode();
  while (current) {
    if (current === node) {
      return textOffset + offset;
    }
    textOffset += current.textContent?.length ?? 0;
    current = walker.nextNode();
  }
  return container.textContent?.length ?? 0;
};

const getActiveTextSelectionOffsets = (container: HTMLElement): TextSelectionOffsets | null => {
  if (document.activeElement !== container) {
    return null;
  }
  const selection = window.getSelection();
  if (
    !selection ||
    selection.rangeCount === 0 ||
    !isSelectionInside(container, selection.anchorNode) ||
    !isSelectionInside(container, selection.focusNode)
  ) {
    return null;
  }
  return {
    anchorOffset: getTextOffset(container, selection.anchorNode!, selection.anchorOffset),
    focusOffset: getTextOffset(container, selection.focusNode!, selection.focusOffset),
  };
};

const getTextNodePosition = (
  container: HTMLElement,
  offset: number
): { node: Node; offset: number } => {
  const clampedOffset = Math.max(0, Math.min(offset, container.textContent?.length ?? 0));
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let remaining = clampedOffset;
  let current = walker.nextNode();
  while (current) {
    const textLength = current.textContent?.length ?? 0;
    if (remaining <= textLength) {
      return { node: current, offset: remaining };
    }
    remaining -= textLength;
    current = walker.nextNode();
  }
  return { node: container, offset: container.childNodes.length };
};

const restoreTextSelectionOffsets = (
  container: HTMLElement,
  offsets: TextSelectionOffsets | null
): void => {
  if (!offsets) {
    return;
  }
  const selection = window.getSelection();
  if (!selection) {
    return;
  }
  const anchor = getTextNodePosition(container, offsets.anchorOffset);
  const focus = getTextNodePosition(container, offsets.focusOffset);
  selection.removeAllRanges();
  selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
};

function getClipboardFiles(event: ClipboardEvent<HTMLDivElement>): File[] {
  const files = Array.from(event.clipboardData.files || []);
  const itemFiles = Array.from(event.clipboardData.items || [])
    .filter(item => item.kind === 'file')
    .map(item => item.getAsFile())
    .filter((file): file is File => file instanceof File);
  const seen = new Set<string>();
  return [...files, ...itemFiles].filter(file => {
    const key = `${file.name}:${file.type}:${file.size}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export const PastedContentInput = memo(function PastedContentInput({
  value,
  onChange,
  submissionVersion = 0,
  ariaLabel,
  onPasteFiles,
  onDropFiles,
  onInputLatencySample,
  onKeyDown,
  placeholder,
  placeholderMaxLines,
  singleLine,
  className,
  style,
  disabled,
  inputRef,
}: PastedContentInputProps) {
  const internalRef = useRef<HTMLDivElement>(null);
  const containerRef = inputRef || internalRef;
  const lastValueRef = useRef(value);
  const lastPropValueRef = useRef(value);
  const lastSubmissionVersionRef = useRef(submissionVersion);
  const submissionPendingRef = useRef(false);
  const isDev = typeof process !== 'undefined' ? process.env.NODE_ENV !== 'production' : false;

  // Sync external value into the contenteditable
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    if (submissionVersion !== lastSubmissionVersionRef.current) {
      lastSubmissionVersionRef.current = submissionVersion;
      submissionPendingRef.current = true;
    }
    const domValue = container.textContent ?? '';
    if (value === lastValueRef.current && value === domValue) {
      lastPropValueRef.current = value;
      if (value === '') submissionPendingRef.current = false;
      return;
    }
    if (
      document.activeElement === container &&
      !submissionPendingRef.current &&
      isStaleParentEchoOfActiveEdit(domValue, value, lastValueRef.current, lastPropValueRef.current)
    ) {
      // React may render several intermediate state echoes while native input events continue.
      // Replacing the active DOM with one of those prefixes/suffixes truncates fast typing.
      // Track the latest acknowledged prop but preserve the newer local edit until state catches up.
      lastPropValueRef.current = value;
      return;
    }
    lastPropValueRef.current = value;
    if (value === '') submissionPendingRef.current = false;
    if (isDev) {
      console.log('[PastedContentInput] sync external value', {
        nextValueLength: value.length,
        previousValueLength: lastValueRef.current.length,
        domValueLength: domValue.length,
      });
    }
    lastValueRef.current = value;
    if (domValue !== value) {
      const selectionOffsets = getActiveTextSelectionOffsets(container);
      const shouldRestoreSelection = Boolean(selectionOffsets && domValue.length > 0);
      container.textContent = value;
      if (shouldRestoreSelection) {
        restoreTextSelectionOffsets(container, selectionOffsets);
      } else if (document.activeElement === container && value.length > 0) {
        placeCaretAtEnd(container);
      }
    }
  }, [containerRef, isDev, submissionVersion, value]);

  const emitChange = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const text = singleLine
      ? (container.textContent ?? '').replace(/[\r\n]+/g, ' ')
      : (container.textContent ?? '');
    if (singleLine && container.textContent !== text) {
      const selectionOffsets = getActiveTextSelectionOffsets(container);
      container.textContent = text;
      restoreTextSelectionOffsets(container, selectionOffsets);
    }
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
  }, [containerRef, isDev, onChange, onInputLatencySample, singleLine, value]);

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLDivElement>) => {
      const pastedFiles = getClipboardFiles(event);
      if (pastedFiles.length > 0 && onPasteFiles) {
        event.preventDefault();
        const handled = onPasteFiles(pastedFiles);
        if (handled !== false) {
          return;
        }
      }

      event.preventDefault();
      const text = singleLine
        ? sanitizeText(event.clipboardData.getData('text/plain') ?? '').replace(/\s+/g, ' ')
        : sanitizeText(event.clipboardData.getData('text/plain') ?? '');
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
    [containerRef, emitChange, onPasteFiles, singleLine]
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
      if (singleLine && event.key === 'Enter') {
        onKeyDown?.(event);
        return;
      }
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
    [emitChange, onKeyDown, singleLine]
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
            display: block;
            line-height: inherit;
            pointer-events: none;
          }
          .pasted-content-input:empty {
            display: block;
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
        aria-label={ariaLabel || "Message"}
        aria-placeholder={placeholder || undefined}
        contentEditable={!disabled}
        role="textbox"
        aria-multiline="true"
        aria-disabled={disabled || undefined}
        spellCheck
        autoCorrect="on"
        autoCapitalize="sentences"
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
          whiteSpace: singleLine ? 'nowrap' : 'pre-wrap',
          wordBreak: 'break-word',
          textOverflow: singleLine ? 'ellipsis' : undefined,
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
