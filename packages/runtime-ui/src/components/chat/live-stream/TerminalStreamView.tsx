import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, DragEvent as ReactDragEvent, ReactNode, TouchEvent, WheelEvent } from 'react';

import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Loader2 } from 'lucide-react';

import { useAttachmentStorageKey, useAttachmentStore } from '../../../stores/attachmentStore';
import { TerminalWindowHeader } from './TerminalWindowHeader';
import { appendTerminalChunk, capTerminalContentForVariant } from './terminalContentLimits';
import { suppressTerminalProtocolReplies } from './terminalInput';
import {
  COMPACT_TERMINAL_PREVIEW_WIDTH,
  hasVisibleTerminalText,
  isPromptLikeTerminalLine,
  sanitizeTerminalContentForDisplay,
  stripTerminalFormatting,
  truncateTerminalLineToWidth,
} from './terminalTextUtils';

type TerminalStreamVariant = 'full' | 'compact';

interface TerminalStreamViewProps {
  content: string;
  chunk?: string | null;
  chunkRevision?: number;
  className?: string;
  style?: CSSProperties;
  autoScroll?: boolean;
  variant?: TerminalStreamVariant;
  /** Exact audited command for the small stream thumbnail. */
  thumbnailCommand?: string | null;
  compactEmptyFallback?: ReactNode;
  title?: string;
  showHeader?: boolean;
  interactive?: boolean;
  onInput?: (data: string) => void;
  onReady?: (terminal: Terminal, fitAddon: FitAddon) => void;
  onResize?: (dimensions: { cols: number; rows: number }) => void;
  streamId?: string;
  disableScroll?: boolean;
  autoFocusTerminal?: boolean;
  hideFromAccessibility?: boolean;
  /** Expand the passive compact preview into its full terminal surface. */
  onExpand?: () => void;
  /** For registering dropped files as chat attachments (same as webrtc/desktop streams). */
  attachmentSessionId?: string;
  attachmentStorageKey?: string;
  deviceId?: string | null;
}

const OUTER_BASE_CLASSES =
  'relative flex h-full w-full min-w-0 flex-col overflow-hidden bg-neutral-950 text-neutral-100 shadow-[0_12px_35px_rgba(0,0,0,0.45)]';
// min-h-0 is required for flex children to shrink below content size
// overflow-hidden prevents terminal from overflowing container bounds
const BODY_BASE_CLASSES = 'relative flex-1 min-h-0 overflow-hidden bg-neutral-950';
const TERMINAL_HOST_BASE_CLASSES = 'h-full w-full min-w-0 overflow-hidden text-left';

const TERMINAL_THEME = {
  background: '#0a0a0a',
  foreground: '#f5f5f5',
  cursor: '#d0d0d0',
  selection: '#264f78',
  black: '#1e1e1e',
  brightBlack: '#545454',
  red: '#f44747',
  brightRed: '#f78c6c',
  green: '#4ec9b0',
  brightGreen: '#73daca',
  yellow: '#dcdcaa',
  brightYellow: '#ffef9f',
  blue: '#569cd6',
  brightBlue: '#84b6ff',
  magenta: '#c586c0',
  brightMagenta: '#d670d6',
  cyan: '#9cdcfe',
  brightCyan: '#9cdcfe',
  white: '#d4d4d4',
  brightWhite: '#ffffff',
} as const;

export function normalizeTerminalLineEndingsForXterm(value: string): string {
  if (!value) return value;
  return value.replace(/\r?\n/g, '\r\n');
}

export function trimTrailingInvisibleLines(value: string): string {
  if (!value) return value;
  const lines = value.split('\n');
  let end = lines.length;
  while (end > 0 && !hasVisibleTerminalText(lines[end - 1] ?? '')) {
    end -= 1;
  }
  if (end <= 0) return '';
  return lines.slice(0, end).join('\n');
}

export function getCompactTerminalPreviewContent(value: string): string {
  const readableLines = value
    .split(/\r\n|\n|\r/)
    .map(line => stripTerminalFormatting(line).trim())
    .map(line => truncateTerminalLineToWidth(line, COMPACT_TERMINAL_PREVIEW_WIDTH))
    .join('\n');
  return trimTrailingInvisibleLines(readableLines).split('\n').slice(-12).join('\n');
}

type ScrollAnchorReason = 'empty-buffer' | 'no-visible-lines' | 'anchored';

interface ScrollAnchorInfo {
  reason: ScrollAnchorReason;
  bufferLength: number;
  rows: number;
  maxScroll: number;
  lastContentLine: number | null;
  trailingPromptLine: number | null;
  upwardLineOffset: number;
  targetTop: number;
}

export function findLastAnchorableBufferLine(terminal: Terminal): {
  anchorLine: number | null;
  trailingPromptLine: number | null;
} {
  const buffer = terminal.buffer.active;
  const bufferLength = buffer?.length ?? 0;
  let lastVisibleLine: number | null = null;

  for (let lineIndex = bufferLength - 1; lineIndex >= 0; lineIndex -= 1) {
    const line = buffer.getLine(lineIndex);
    if (!line) continue;
    const text = line.translateToString(true);
    if (hasVisibleTerminalText(text)) {
      if (lastVisibleLine === null) {
        lastVisibleLine = lineIndex;
        continue;
      }

      const trailingLine = buffer.getLine(lastVisibleLine);
      const trailingText = trailingLine?.translateToString(true) ?? '';
      if (isPromptLikeTerminalLine(trailingText)) {
        return {
          anchorLine: lineIndex,
          trailingPromptLine: lastVisibleLine,
        };
      }

      return {
        anchorLine: lastVisibleLine,
        trailingPromptLine: null,
      };
    }
  }

  return {
    anchorLine: lastVisibleLine,
    trailingPromptLine: null,
  };
}

export function scrollToLatestMeaningfulLine(
  terminal: Terminal,
  options?: { upwardLineOffset?: number }
): ScrollAnchorInfo {
  const buffer = terminal.buffer.active;
  const bufferLength = buffer?.length ?? 0;
  const rows = terminal.rows;
  const maxScroll = Math.max(bufferLength - rows, 0);
  const upwardLineOffset = Math.max(0, Math.trunc(options?.upwardLineOffset ?? 0));
  if (bufferLength <= 0) {
    terminal.scrollToBottom();
    return {
      reason: 'empty-buffer',
      bufferLength,
      rows,
      maxScroll,
      lastContentLine: null,
      trailingPromptLine: null,
      upwardLineOffset,
      targetTop: maxScroll,
    };
  }

  const { anchorLine: lastContentLine, trailingPromptLine } =
    findLastAnchorableBufferLine(terminal);
  if (lastContentLine === null) {
    terminal.scrollToBottom();
    return {
      reason: 'no-visible-lines',
      bufferLength,
      rows,
      maxScroll,
      lastContentLine: null,
      trailingPromptLine: null,
      upwardLineOffset,
      targetTop: maxScroll,
    };
  }

  const bottomPadding = trailingPromptLine === null ? 2 : 1;
  const baseTargetTop = Math.max(0, Math.min(lastContentLine - rows + bottomPadding, maxScroll));
  const targetTop = Math.max(0, baseTargetTop - upwardLineOffset);
  terminal.scrollToLine(targetTop);
  return {
    reason: 'anchored',
    bufferLength,
    rows,
    maxScroll,
    lastContentLine,
    trailingPromptLine,
    upwardLineOffset,
    targetTop,
  };
}

export const TerminalStreamView = memo(function TerminalStreamView({
  content,
  chunk = null,
  chunkRevision = 0,
  className,
  style,
  autoScroll = true,
  variant = 'full',
  thumbnailCommand = null,
  compactEmptyFallback,
  title = 'Terminal',
  showHeader = true,
  interactive = false,
  onInput,
  onReady,
  onResize,
  streamId,
  disableScroll = false,
  autoFocusTerminal = true,
  hideFromAccessibility = false,
  onExpand,
  attachmentSessionId,
  attachmentStorageKey,
  deviceId,
}: TerminalStreamViewProps) {
  const defaultAttachmentStorageKey = useAttachmentStorageKey(attachmentSessionId ?? '', deviceId);
  const storageKey = attachmentStorageKey ?? defaultAttachmentStorageKey;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const compactPreviewRef = useRef<HTMLPreElement | null>(null);
  const [terminal, setTerminal] = useState<Terminal | null>(null);
  const terminalRef = useRef<Terminal | null>(null); // Keep ref for non-render usage
  const fitAddonRef = useRef<FitAddon | null>(null);
  const renderOutputRef = useRef<((text: string, chunk: string | null, revision: number) => void) | null>(null);
  const autoScrollRef = useRef<boolean>(autoScroll);
  const scrollDisposableRef = useRef<{ dispose: () => void } | null>(null);
  const inputDisposableRef = useRef<{ dispose: () => void } | null>(null);
  const interactiveRef = useRef(interactive);
  const latestOnInputRef = useRef<typeof onInput>(onInput);
  const latestOnReadyRef = useRef<typeof onReady>(onReady);
  const latestOnResizeRef = useRef<typeof onResize>(onResize);
  const hasScrolledToBottomOnceRef = useRef<boolean>(false);
  const lastSyncedSizeRef = useRef<{ width: number; height: number } | null>(null);
  const isCompact = variant === 'compact';
  const normalizedContent = useMemo(() => {
    if (isCompact) return '';
    const displayContent = sanitizeTerminalContentForDisplay(content);
    const cappedContent = capTerminalContentForVariant(displayContent, variant);
    return normalizeTerminalLineEndingsForXterm(cappedContent);
  }, [content, isCompact, variant]);
  const compactPreviewContent = useMemo(
    () => isCompact ? getCompactTerminalPreviewContent(content) : '',
    [content, isCompact]
  );
  useLayoutEffect(() => {
    if (!isCompact) return;
    const preview = compactPreviewRef.current;
    if (!preview) return;
    const followOutput = () => { preview.scrollTop = thumbnailCommand !== null ? 0 : preview.scrollHeight; };
    followOutput();
    const observer = new ResizeObserver(followOutput);
    observer.observe(preview);
    return () => observer.disconnect();
  }, [isCompact, compactPreviewContent, thumbnailCommand]);
  const resolvedStreamId = streamId ?? 'terminal';
  const syncHostSizeFromParent = useCallback((temporary = false) => {
    const host = containerRef.current;
    if (!host) {
      return null;
    }
    const parent = host.parentElement as HTMLElement | null;
    if (!parent) {
      return null;
    }
    const width = parent.clientWidth;
    const height = parent.clientHeight;
    const last = lastSyncedSizeRef.current;
    if (!last || last.width !== width || last.height !== height) {
      lastSyncedSizeRef.current = { width, height };
      if (width > 0) {
        host.style.width = `${width}px`;
      }
      if (height > 0) {
        host.style.height = `${height}px`;
      }
    }
    if (temporary) {
      const previousWidth = host.style.width;
      const previousHeight = host.style.height;
      return () => {
        host.style.width = previousWidth;
        host.style.height = previousHeight;
      };
    }
    return null;
  }, []);

  // The stream already folds every PTY chunk into content. A render can cover
  // multiple events. Writing the last chunk separately can duplicate it or
  // reset xterm while the preceding write is still waiting to be parsed.
  useEffect(() => {
    if (!terminal || terminal !== terminalRef.current || isCompact) return;
    let disposed = false;
    let writing = false;
    let applied = '';
    let appliedRevision = 0;
    let pending: { text: string; chunk: string | null; revision: number } | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    hasScrolledToBottomOnceRef.current = false;

    const flush = (replay = false) => {
      if (disposed || terminalRef.current !== terminal || writing || !pending) return;
      const next = pending;
      pending = null;
      if (!replay && next.text === applied) {
        appliedRevision = next.revision;
        return;
      }

      let suffix: string | null = !replay && next.text.startsWith(applied)
        ? next.text.slice(applied.length)
        : null;
      // Once the bounded history rolls over, only use a single contiguous
      // chunk if it exactly reproduces the new screen history.
      if (!replay && suffix === null && next.chunk && next.revision === appliedRevision + 1) {
        const addition = normalizeTerminalLineEndingsForXterm(sanitizeTerminalContentForDisplay(next.chunk));
        if (appendTerminalChunk(applied, addition, 'full') === next.text) suffix = addition;
      }

      const shouldScroll = autoScrollRef.current || !hasScrolledToBottomOnceRef.current;
      const done = () => {
        if (disposed || terminalRef.current !== terminal) return;
        writing = false;
        applied = next.text;
        appliedRevision = next.revision;
        if (pending && pending.text !== applied) {
          flush();
          return;
        }
        if (pending) {
          appliedRevision = pending.revision;
          pending = null;
        }
        // The ResizeObserver owns fitting. Avoid forced layout for every keystroke.
        if (shouldScroll) {
          try {
            scrollToLatestMeaningfulLine(terminal, { upwardLineOffset: 0 });
            hasScrolledToBottomOnceRef.current = true;
          } catch (error) {
            // A layout failure must not interrupt xterm's asynchronous write callback.
            console.warn('[TerminalStreamView] Failed to scroll to output:', error);
          }
        }
      };

      writing = true;
      try {
        if (suffix === null) terminal.reset();
        const data = suffix ?? next.text;
        if (data) terminal.write(data, done);
        else done();
      } catch (error) {
        // Retry once from the latest complete frame, never a superseded one.
        if (replay) {
          writing = false;
          applied = '';
          console.warn('[TerminalStreamView] Failed to render terminal output:', error);
          return;
        }
        pending = next;
        retry = setTimeout(() => {
          writing = false;
          retry = undefined;
          flush(true);
        }, 100);
      }
    };

    renderOutputRef.current = (text, latestChunk, revision) => {
      pending = { text, chunk: latestChunk, revision };
      flush();
    };
    return () => {
      disposed = true;
      clearTimeout(retry);
      renderOutputRef.current = null;
    };
  }, [terminal, isCompact]);

  useEffect(() => {
    renderOutputRef.current?.(normalizedContent, chunk, chunkRevision);
  }, [terminal, normalizedContent, chunk, chunkRevision]);

  const outerClasses = useMemo(() => {
    const classes: string[] = [OUTER_BASE_CLASSES];
    if (isCompact) {
      classes.push(
        'border border-[#2b3034]',
        'bg-neutral-950',
        'shadow-[0_10px_30px_rgba(0,0,0,0.35)]'
      );
    }
    if (disableScroll && isCompact) {
      classes.push('pointer-events-none', 'select-none');
    }
    if (className) {
      classes.push(className);
    }
    return classes.join(' ');
  }, [className, disableScroll, isCompact]);

  useEffect(() => {
    interactiveRef.current = interactive;
  }, [interactive]);

  useEffect(() => {
    latestOnInputRef.current = onInput;
  }, [onInput]);

  useEffect(() => {
    latestOnReadyRef.current = onReady;
  }, [onReady]);

  useEffect(() => {
    latestOnResizeRef.current = onResize;
  }, [onResize]);

  const addPendingAttachments = useAttachmentStore(state => state.addPendingAttachments);

  const handleDragOver = useCallback(
    (e: ReactDragEvent) => {
      if (!interactive) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    },
    [interactive]
  );

  const handleDrop = useCallback(
    (e: ReactDragEvent) => {
      if (!interactive) return;
      e.preventDefault();
      const files = Array.from(e.dataTransfer.files || []);
      if (files.length === 0) return;

      // Register as chat attachment(s) if we have a session key (same pattern as webrtc/desktop drops and sketches).
      if (attachmentSessionId) {
        const normalized = attachmentSessionId.trim();
        if (normalized) {
          const pendingAttachments = files.map(f => ({
            file: f,
            previewUrl: URL.createObjectURL(f),
            name: f.name,
            mimeType: f.type || 'application/octet-stream',
            size: f.size || 0,
            source: 'terminal-stream-drop',
          }));
          addPendingAttachments(storageKey, pendingAttachments as any);
        }
      }

      // For the terminal itself: "drop" means paste the filename(s) as input (conventional for terminal emulators).
      // The actual file bytes are available to the agent via the attachment above.
      // (For full remote FS transfer + path when the terminal is inside a webrtc desktop stream, the WebRTCLiveStreamPlayer drop handles the rich case.)
      if (onInput) {
        const text = files.map(f => (f.name.includes(' ') ? `"${f.name}"` : f.name)).join(' ');
        onInput(text);
      }
    },
    [addPendingAttachments, interactive, attachmentSessionId, storageKey, onInput]
  );

  useEffect(() => {
    if (!containerRef.current) {
      return;
    }
    const containerNode = containerRef.current;

    const terminal = new Terminal({
      // Render raw PTY line endings directly. Enabling convertEol here can
      // double-expand CRLF-heavy terminal output and create large blank gaps.
      convertEol: false,
      disableStdin: !interactiveRef.current,
      cursorBlink: Boolean(interactiveRef.current),
      scrollback: isCompact ? 250 : 2000,
      fontSize: isCompact ? 10 : 13,
      fontFamily:
        '"Cascadia Code", "Fira Code", "SFMono-Regular", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
      allowTransparency: true,
      theme: TERMINAL_THEME,
      lineHeight: isCompact ? 1.4 : 1.2,
      // Performance optimizations
      fastScrollSensitivity: 5, // Increased sensitivity
      scrollSensitivity: 2, // Increased sensitivity
      allowProposedApi: true,
      // Let the new WebGL renderer handle bold text
      drawBoldTextInBrightColors: false,
      minimumContrastRatio: 1, // Trust the theme's contrast
      // Ensure terminal fills container
      rows: 30, // Start with reasonable default, FitAddon will adjust
    });

    const stopProtocolReplySuppression = suppressTerminalProtocolReplies(terminal);

    // Use the canvas renderer for all terminal variants. The fullscreen terminal was
    // still going blank even though the logs showed both SSE and frame-asset fetches
    // succeeding, which points to a renderer/compositing failure rather than missing data.
    try {
      (terminal.options as any).rendererType = 'canvas';
    } catch {
      // Ignore if not supported by this xterm build
    }

    // Load Unicode 11 addon for better support of box-drawing chars
    const unicode11Addon = new Unicode11Addon();
    terminal.loadAddon(unicode11Addon);
    terminal.unicode.activeVersion = '11';

    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(containerNode);
    // Ensure proper sizing after opening
    setTimeout(() => {
      const revertSize = syncHostSizeFromParent(true);
      try {
        fitAddon.fit();
      } catch (fitError) {
        console.warn('[TerminalStreamView] Initial fit failed', {
          streamId: resolvedStreamId,
          fitError,
        });
      } finally {
        revertSize?.();
      }
    }, 0);

    if (interactiveRef.current && autoFocusTerminal) {
      terminal.focus();
    }

    terminalRef.current = terminal;
    setTerminal(terminal);
    fitAddonRef.current = fitAddon;

    // Call fit again after a brief delay to ensure proper sizing
    setTimeout(() => {
      const revertSize = syncHostSizeFromParent(true);
      try {
        fitAddonRef.current?.fit();
      } catch (fitError) {
        console.warn('[TerminalStreamView] Secondary fit failed', {
          streamId: resolvedStreamId,
          fitError,
        });
      } finally {
        revertSize?.();
      }
    }, 10);

    const emitResize = () => {
      if (latestOnResizeRef.current && terminalRef.current) {
        latestOnResizeRef.current({
          cols: terminalRef.current.cols,
          rows: terminalRef.current.rows,
        });
      }
    };

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (!fitAddonRef.current) {
              return;
            }
            window.requestAnimationFrame(() => {
              const revertSize = syncHostSizeFromParent(true);
              try {
                fitAddonRef.current?.fit();
                emitResize();
              } catch (fitError) {
                console.warn('[TerminalStreamView] ResizeObserver fit failed', {
                  streamId: resolvedStreamId,
                  fitError,
                });
              } finally {
                revertSize?.();
              }
            });
          })
        : null;

    if (resizeObserver && containerNode) {
      resizeObserver.observe(containerNode);
    }

    if (!isCompact) {
      scrollDisposableRef.current = terminal.onScroll(position => {
        try {
          const buffer = terminal.buffer.active;
          const bufferLength = buffer?.length ?? 0;
          const maxScroll = Math.max(bufferLength - terminal.rows, 0);
          // Allow autoscroll when within 10 rows of bottom (more lenient than 1 row)
          autoScrollRef.current = position >= maxScroll - 10;
        } catch (error) {
          console.warn('[TerminalStreamView] Failed to evaluate scroll position:', error);
          // Don't disable autoscroll on error - preserve previous state
        }
      });
    } else {
      autoScrollRef.current = true;
    }

    const handleFocusRequest = () => {
      if (interactiveRef.current) {
        terminal.focus();
      }
    };

    containerNode.addEventListener('mousedown', handleFocusRequest);
    containerNode.addEventListener('touchstart', handleFocusRequest);

    latestOnReadyRef.current?.(terminal, fitAddon);

    emitResize();

    return () => {
      containerNode.removeEventListener('mousedown', handleFocusRequest);
      containerNode.removeEventListener('touchstart', handleFocusRequest);

      if (resizeObserver && containerNode) {
        resizeObserver.unobserve(containerNode);
        resizeObserver.disconnect();
      }
      scrollDisposableRef.current?.dispose();
      scrollDisposableRef.current = null;
      fitAddonRef.current = null;
      inputDisposableRef.current?.dispose();
      inputDisposableRef.current = null;
      terminalRef.current = null;
      stopProtocolReplySuppression();
      terminal.dispose();
    };
  }, [variant, resolvedStreamId, isCompact, syncHostSizeFromParent, autoFocusTerminal]);

  useEffect(() => {
    if (interactive && autoFocusTerminal && terminalRef.current) {
      terminalRef.current.focus();
    }
  }, [interactive, autoFocusTerminal]);

  useEffect(() => {
    const terminal = terminalRef.current;
    inputDisposableRef.current?.dispose();
    inputDisposableRef.current = null;

    if (!terminal || !interactive || !latestOnInputRef.current) {
      return;
    }

    const disposable = terminal.onData(data => {
      try {
        latestOnInputRef.current?.(data);
      } catch (error) {
        console.error('[TerminalStreamView] Failed to send terminal input:', error);
      }
    });
    inputDisposableRef.current = disposable;

    return () => {
      if (inputDisposableRef.current === disposable) {
        inputDisposableRef.current = null;
      }
      disposable.dispose();
    };
  }, [interactive, onInput]);

  useEffect(() => {
    autoScrollRef.current = isCompact ? true : autoScroll;
  }, [autoScroll, isCompact]);

  useEffect(() => {
    if (terminalRef.current) {
      try {
        terminalRef.current.options.disableStdin = !interactive;
      } catch {
        // Ignore if option not available
      }
    }
  }, [interactive]);

  const handleWheel = disableScroll
    ? (event: WheelEvent<HTMLDivElement>) => {
        event.preventDefault();
        event.stopPropagation();
      }
    : undefined;
  const handleTouchMove = disableScroll
    ? (event: TouchEvent<HTMLDivElement>) => {
        event.preventDefault();
        event.stopPropagation();
      }
    : undefined;

  return (
    <div
      className={outerClasses}
      style={style}
      onWheel={handleWheel}
      onTouchMove={handleTouchMove}
      aria-hidden={hideFromAccessibility ? true : undefined}
    >
      {showHeader ? (
        <TerminalWindowHeader title={title} compact={isCompact} onExpand={onExpand} />
      ) : null}
      <div
        className={BODY_BASE_CLASSES}
        onDragOver={interactive ? handleDragOver : undefined}
        onDrop={interactive ? handleDrop : undefined}
      >
        {isCompact && thumbnailCommand === null && !compactPreviewContent ? compactEmptyFallback : isCompact ? (
          <pre
            ref={compactPreviewRef}
            data-testid="terminal-compact-preview-content"
            className={`h-full w-full overflow-hidden whitespace-pre-wrap break-words px-2 py-1 text-left font-mono text-neutral-100 ${thumbnailCommand !== null ? 'text-[8px] leading-[10px]' : 'text-[10px] leading-[14px]'}`}
            title={thumbnailCommand ?? undefined}
          >
            {thumbnailCommand !== null ? <><span className="text-emerald-400">{'$ '}</span>{thumbnailCommand}</> : compactPreviewContent}
          </pre>
        ) : (
          <div ref={containerRef} className={`${TERMINAL_HOST_BASE_CLASSES} flex flex-col`} />
        )}
        {/* Compact previews render a static <pre> and intentionally never create a terminal
            instance. Waiting for one there leaves completed/empty thumbnails spinning forever. */}
        {!isCompact && !terminal && (!normalizedContent || normalizedContent.trim().length === 0) ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/40 backdrop-blur-sm">
            <Loader2 className="h-5 w-5 animate-spin text-sky-300" />
          </div>
        ) : null}
      </div>
    </div>
  );
});
