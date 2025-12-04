import {
  type KeyboardEvent,
  type ClipboardEvent,
  type MouseEvent,
  type RefObject,
  useRef,
  useEffect,
  useCallback,
  memo,
} from 'react';

const PASTE_TAG_START = '<x_aglit_ai_pasted>';
const PASTE_TAG_END = '</x_aglit_ai_pasted>';
const PILL_CLASS = 'pasted-pill';

interface PastedContentInputProps {
  value: string;
  onChange: (value: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  inputRef?: RefObject<HTMLDivElement | null>;
}

/**
 * Parses text containing <x_aglit_ai_pasted> tags and returns segments
 */
function parseContentWithPills(text: string): Array<{ type: 'text' | 'pill'; content: string }> {
  const segments: Array<{ type: 'text' | 'pill'; content: string }> = [];
  let remaining = text;

  while (remaining.length > 0) {
    const startIdx = remaining.indexOf(PASTE_TAG_START);

    if (startIdx === -1) {
      // No more pills, rest is plain text
      if (remaining.length > 0) {
        segments.push({ type: 'text', content: remaining });
      }
      break;
    }

    // Add text before the pill
    if (startIdx > 0) {
      segments.push({ type: 'text', content: remaining.slice(0, startIdx) });
    }

    // Find the end tag
    const contentStart = startIdx + PASTE_TAG_START.length;
    const endIdx = remaining.indexOf(PASTE_TAG_END, contentStart);

    if (endIdx === -1) {
      // No closing tag, treat rest as text
      segments.push({ type: 'text', content: remaining.slice(startIdx) });
      break;
    }

    // Extract pill content
    const pillContent = remaining.slice(contentStart, endIdx);
    segments.push({ type: 'pill', content: pillContent });

    // Continue with remaining text
    remaining = remaining.slice(endIdx + PASTE_TAG_END.length);
  }

  return segments;
}

/**
 * Converts parsed segments to HTML for contenteditable
 */
function segmentsToHtml(segments: Array<{ type: 'text' | 'pill'; content: string }>): string {
  return segments
    .map(segment => {
      if (segment.type === 'pill') {
        // Render as a pill span with special styling, "pasted:" prefix, and X button
        const escapedContent = escapeHtml(segment.content);
        return `<span class="${PILL_CLASS}" contenteditable="false" data-pill="true"><span class="pasted-pill-label">pasted:</span><span class="pasted-pill-content">${escapedContent}</span><button type="button" class="pasted-pill-remove" data-pill-remove="true" aria-label="Remove">×</button></span>`;
      }
      return escapeHtml(segment.content);
    })
    .join('');
}

/**
 * Extracts plain text with tags from the contenteditable HTML
 */
function htmlToTaggedText(container: HTMLElement): string {
  let result = '';

  const processNode = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      result += node.textContent || '';
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as HTMLElement;

      if (element.dataset.pill === 'true') {
        // This is a pill - extract content from .pasted-pill-content span, ignoring the X button
        const contentSpan = element.querySelector('.pasted-pill-content');
        const pillText = contentSpan ? contentSpan.textContent : element.textContent;
        result += PASTE_TAG_START + (pillText || '') + PASTE_TAG_END;
      } else if (element.tagName === 'BR') {
        result += '\n';
      } else if (element.dataset.pillRemove !== 'true') {
        // Process children, but skip remove buttons
        element.childNodes.forEach(processNode);
      }
    }
  };

  container.childNodes.forEach(processNode);
  return result;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
    .replace(/\n/g, '<br>');
}

/**
 * Gets the current cursor position in the contenteditable
 */
function getCursorInfo(container: HTMLElement): {
  atPillBoundary: boolean;
  pillElement: HTMLElement | null;
  position: 'before' | 'after' | null;
} {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return { atPillBoundary: false, pillElement: null, position: null };
  }

  const range = selection.getRangeAt(0);
  if (!range.collapsed) {
    return { atPillBoundary: false, pillElement: null, position: null };
  }

  const { startContainer, startOffset } = range;

  // Check if we're right after a pill
  if (startContainer.nodeType === Node.TEXT_NODE && startOffset === 0) {
    const prevSibling = startContainer.previousSibling;
    if (prevSibling && (prevSibling as HTMLElement).dataset?.pill === 'true') {
      return {
        atPillBoundary: true,
        pillElement: prevSibling as HTMLElement,
        position: 'after',
      };
    }
  }

  // Check if cursor is in container and right after a pill element
  if (startContainer === container) {
    const childBefore = container.childNodes[startOffset - 1];
    if (childBefore && (childBefore as HTMLElement).dataset?.pill === 'true') {
      return {
        atPillBoundary: true,
        pillElement: childBefore as HTMLElement,
        position: 'after',
      };
    }
  }

  return { atPillBoundary: false, pillElement: null, position: null };
}

export const PastedContentInput = memo(function PastedContentInput({
  value,
  onChange,
  onKeyDown,
  placeholder,
  className,
  disabled,
  inputRef,
}: PastedContentInputProps) {
  const internalRef = useRef<HTMLDivElement>(null);
  const containerRef = inputRef || internalRef;
  const isUpdatingRef = useRef(false);
  const lastValueRef = useRef(value);

  // Sync value to contenteditable HTML
  useEffect(() => {
    const container = containerRef.current;
    if (!container || isUpdatingRef.current) return;

    // Only update if value actually changed externally
    if (value === lastValueRef.current) return;
    lastValueRef.current = value;

    const segments = parseContentWithPills(value);
    const html = segmentsToHtml(segments);

    // Preserve cursor position if possible
    const selection = window.getSelection();
    const hadFocus = document.activeElement === container;

    container.innerHTML = html || '';

    // Restore focus and move cursor to end
    if (hadFocus && selection) {
      const range = document.createRange();
      range.selectNodeContents(container);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }, [value, containerRef]);

  const handleInput = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;

    isUpdatingRef.current = true;
    const newValue = htmlToTaggedText(container);
    lastValueRef.current = newValue;
    onChange(newValue);

    // Use requestAnimationFrame to ensure the state update completes
    requestAnimationFrame(() => {
      isUpdatingRef.current = false;
    });
  }, [onChange, containerRef]);

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLDivElement>) => {
      event.preventDefault();

      const pastedText = event.clipboardData.getData('text/plain');
      if (!pastedText) return;

      const container = containerRef.current;
      if (!container) return;

      // Create a pill element for the pasted content with "pasted:" prefix and X button
      const pillHtml = `<span class="${PILL_CLASS}" contenteditable="false" data-pill="true"><span class="pasted-pill-label">pasted:</span><span class="pasted-pill-content">${escapeHtml(pastedText)}</span><button type="button" class="pasted-pill-remove" data-pill-remove="true" aria-label="Remove">×</button></span>`;

      // Insert at cursor position
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0);
        range.deleteContents();

        // Create a temporary container to parse the HTML
        const temp = document.createElement('div');
        temp.innerHTML = pillHtml;
        const pill = temp.firstChild as Node;

        range.insertNode(pill);

        // Move cursor after the pill
        range.setStartAfter(pill);
        range.setEndAfter(pill);
        selection.removeAllRanges();
        selection.addRange(range);
      }

      // Trigger change
      handleInput();
    },
    [containerRef, handleInput]
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const container = containerRef.current;
      if (!container) return;

      // Handle backspace at pill boundary
      if (event.key === 'Backspace') {
        const { atPillBoundary, pillElement } = getCursorInfo(container);

        if (atPillBoundary && pillElement) {
          event.preventDefault();

          // Get the pill content and replace pill with plain text
          const contentSpan = pillElement.querySelector('.pasted-pill-content');
          const pillContent = contentSpan ? contentSpan.textContent || '' : pillElement.textContent || '';

          // Create a text node with the content
          const textNode = document.createTextNode(pillContent);

          // Replace the pill with the text node
          pillElement.parentNode?.replaceChild(textNode, pillElement);

          // Move cursor to the end of the inserted text
          const selection = window.getSelection();
          if (selection) {
            const range = document.createRange();
            range.setStart(textNode, pillContent.length);
            range.setEnd(textNode, pillContent.length);
            selection.removeAllRanges();
            selection.addRange(range);
          }

          // Trigger change
          handleInput();
          return;
        }
      }

      // Handle Enter key - convert to newline or delegate to parent
      if (event.key === 'Enter' && !event.shiftKey) {
        // Let the parent handle Enter for sending
        onKeyDown?.(event);
        return;
      }

      if (event.key === 'Enter' && event.shiftKey) {
        // Insert a line break
        event.preventDefault();
        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0) {
          const range = selection.getRangeAt(0);
          range.deleteContents();
          const br = document.createElement('br');
          range.insertNode(br);
          range.setStartAfter(br);
          range.setEndAfter(br);
          selection.removeAllRanges();
          selection.addRange(range);
          handleInput();
        }
        return;
      }

      // Forward other key events to parent
      onKeyDown?.(event);
    },
    [containerRef, handleInput, onKeyDown]
  );

  // Handle click on X button to remove pills
  const handleClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement;

      // Check if click was on a remove button
      if (target.dataset.pillRemove === 'true') {
        event.preventDefault();
        event.stopPropagation();

        // Find the parent pill and remove it
        const pill = target.closest(`[data-pill="true"]`);
        if (pill) {
          pill.remove();
          handleInput();
        }
      }
    },
    [handleInput]
  );

  return (
    <>
      <style>
        {`
          .${PILL_CLASS} {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            background: rgba(56, 189, 248, 0.15);
            border: 1px solid rgba(56, 189, 248, 0.4);
            border-radius: 9999px;
            padding: 1px 6px 1px 8px;
            margin: 0 2px;
            font-size: 0.75rem;
            color: rgb(125, 211, 252);
            max-width: 200px;
            cursor: default;
            user-select: none;
            transition: all 0.15s ease;
            vertical-align: middle;
          }
          .${PILL_CLASS}:hover {
            background: rgba(56, 189, 248, 0.25);
            border-color: rgba(56, 189, 248, 0.6);
          }
          .pasted-pill-label {
            color: rgba(56, 189, 248, 0.7);
            font-size: 0.625rem;
            font-weight: 500;
            flex-shrink: 0;
          }
          .pasted-pill-content {
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            min-width: 0;
          }
          .pasted-pill-remove {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 14px;
            height: 14px;
            padding: 0;
            margin: 0;
            border: none;
            border-radius: 50%;
            background: rgba(56, 189, 248, 0.2);
            color: rgb(125, 211, 252);
            font-size: 12px;
            line-height: 1;
            cursor: pointer;
            transition: all 0.15s ease;
            flex-shrink: 0;
          }
          .pasted-pill-remove:hover {
            background: rgba(239, 68, 68, 0.5);
            color: rgb(254, 202, 202);
          }
          .pasted-content-input:empty::before {
            content: attr(data-placeholder);
            color: rgba(226, 232, 240, 0.5);
            pointer-events: none;
          }
          .pasted-content-input:focus {
            outline: none;
          }
        `}
      </style>
      <div
        ref={containerRef}
        contentEditable={!disabled}
        onInput={handleInput}
        onPaste={handlePaste}
        onKeyDown={handleKeyDown}
        onClick={handleClick}
        data-placeholder={placeholder}
        className={`pasted-content-input ${className || ''}`}
        style={{
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          overflowY: 'auto',
        }}
        suppressContentEditableWarning
      />
    </>
  );
});

/**
 * Strips <x_aglit_ai_pasted> tags from text, leaving just the content
 */
function stripPastedTags(text: string): string {
  return text
    .replace(new RegExp(PASTE_TAG_START, 'g'), '')
    .replace(new RegExp(PASTE_TAG_END, 'g'), '');
}

export { parseContentWithPills, stripPastedTags, PASTE_TAG_START, PASTE_TAG_END };
