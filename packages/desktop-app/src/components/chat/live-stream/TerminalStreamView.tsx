import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, TouchEvent, WheelEvent } from 'react';

import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Loader2 } from 'lucide-react';

type TerminalStreamVariant = 'full' | 'compact';

interface TerminalStreamViewProps {
  content: string;
  chunk?: string | null;
  chunkRevision?: number;
  className?: string;
  style?: CSSProperties;
  autoScroll?: boolean;
  variant?: TerminalStreamVariant;
  title?: string;
  showHeader?: boolean;
  interactive?: boolean;
  onInput?: (data: string) => void;
  onReady?: (terminal: Terminal, fitAddon: FitAddon) => void;
  onResize?: (dimensions: { cols: number; rows: number }) => void;
  streamId?: string;
  disableScroll?: boolean;
}

const OUTER_BASE_CLASSES =
  'relative flex h-full w-full flex-col overflow-hidden bg-[#1c1e23] text-[#dfe1e5] shadow-[0_12px_35px_rgba(0,0,0,0.45)]';
const HEADER_CLASSES =
  'flex items-center gap-2 border-b border-[#252830] bg-[#202226] px-3 py-2 text-[#b7bac2]';
// min-h-0 is required for flex children to shrink below content size
// overflow-hidden prevents terminal from overflowing container bounds
const BODY_BASE_CLASSES = 'relative flex-1 min-h-0 overflow-hidden bg-[#181a1e]';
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

export const TerminalStreamView = memo(function TerminalStreamView({
  content,
  chunk: _chunk = null,
  chunkRevision: _chunkRevision = 0,
  className,
  style,
  autoScroll = true,
  variant = 'full',
  title = 'Terminal',
  showHeader = true,
  interactive = false,
  onInput,
  onReady,
  onResize,
  streamId,
  disableScroll = false,
}: TerminalStreamViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [terminal, setTerminal] = useState<Terminal | null>(null);
  const terminalRef = useRef<Terminal | null>(null); // Keep ref for non-render usage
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
  const hasScrolledToBottomOnceRef = useRef<boolean>(false);
  const lastSyncedSizeRef = useRef<{ width: number; height: number } | null>(null);
  const isCompact = variant === 'compact';
  const memoizedContent = useMemo(() => content, [content]);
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

  useEffect(() => {
    lastChunkRevisionRef.current = 0;
    hasScrolledToBottomOnceRef.current = false;
    // Reset autoscroll state when stream changes to ensure new streams scroll to bottom
    autoScrollRef.current = autoScroll;
  }, [resolvedStreamId, autoScroll]);

  useEffect(() => {
    if (!terminal) {
      return;
    }

    const oldContent = previousContentRef.current;
    if (memoizedContent === oldContent) {
      return;
    }

    // Wrap terminal.write() calls in try-catch to handle "cursor position could not be set" errors
    // This can happen when xterm tries to write before the terminal is fully initialized/sized
    try {
      // To prevent intermittent timeout errors, we process data synchronously.
      if (memoizedContent.length < oldContent.length || !memoizedContent.startsWith(oldContent)) {
        terminal.reset(); // Full reset
        terminal.write(memoizedContent);
      } else {
        const diff = memoizedContent.slice(oldContent.length);
        if (diff.length > 0) {
          terminal.write(diff);
        }
      }

      previousContentRef.current = memoizedContent;
    } catch (error) {
      // Handle xterm write errors (e.g., "cursor position could not be set")
      // This is usually a race condition - retry after a short delay
      console.warn('[TerminalStreamView] Failed to write to terminal, will retry:', error);

      setTimeout(() => {
        try {
          // Retry with full reset to ensure clean state
          terminal.reset();
          terminal.write(memoizedContent);
          previousContentRef.current = memoizedContent;
        } catch (retryError) {
          // If retry fails, just log and give up to avoid infinite loops
          console.error(
            '[TerminalStreamView] Failed to write to terminal after retry:',
            retryError
          );
        }
      }, 100);

      // Early return - don't update previousContentRef or fit if write failed
      return;
    }

    // Ensure view snaps to bottom after tool output when auto-scroll is enabled
    // OR on the first content load (even if autoScroll is false, scroll to bottom once)
    const shouldScroll = autoScrollRef.current || !hasScrolledToBottomOnceRef.current;

    // After content update, fit the terminal and then scroll to bottom
    // Using setTimeout to ensure the write has been processed before fitting
    setTimeout(() => {
      const revertSize = syncHostSizeFromParent(true);
      try {
        fitAddonRef.current?.fit();

        // Scroll after fit to ensure we're at the actual bottom
        if (shouldScroll) {
          try {
            terminal.scrollToBottom();
            hasScrolledToBottomOnceRef.current = true;
          } catch (scrollError) {
            console.warn(
              '[TerminalStreamView] scrollToBottom failed after content update:',
              scrollError
            );
          }
        }
      } catch (fitError) {
        console.warn('[TerminalStreamView] fit() failed after content update', {
          streamId: resolvedStreamId,
          fitError,
        });
      } finally {
        revertSize?.();
      }
    }, 0);
  }, [memoizedContent, resolvedStreamId, terminal, syncHostSizeFromParent]);

  const outerClasses = useMemo(() => {
    const classes: string[] = [OUTER_BASE_CLASSES];
    if (isCompact) {
      classes.push(
        'border border-[#2b3034]',
        'bg-[#181a1e]',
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

  useEffect(() => {
    if (!containerRef.current) {
      return;
    }
    const containerNode = containerRef.current;

    const terminal = new Terminal({
      convertEol: true,
      disableStdin: !interactiveRef.current,
      cursorBlink: Boolean(interactiveRef.current),
      scrollback: 2000, // Reduced from 100k to save memory
      fontSize: isCompact ? 11 : 13,
      fontFamily:
        '"Cascadia Code", "Fira Code", "SFMono-Regular", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
      allowTransparency: true,
      theme: TERMINAL_THEME,
      lineHeight: isCompact ? 1.1 : 1.2,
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

    // Avoid WebGL renderer for compact previews: WebGL canvases can intermittently disappear
    // when embedded in complex compositing contexts (e.g., backdrop filters in the dock).
    if (isCompact) {
      try {
        (terminal.options as any).rendererType = 'canvas';
      } catch {
        // Ignore if not supported by this xterm build
      }
    }

    // GPU-accelerated renderer (full view only).
    // In compact previews we intentionally stick to the canvas renderer for stability.
    let webglAddon: WebglAddon | null = null;
    let webglContextLossDisposable: { dispose: () => void } | null = null;
    if (!isCompact) {
      try {
        webglAddon = new WebglAddon();
        terminal.loadAddon(webglAddon);
        // If the WebGL context is lost (can happen on resize/visibility changes), fall back to canvas.
        webglContextLossDisposable = webglAddon.onContextLoss?.(() => {
          console.warn('[TerminalStreamView] WebGL context lost; falling back to canvas renderer', {
            streamId: resolvedStreamId,
          });
          try {
            webglAddon?.dispose();
            // If supported by xterm, explicitly switch renderer.
            (terminal.options as any).rendererType = 'canvas';
          } catch (error) {
            console.warn('[TerminalStreamView] Failed to dispose WebGL addon after context loss', {
              streamId: resolvedStreamId,
              error,
            });
          }
        }) as { dispose: () => void } | null;
      } catch (error) {
        console.warn(
          '[TerminalStreamView] Failed to initialize WebGL addon; using canvas renderer',
          {
            streamId: resolvedStreamId,
            error,
          }
        );
        webglAddon = null;
        webglContextLossDisposable = null;
      }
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

    if (interactiveRef.current) {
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
      webglContextLossDisposable?.dispose();
      webglContextLossDisposable = null;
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
      webglAddon?.dispose();
      webglAddon = null;
      terminal.dispose();
    };
  }, [variant, resolvedStreamId, isCompact, syncHostSizeFromParent]);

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
      } catch {
        // Ignore if option not available
      }
    }
  }, [interactive]);

  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- used in requestAnimationFrame callback
  const flushQueue = () => {
    rafHandleRef.current = null;
    const terminal = terminalRef.current;
    if (!terminal) {
      writeQueueRef.current = [];
      return;
    }

    // Process multiple chunks in a single frame for better performance
    let processedAny = false;
    const queue = writeQueueRef.current;

    // Process up to 3 chunks per frame to reduce function call overhead
    for (let i = 0; i < 3 && queue.length > 0; i++) {
      const nextChunk = queue.shift();
      if (nextChunk) {
        terminal.write(nextChunk);
        processedAny = true;
      }
    }

    if (queue.length > 0) {
      // Continue processing in next frame
      rafHandleRef.current = window.requestAnimationFrame(flushQueue);
    } else if (processedAny && autoScroll) {
      // Only scroll if we actually processed something and autoScroll is enabled
      terminal.scrollToBottom();
    }
  };

  useEffect(
    () => () => {
      if (rafHandleRef.current) {
        window.cancelAnimationFrame(rafHandleRef.current);
        rafHandleRef.current = null;
      }
    },
    []
  );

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
    <div className={outerClasses} style={style} onWheel={handleWheel} onTouchMove={handleTouchMove}>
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
        <div ref={containerRef} className="h-full w-full text-left flex flex-col" />
        {/* Only show loading spinner if terminal hasn't initialized yet (no terminal ref) */}
        {!terminal && (!memoizedContent || memoizedContent.trim().length === 0) ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/40 backdrop-blur-sm">
            <Loader2 className="h-5 w-5 animate-spin text-sky-300" />
          </div>
        ) : null}
      </div>
    </div>
  );
});
