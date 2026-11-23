import { memo, useEffect, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';

import hljs from 'highlight.js/lib/common';

import './CodePreview.css';

type CodePreviewTextSize = 'xxs' | 'xs' | 'sm' | 'base';

interface CodePreviewLineHighlightSegment {
  line: number;
  startColumn?: number;
  endColumn?: number;
}

interface CodePreviewLineHighlight {
  startLine: number;
  endLine?: number;
  color?: string;
  lineSegments?: CodePreviewLineHighlightSegment[];
}

interface CodePreviewProps {
  value: string;
  language?: string | null;
  className?: string;
  scrollable?: boolean;
  header?: ReactNode;
  showLineNumbers?: boolean;
  textSize?: CodePreviewTextSize;
  lineHighlights?: CodePreviewLineHighlight[];
  compact?: boolean;
  forceReadableText?: boolean;
  /**
   * When true, automatically scrolls to the bottom of the content.
   * Useful for live transcript streams where new content is appended.
   */
  scrollToBottom?: boolean;
}

const DEFAULT_HIGHLIGHT_COLOR = 'var(--aglit-color-focus)';

const formatLanguage = (language?: string | null): string | null => {
  if (!language) {
    return null;
  }
  const normalized = language.toLowerCase();
  if (normalized === 'plain' || normalized === 'text' || normalized === 'plaintext') {
    return null;
  }
  const map: Record<string, string> = {
    typescript: 'typescript',
    ts: 'typescript',
    tsx: 'typescript',
    javascript: 'javascript',
    js: 'javascript',
    jsx: 'javascript',
    json: 'json',
    markdown: 'markdown',
    md: 'markdown',
    yaml: 'yaml',
    yml: 'yaml',
    python: 'python',
    py: 'python',
    ruby: 'ruby',
    rb: 'ruby',
    go: 'go',
    rust: 'rust',
    rs: 'rust',
    java: 'java',
    swift: 'swift',
    csharp: 'csharp',
    cs: 'csharp',
    shell: 'bash',
    sh: 'bash',
    bash: 'bash',
    diff: 'diff',
    html: 'xml',
    css: 'css',
    scss: 'scss',
    sql: 'sql',
  };
  return map[normalized] ?? normalized;
};

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const toRgba = (color: string | undefined, alpha: number): string => {
  const raw = (color ?? '').trim();
  if (raw === DEFAULT_HIGHLIGHT_COLOR) {
    return `color-mix(in srgb, ${raw} ${alpha * 100}%, transparent)`;
  }
  const normalized = raw.replace(/^#/, '');
  const fallback = `color-mix(in srgb, var(--aglit-color-focus) ${alpha * 100}%, transparent)`;
  if (!normalized) {
    return fallback;
  }
  const expandHex = (value: string): string => {
    if (value.length === 3) {
      return value
        .split('')
        .map(char => char + char)
        .join('');
    }
    return value;
  };
  const hex = expandHex(normalized);
  if (!/^[0-9a-f]{6}$/i.test(hex)) {
    return fallback;
  }
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

export const CodePreview = memo(function CodePreview({
  value,
  language,
  className,
  scrollable = true,
  header,
  showLineNumbers = false,
  textSize = 'sm',
  lineHighlights,
  compact = false,
  forceReadableText = false,
  scrollToBottom = false,
}: CodePreviewProps) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const resolvedLanguage = formatLanguage(language);

  // Scroll to bottom when value changes and scrollToBottom is enabled
  useEffect(() => {
    if (scrollToBottom && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
    }
  }, [scrollToBottom, value]);
  // Ensure value is a string to prevent hljs errors
  const safeValue = typeof value === 'string' ? value : '';
  const isPlainTextLanguage =
    typeof language === 'string' && ['plain', 'text', 'plaintext'].includes(language.toLowerCase());
  const codeLines = useMemo(() => safeValue.split('\n'), [safeValue]);
  const highlighted = useMemo(() => {
    if (!safeValue) {
      return '';
    }
    if (isPlainTextLanguage) {
      return escapeHtml(safeValue);
    }
    try {
      if (resolvedLanguage) {
        return hljs.highlight(safeValue, { language: resolvedLanguage }).value;
      }
      return hljs.highlightAuto(safeValue).value;
    } catch {
      return hljs.highlightAuto(safeValue).value;
    }
  }, [isPlainTextLanguage, safeValue, resolvedLanguage]);

  const lineHighlightMap = useMemo(() => {
    if (!lineHighlights || lineHighlights.length === 0) {
      return null;
    }
    const totalLines = Math.max(codeLines.length, 1);
    const clampLine = (value: number) => Math.min(Math.max(value, 1), totalLines);
    type LineOverlay = { startColumn?: number; endColumn?: number; color: string };
    type LineHighlightEntry = { overlays: LineOverlay[] };
    const map = new Map<number, LineHighlightEntry>();
    const ensureEntry = (line: number): LineHighlightEntry => {
      const existing = map.get(line);
      if (existing) {
        return existing;
      }
      const next = { overlays: [] as LineOverlay[] };
      map.set(line, next);
      return next;
    };

    for (const entry of lineHighlights) {
      const color = entry.color ?? DEFAULT_HIGHLIGHT_COLOR;
      const rawStart = Number.isFinite(entry.startLine) ? Math.floor(entry.startLine) : 1;
      const start = clampLine(rawStart);
      const endCandidate =
        entry.endLine && Number.isFinite(entry.endLine)
          ? Math.floor(entry.endLine)
          : entry.startLine;
      const end = clampLine(Math.max(start, endCandidate ?? start));

      const segmentsByLine = new Map<number, CodePreviewLineHighlightSegment[]>();
      if (Array.isArray(entry.lineSegments) && entry.lineSegments.length > 0) {
        for (const segment of entry.lineSegments) {
          if (segment && Number.isFinite(segment.line)) {
            const targetLine = clampLine(Math.floor(segment.line));
            const existingSegments = segmentsByLine.get(targetLine) ?? [];
            existingSegments.push({
              line: targetLine,
              startColumn: Number.isFinite(segment.startColumn)
                ? Math.max(1, Math.floor(segment.startColumn as number))
                : undefined,
              endColumn: Number.isFinite(segment.endColumn)
                ? Math.max(1, Math.floor(segment.endColumn as number))
                : undefined,
            });
            segmentsByLine.set(targetLine, existingSegments);
          }
        }
      }

      for (let line = start; line <= end; line++) {
        const entryForLine = ensureEntry(line);
        const segments = segmentsByLine.get(line);
        if (segments && segments.length > 0) {
          segments.forEach(segment => {
            entryForLine.overlays.push({
              startColumn: segment.startColumn,
              endColumn: segment.endColumn,
              color,
            });
          });
        } else {
          entryForLine.overlays.push({
            startColumn: 1,
            endColumn: undefined,
            color,
          });
        }
      }
    }

    return map;
  }, [lineHighlights, codeLines]);

  const highlightedLines = useMemo(() => {
    if (!safeValue) {
      return [''];
    }
    if (!highlighted) {
      return codeLines.map(line => escapeHtml(line));
    }
    const htmlLines = highlighted.split('\n');
    if (htmlLines.length === codeLines.length) {
      return htmlLines;
    }
    if (htmlLines.length < codeLines.length) {
      const padding = Array(codeLines.length - htmlLines.length).fill('&nbsp;');
      return [...htmlLines, ...padding];
    }
    return htmlLines.slice(0, codeLines.length);
  }, [highlighted, codeLines, safeValue]);

  const lineNumbers = useMemo(() => {
    if (!showLineNumbers || codeLines.length === 0) {
      return null;
    }
    return codeLines.map((_, index) => (
      <span
        key={`ln-${index}`}
        className={
          compact
            ? 'block px-1.5 py-0 text-right text-[10px] leading-[14px] tool-preview-secondary'
            : 'block px-3 py-[2px] text-right text-xs tool-preview-secondary leading-relaxed'
        }
      >
        {index + 1}
      </span>
    ));
  }, [showLineNumbers, codeLines, compact]);

  const textSizeClass = (() => {
    if (compact) return 'text-[10px]';
    switch (textSize) {
      case 'xxs':
        return 'text-[10px]';
      case 'xs':
        return 'text-xs';
      case 'base':
        return 'text-base';
      case 'sm':
      default:
        return 'text-sm';
    }
  })();

  const renderedCodeLines = useMemo(() => {
    if (highlightedLines.length === 0) {
      return [
        <span
          key="code-line-1"
          className={compact ? 'block px-1.5 py-0' : 'block px-3 py-[2px]'}
          dangerouslySetInnerHTML={{ __html: '&nbsp;' }}
        />,
      ];
    }
    return highlightedLines.map((lineHtml, index) => {
      const lineNumber = index + 1;
      const highlightEntry = lineHighlightMap?.get(lineNumber);
      const overlays = highlightEntry?.overlays ?? [];
      const hasHighlight = overlays.length > 0;
      const rawLineText = codeLines[index] ?? '';
      const overlayElements = overlays.map((overlay, overlayIndex) => {
        const fill = toRgba(overlay.color, 0.22);
        const border = toRgba(overlay.color, 0.75);
        const startColumn = Math.max(1, overlay.startColumn ?? 1);
        const endColumnRaw = overlay.endColumn ?? rawLineText.length + 1;
        const endColumn = Math.max(startColumn, endColumnRaw);
        const widthColumns = Math.max(endColumn - startColumn, 0.35);
        return (
          <span
            key={`overlay-${lineNumber}-${overlayIndex}`}
            className="absolute inset-y-[2px] pointer-events-none rounded-sm"
            style={{
              left: `calc(${startColumn - 1}ch)`,
              width: `calc(${widthColumns}ch)`,
              backgroundColor: fill,
              border: `1px solid ${border}`,
            }}
          />
        );
      });

      return (
        <span
          key={`code-line-${lineNumber}`}
          className={`block ${compact ? 'px-1.5 py-0' : 'px-3 py-[2px]'} ${hasHighlight ? 'relative' : ''}`}
        >
          {hasHighlight ? overlayElements : null}
          <span
            className={hasHighlight ? 'relative z-10 block' : 'block'}
            dangerouslySetInnerHTML={{
              __html: lineHtml && lineHtml.length > 0 ? lineHtml : '&nbsp;',
            }}
          />
        </span>
      );
    });
  }, [highlightedLines, lineHighlightMap, codeLines, compact]);

  const codeClassName = resolvedLanguage ? `language-${resolvedLanguage} block` : 'block';

  const paddingClass = compact ? 'p-1' : 'p-3';

  return (
    <div
      data-code-preview
      className={`aglit-code-preview flex h-full min-h-0 w-full flex-col overflow-hidden ${className ?? ''}`}
    >
      {header ? <div className="shrink-0 border-b tool-preview-border">{header}</div> : null}
      <div className="flex min-h-0 flex-1 tool-preview-code-surface">
        {lineNumbers ? (
          <div className="select-none border-r tool-preview-border tool-preview-raised">{lineNumbers}</div>
        ) : null}
        <div
          ref={scrollContainerRef}
          className={`flex-1 min-h-0 ${scrollable ? 'overflow-auto' : ''}`}
        >
          <pre
            className={`hljs m-0 ${paddingClass} whitespace-pre-wrap break-words ${compact ? 'leading-[14px]' : 'leading-relaxed'} font-mono tool-preview-code-text text-left ${textSizeClass} w-full h-full flex-1`}
            style={
              forceReadableText ? { color: 'var(--aglit-color-on-code)', WebkitTextFillColor: 'var(--aglit-color-on-code)' } : undefined
            }
          >
            <code className={codeClassName}>{renderedCodeLines}</code>
          </pre>
        </div>
      </div>
    </div>
  );
});
