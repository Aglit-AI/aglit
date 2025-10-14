import { useEffect, useMemo, useRef } from 'react';

import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';

import '@xterm/xterm/css/xterm.css';

type TerminalStreamVariant = 'full' | 'preview';

interface TerminalStreamViewProps {
  content: string;
  className?: string;
  autoScroll?: boolean;
  variant?: TerminalStreamVariant;
  title?: string;
}

const OUTER_BASE_CLASSES =
  'flex h-full w-full flex-col overflow-hidden rounded-[10px] bg-[#1c1e23] text-[#dfe1e5] shadow-[0_12px_35px_rgba(0,0,0,0.45)]';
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

export function TerminalStreamView({
  content,
  className,
  autoScroll = true,
  variant = 'full',
  title = 'Terminal',
}: TerminalStreamViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const previousContentRef = useRef<string>('');
  const writeQueueRef = useRef<string[]>([]);
  const rafHandleRef = useRef<number | null>(null);
  const autoScrollRef = useRef<boolean>(autoScroll);
  const scrollDisposableRef = useRef<{ dispose: () => void } | null>(null);

  const showHeader = variant === 'full';
  const isPreview = variant === 'preview';

  const outerClasses = useMemo(() => {
    const classes: string[] = [OUTER_BASE_CLASSES];
    if (isPreview) {
      classes.push(
        'rounded-[8px]',
        'border',
        'border-[#2b3034]',
        'bg-[#181a1e]',
        'shadow-[0_6px_20px_rgba(0,0,0,0.35)]',
        'pointer-events-none'
      );
    }
    if (className) {
      classes.push(className);
    }
    return classes.join(' ');
  }, [className, isPreview]);

  const previewLines = useMemo(() => {
    if (!isPreview) {
      return [];
    }
    const lines = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const tail = lines.slice(-12);
    const MAX_COLUMNS = 72;
    return tail.map(line => {
      if (!line) {
        return ' ';
      }
      if (line.length <= MAX_COLUMNS) {
        return line;
      }
      return `${line.slice(0, MAX_COLUMNS - 1)}…`;
    });
  }, [content, isPreview]);

  useEffect(() => {
    if (isPreview || !containerRef.current) {
      return;
    }

    const terminal = new Terminal({
      convertEol: true,
      disableStdin: true,
      cursorBlink: false,
      rendererType: 'canvas',
      scrollback: 3000,
      fontSize: 13,
      fontFamily:
        '"Cascadia Code", "Fira Code", "SFMono-Regular", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
      allowTransparency: true,
      theme: TERMINAL_THEME,
      lineHeight: 1.2,
    });

    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(containerRef.current);
    try {
      fitAddon.fit();
    } catch {
      // Ignore fit errors on first paint
    }

    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (!fitAddonRef.current) {
              return;
            }
            window.requestAnimationFrame(() => {
              try {
                fitAddonRef.current?.fit();
              } catch {
                // Ignore resize race conditions
              }
            });
          })
        : null;

    if (resizeObserver && containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }

    scrollDisposableRef.current = terminal.onScroll(position => {
      if (!autoScroll) {
        autoScrollRef.current = false;
        return;
      }
      const buffer = terminal.buffer.active;
      const maxScroll = buffer.length - terminal.rows;
      autoScrollRef.current = position >= maxScroll - 1;
    });

    return () => {
      if (resizeObserver && containerRef.current) {
        resizeObserver.unobserve(containerRef.current);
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
      terminalRef.current = null;
      terminal.dispose();
    };
  }, [isPreview]);

  useEffect(() => {
    autoScrollRef.current = autoScroll;
  }, [autoScroll]);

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
      if (autoScrollRef.current) {
        terminal.scrollToBottom();
      }
      return;
    }

    terminal.write(nextChunk, () => {
      if (queue.length > 0) {
        rafHandleRef.current = window.requestAnimationFrame(flushQueue);
      } else if (autoScrollRef.current) {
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
    if (isPreview) {
      return;
    }

    const terminal = terminalRef.current;
    if (!terminal) {
      return;
    }

    if (previousContentRef.current === content) {
      return;
    }

    const previous = previousContentRef.current;

    const normalize = (value: string): string =>
      value.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, '\r\n');

    const hasShrunk = !previous || !content.startsWith(previous);

    if (hasShrunk) {
      terminal.reset();
      writeQueueRef.current = [];
      const normalized = normalize(content);
      enqueueWrite(normalized);
    } else {
      const diff = content.slice(previous.length);
      if (diff.length > 0) {
        enqueueWrite(normalize(diff));
      }
    }

    previousContentRef.current = content;
  }, [content, isPreview]);

  useEffect(
    () => () => {
      if (rafHandleRef.current) {
        window.cancelAnimationFrame(rafHandleRef.current);
        rafHandleRef.current = null;
      }
    },
    []
  );

  if (isPreview) {
    const previewOuterClasses = [
      'flex h-full w-full flex-col overflow-hidden rounded-2xl border border-[#2b3034] bg-[#181a1e]',
      className || '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div className={previewOuterClasses}>
        <div className="relative flex-1 overflow-hidden">
          <div className="absolute inset-y-0 right-0 w-10 pointer-events-none bg-gradient-to-l from-[#17191d] via-[#17191d]/70 to-transparent" />
          <div className="flex h-full min-h-full w-full items-start justify-start px-4 py-3">
            <pre className="m-0 h-full w-full overflow-hidden whitespace-pre font-mono text-left text-[11px] leading-[1.35] text-[#dfe1e5]">
              {previewLines.length > 0 ? previewLines.join('\n') : ' '}
            </pre>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={outerClasses}>
      {showHeader ? (
        <div className={HEADER_CLASSES}>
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
        <div ref={containerRef} className="h-full w-full" />
      </div>
    </div>
  );
}
