import { memo, useEffect, useMemo, useRef } from 'react';

import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Loader2 } from 'lucide-react';


type TerminalStreamVariant = 'full' | 'compact';

interface TerminalStreamViewProps {
  content: string;
  chunk?: string | null;
  chunkRevision?: number;
  className?: string;
  autoScroll?: boolean;
  variant?: TerminalStreamVariant;
  title?: string;
  showHeader?: boolean;
  interactive?: boolean;
  onInput?: (data: string) => void;
  onReady?: (terminal: Terminal, fitAddon: FitAddon) => void;
  onResize?: (dimensions: { cols: number; rows: number }) => void;
  streamId?: string;
}

const OUTER_BASE_CLASSES =
  'relative flex h-full w-full flex-col overflow-hidden bg-[#1c1e23] text-[#dfe1e5] shadow-[0_12px_35px_rgba(0,0,0,0.45)]';
const HEADER_CLASSES =
  'flex items-center gap-2 border-b border-[#252830] bg-[#202226] px-3 py-2 text-[#b7bac2]';
const BODY_BASE_CLASSES = 'relative flex-1 overflow-hidden bg-[#181a1e]';
const CONTROL_COLORS = ['#ff5f56', '#ffbd2e', '#27c93f'];

const TERMINAL_THEME = {
  background: '#1e1e1e',
  foreground: '#d4d4d4',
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

const CHUNK_SIZE = 4000;

export const TerminalStreamView = memo(function TerminalStreamView({
  content,
  chunk = null,
  chunkRevision = 0,
  className,
  autoScroll = true,
  variant = 'full',
  title = 'Terminal',
  showHeader = true,
  interactive = false,
  onInput,
  onReady,
  onResize,
  streamId,
}: TerminalStreamViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const previousContentRef = useRef<string>('');
  const writeQueueRef = useRef<string[]>([]);
  const rafHandleRef = useRef<number | null>(null);
  const autoScrollRef = useRef<boolean>(autoScroll);
  const scrollDisposableRef = useRef<{ dispose: () => void } | null>(null);
  const inputDisposableRef = useRef<{ dispose: () => void } | null>(null);
  const lastChunkRevisionRef = useRef<number>(0);
  const interactiveRef = useRef(interactive);
  const latestOnInputRef = useRef<typeof onInput>(onInput);
  const latestOnReadyRef = useRef<typeof onReady>(onReady);
  const latestOnResizeRef = useRef<typeof onResize>(onResize);

  const isCompact = variant === 'compact';
  const memoizedContent = useMemo(() => content, [content]);
  const resolvedStreamId = streamId ?? 'terminal';

  useEffect(() => {
    lastChunkRevisionRef.current = 0;
  }, [resolvedStreamId]);

  const outerClasses = useMemo(() => {
    const classes: string[] = [OUTER_BASE_CLASSES];
    if (isCompact) {
      classes.push(
        'border border-[#2b3034]',
        'bg-[#181a1e]',
        'shadow-[0_10px_30px_rgba(0,0,0,0.35)]'
      );
    }
    if (className) {
      classes.push(className);
    }
    return classes.join(' ');
  }, [className, isCompact]);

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

  useEffect(() => {
    if (!containerRef.current) {
      return;
    }
    const containerNode = containerRef.current;


    const terminal = new Terminal({
      convertEol: true,
      disableStdin: !interactiveRef.current,
      cursorBlink: Boolean(interactiveRef.current),
      scrollback: 100000,
      fontSize: isCompact ? 11 : 13,
      fontFamily:
        '"Cascadia Code", "Fira Code", "SFMono-Regular", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
      allowTransparency: true,
      theme: TERMINAL_THEME,
      lineHeight: isCompact ? 1.1 : 1.2,
    });

    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(containerNode);
    try {
      fitAddon.fit();
    } catch {
      // Ignore fit errors on first paint
    }

    if (interactiveRef.current) {
      terminal.focus();
    }

    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;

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
              try {
                fitAddonRef.current?.fit();
                emitResize();
              } catch {
                // Ignore resize race conditions
              }
            });
          })
        : null;

    if (resizeObserver && containerNode) {
      resizeObserver.observe(containerNode);
    }

    scrollDisposableRef.current = terminal.onScroll(position => {
      // Don't disable autoscroll when autoScroll prop is false - this was causing
      // autoscroll to be permanently disabled after any scroll event
      const buffer = terminal.buffer.active;
      const maxScroll = buffer.length - terminal.rows;
      // Allow autoscroll when within 10 rows of bottom (more lenient than 1 row)
      autoScrollRef.current = position >= maxScroll - 10;
    });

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
      if (rafHandleRef.current) {
        window.cancelAnimationFrame(rafHandleRef.current);
        rafHandleRef.current = null;
      }
      writeQueueRef.current = [];
      previousContentRef.current = '';
      fitAddonRef.current = null;
      inputDisposableRef.current?.dispose();
      inputDisposableRef.current = null;
      terminalRef.current = null;
      terminal.dispose();
    };
  }, [variant, resolvedStreamId, isCompact]);

  useEffect(() => {
    if (interactive && terminalRef.current) {
      terminalRef.current.focus();
    }
  }, [interactive]);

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
    autoScrollRef.current = autoScroll;
  }, [autoScroll]);

  useEffect(() => {
    if (terminalRef.current) {
      try {
        terminalRef.current.options.disableStdin = !interactive;
      } catch (error) {
        // Ignore if option not available
      }
    }
  }, [interactive]);

  const flushQueue = () => {
    rafHandleRef.current = null;
    const terminal = terminalRef.current;
    if (!terminal) {
      writeQueueRef.current = [];
      return;
    }

    const queue = writeQueueRef.current;
    const nextChunk = queue.shift();
    if (!nextChunk) {
      // Always autoscroll when new content arrives if autoScroll prop is true
      if (autoScroll) {
        terminal.scrollToBottom();
      }
      return;
    }


    terminal.write(nextChunk, () => {
      if (queue.length > 0) {
        rafHandleRef.current = window.requestAnimationFrame(flushQueue);
      } else if (autoScroll) {
        // Always autoscroll when new content arrives if autoScroll prop is true
        terminal.scrollToBottom();
      }
    });
  };

  const enqueueWrite = (text: string) => {
    if (!text || !terminalRef.current) {
      return;
    }
    const queue = writeQueueRef.current;
    for (let index = 0; index < text.length; index += CHUNK_SIZE) {
      queue.push(text.slice(index, index + CHUNK_SIZE));
    }
    if (!rafHandleRef.current) {
      rafHandleRef.current = window.requestAnimationFrame(flushQueue);
    }
  };

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) {
      return;
    }
    if (chunk && chunk.length > 0) {
      if (lastChunkRevisionRef.current === chunkRevision) {
        return;
      }
      lastChunkRevisionRef.current = chunkRevision;
      enqueueWrite(chunk);
      previousContentRef.current = memoizedContent;
      return;
    }

    if (previousContentRef.current === memoizedContent) {
      return;
    }

    const previous = previousContentRef.current;

    const hasShrunk = !previous || !memoizedContent.startsWith(previous);


    if (hasShrunk) {
      terminal.reset();
      writeQueueRef.current = [];
      // Write raw PTY output directly - xterm.js will handle it with convertEol: true
      enqueueWrite(memoizedContent);
    } else {
      const diff = memoizedContent.slice(previous.length);
      if (diff.length > 0) {
        // Write raw PTY output directly - xterm.js will handle it with convertEol: true
        enqueueWrite(diff);
      }
    }

    previousContentRef.current = memoizedContent;
  }, [memoizedContent, resolvedStreamId, variant, chunk, chunkRevision]);

  useEffect(
    () => () => {
      if (rafHandleRef.current) {
        window.cancelAnimationFrame(rafHandleRef.current);
        rafHandleRef.current = null;
      }
    },
    []
  );

  return (
    <div className={outerClasses}>
      {showHeader ? (
        <div
          className={
            isCompact
              ? 'flex items-center gap-2 border-b border-[#252830] bg-[#202226] px-3 py-1.5 text-[#b7bac2]'
              : HEADER_CLASSES
          }
        >
          <div className="flex items-center gap-1.5">
            {CONTROL_COLORS.map(color => (
              <span
                key={color}
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: color }}
              />
            ))}
          </div>
          <span className="ml-2 text-xs font-semibold uppercase tracking-wide text-[#9da5b4]">
            {title}
          </span>
        </div>
      ) : null}
      <div className={BODY_BASE_CLASSES}>
        <div ref={containerRef} className="h-full w-full text-left" />
      </div>
      {memoizedContent.length === 0 ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/40 backdrop-blur-sm">
          <span className="flex items-center gap-2 rounded-full border border-slate-600/50 bg-slate-900/70 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-200">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" />
            Connecting to stream…
          </span>
        </div>
      ) : null}
    </div>
  );
});
