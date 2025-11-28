import { memo, useMemo, useState } from 'react';

import type { FileFrame, LiveStreamEvent, ToolAnnotation } from '@aglit-ai/types';
import { deriveStreamTitle } from '@aglit-ai/types';

import { CodePreview } from './CodePreview';
import { LiveStreamWindowFooter } from './LiveStreamWindowFooter';
import type { LiveStreamWindowVariant } from './LiveStreamWindowHeader';
import { LiveStreamWindowHeader } from './LiveStreamWindowHeader';

type ViewMode = 'code' | 'diff';

export interface FileLiveStreamWindowProps {
  /** The live stream event containing file frames and annotations */
  event: LiveStreamEvent;
  /** Display variant - 'preview' for dock/compact view, 'full' for expanded window */
  variant?: LiveStreamWindowVariant;
  /** Callback when window is closed */
  onClose?: () => void;
  /** Callback when window is minimized */
  onMinimize?: () => void;
  /** Callback when window is expanded */
  onExpand?: () => void;
  /** Whether to show window control buttons */
  showControls?: boolean;
  /** Additional CSS classes */
  className?: string;
}

const FILE_PATH_MAX_SEGMENTS = 4;

/**
 * Shorten a file path for display, keeping the last N segments.
 */
function shortenFileDisplayPath(value?: string | null): string {
  if (!value) {
    return 'File';
  }
  const normalized = value.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) {
    return normalized;
  }
  if (segments.length <= FILE_PATH_MAX_SEGMENTS) {
    return segments.join('/');
  }
  return `…/${segments.slice(-FILE_PATH_MAX_SEGMENTS).join('/')}`;
}

/**
 * Infer the language format from file path extension.
 */
function inferFormatFromPath(filePath?: string | null): string | null {
  if (!filePath) {
    return null;
  }
  const lower = filePath.toLowerCase();
  const endsWith = (suffix: string) => lower.endsWith(suffix);
  if (endsWith('.ts') || endsWith('.tsx')) return 'typescript';
  if (endsWith('.js') || endsWith('.jsx')) return 'javascript';
  if (endsWith('.json')) return 'json';
  if (endsWith('.md') || endsWith('.mdx')) return 'markdown';
  if (endsWith('.yml') || endsWith('.yaml')) return 'yaml';
  if (endsWith('.py')) return 'python';
  if (endsWith('.rb')) return 'ruby';
  if (endsWith('.go')) return 'go';
  if (endsWith('.rs')) return 'rust';
  if (endsWith('.java')) return 'java';
  if (endsWith('.swift')) return 'swift';
  if (endsWith('.cs')) return 'csharp';
  if (endsWith('.sh') || endsWith('.bash')) return 'shell';
  if (endsWith('.html') || endsWith('.htm')) return 'html';
  if (endsWith('.css') || endsWith('.scss') || endsWith('.sass')) return 'css';
  if (endsWith('.sql')) return 'sql';
  if (endsWith('.xml')) return 'xml';
  if (endsWith('.toml')) return 'toml';
  return null;
}

/**
 * Format a language identifier for display.
 */
function formatLanguageLabel(format?: string | null): string {
  if (!format) {
    return 'TEXT';
  }
  const labels: Record<string, string> = {
    typescript: 'TypeScript',
    javascript: 'JavaScript',
    json: 'JSON',
    markdown: 'Markdown',
    yaml: 'YAML',
    python: 'Python',
    ruby: 'Ruby',
    go: 'Go',
    rust: 'Rust',
    java: 'Java',
    swift: 'Swift',
    csharp: 'C#',
    shell: 'Shell',
    html: 'HTML',
    css: 'CSS',
    sql: 'SQL',
    xml: 'XML',
    toml: 'TOML',
  };
  return labels[format] ?? format.toUpperCase();
}

/**
 * Format an operation type for display.
 */
function formatOperationLabel(operation: FileFrame['operation']): string {
  const labels: Record<string, string> = {
    create: 'Created',
    update: 'Updated',
    delete: 'Deleted',
    read: 'Read',
    replace: 'Replaced',
    insert: 'Inserted',
    append: 'Appended',
  };
  return labels[operation] ?? operation;
}

/**
 * Extract file frames from frames array.
 */
function getFileFrames(frames: LiveStreamEvent['frames']): FileFrame[] {
  if (!Array.isArray(frames) || frames.length === 0) {
    return [];
  }
  return frames.filter((frame): frame is FileFrame => frame.type === 'file');
}

/**
 * Get the latest annotation for footer display.
 */
function getLatestAnnotation(annotations: ToolAnnotation[] | undefined): ToolAnnotation | null {
  if (!Array.isArray(annotations) || annotations.length === 0) {
    return null;
  }
  return annotations[annotations.length - 1];
}

/**
 * Extract diff statistics (lines added/removed) from diff text.
 */
function extractDiffStats(diffText?: string | null): { added: number; removed: number } | null {
  if (!diffText || typeof diffText !== 'string') {
    return null;
  }
  const lines = diffText.split('\n');
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      added++;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      removed++;
    }
  }
  if (added === 0 && removed === 0) {
    return null;
  }
  return { added, removed };
}

/**
 * Generate a unified diff from before and after content.
 */
function generateUnifiedDiff(
  beforeContent: string,
  afterContent: string,
  filePath: string
): string {
  const beforeLines = beforeContent.split('\n');
  const afterLines = afterContent.split('\n');

  const diffLines: string[] = [];
  diffLines.push(`--- ${filePath}`);
  diffLines.push(`+++ ${filePath}`);

  let beforeIndex = 0;
  let afterIndex = 0;

  while (beforeIndex < beforeLines.length || afterIndex < afterLines.length) {
    // Find next difference
    const contextStart = beforeIndex;
    while (
      beforeIndex < beforeLines.length &&
      afterIndex < afterLines.length &&
      beforeLines[beforeIndex] === afterLines[afterIndex]
    ) {
      beforeIndex++;
      afterIndex++;
    }

    // If we found a difference, output it
    if (beforeIndex < beforeLines.length || afterIndex < afterLines.length) {
      const contextBefore = Math.max(0, beforeIndex - 3);

      // Calculate the range
      const beforeStart = contextBefore + 1;
      const beforeCount = Math.min(
        beforeLines.length - contextBefore,
        beforeIndex - contextBefore + 10
      );
      const afterStart = contextBefore + 1;
      const afterCount = Math.min(
        afterLines.length - contextBefore,
        afterIndex - contextBefore + 10
      );

      diffLines.push(`@@ -${beforeStart},${beforeCount} +${afterStart},${afterCount} @@`);

      // Add context before
      for (let i = contextBefore; i < beforeIndex && i < beforeLines.length; i++) {
        diffLines.push(` ${beforeLines[i]}`);
      }

      // Add removed lines
      let removedCount = 0;
      while (
        beforeIndex < beforeLines.length &&
        (afterIndex >= afterLines.length || beforeLines[beforeIndex] !== afterLines[afterIndex]) &&
        removedCount < 100
      ) {
        diffLines.push(`-${beforeLines[beforeIndex]}`);
        beforeIndex++;
        removedCount++;
      }

      // Add added lines
      let addedCount = 0;
      while (
        afterIndex < afterLines.length &&
        (beforeIndex >= beforeLines.length ||
          beforeLines[beforeIndex] !== afterLines[afterIndex]) &&
        addedCount < 100
      ) {
        diffLines.push(`+${afterLines[afterIndex]}`);
        afterIndex++;
        addedCount++;
      }
    }
  }

  return diffLines.join('\n');
}

/**
 * Get color style classes based on file operation type.
 */
function getOperationStyle(operation: FileFrame['operation']): string {
  switch (operation) {
    case 'create':
      return 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30';
    case 'delete':
      return 'bg-rose-500/20 text-rose-300 border border-rose-500/30';
    case 'update':
    case 'replace':
    case 'insert':
    case 'append':
      return 'bg-amber-500/20 text-amber-300 border border-amber-500/30';
    case 'read':
    default:
      return 'bg-slate-700/60 text-slate-300';
  }
}

/**
 * FileLiveStreamWindow - Renders a file stream with code preview and history.
 *
 * Uses:
 * - event.frames (FileFrame[]) for file content and history
 * - event.annotations for footer text (tool reasons)
 * - event.windowId for file path
 * - event.windowName for display name
 */
export const FileLiveStreamWindow = memo(function FileLiveStreamWindow({
  event,
  variant = 'full',
  onClose,
  onMinimize,
  onExpand,
  showControls = true,
  className,
}: FileLiveStreamWindowProps) {
  const { appName, windowId, windowName, frames, annotations, status } = event;

  // windowId is typically the file path for file streams
  const filePath = windowId;

  // Derive display title
  const title = useMemo(
    () => deriveStreamTitle(appName, windowName) || shortenFileDisplayPath(filePath),
    [appName, windowName, filePath]
  );

  // Get all file frames for history navigation
  const fileFrames = useMemo(() => getFileFrames(frames), [frames]);

  // Selected frame index for history navigation (0 = most recent)
  const [selectedFrameIndex, setSelectedFrameIndex] = useState(0);

  // View mode toggle (code vs diff)
  const [viewMode, setViewMode] = useState<ViewMode>('code');

  // Get the currently displayed frame
  const currentFrame = useMemo(() => {
    if (fileFrames.length === 0) {
      return null;
    }
    // Frames are in chronological order, we want most recent first
    const reversedIndex = fileFrames.length - 1 - selectedFrameIndex;
    return fileFrames[Math.max(0, Math.min(reversedIndex, fileFrames.length - 1))] ?? null;
  }, [fileFrames, selectedFrameIndex]);

  // Get latest annotation for footer
  const latestAnnotation = useMemo(() => getLatestAnnotation(annotations), [annotations]);

  // Determine language format for syntax highlighting
  const languageFormat = useMemo(() => inferFormatFromPath(filePath), [filePath]);
  const languageLabel = useMemo(() => formatLanguageLabel(languageFormat), [languageFormat]);

  // Content to display
  const displayContent = currentFrame?.after ?? '';
  const operationLabel = currentFrame ? formatOperationLabel(currentFrame.operation) : null;
  const operationStyle = currentFrame ? getOperationStyle(currentFrame.operation) : null;
  const footerText = currentFrame?.summary ?? latestAnnotation?.toolReason ?? null;

  // Compute diff content (use provided diff or generate from before/after)
  const diffContent = useMemo(() => {
    if (!currentFrame) {
      return null;
    }
    // If diff is provided, use it
    if (currentFrame.diff) {
      return currentFrame.diff;
    }
    // Generate diff from before/after if both are available
    if (currentFrame.before && currentFrame.after) {
      return generateUnifiedDiff(currentFrame.before, currentFrame.after, filePath || 'file');
    }
    return null;
  }, [currentFrame, filePath]);

  // Compute diff stats
  const diffStats = useMemo(() => extractDiffStats(diffContent), [diffContent]);

  // Whether diff view is available
  const hasDiff = Boolean(diffContent);

  // Show history navigation if we have multiple frames
  const hasHistory = fileFrames.length > 1;
  const isPreview = variant === 'preview';

  // Container classes
  const containerClasses = isPreview
    ? `flex min-h-0 flex-col overflow-hidden rounded-xl bg-slate-950/95 border border-slate-800/70 ${className ?? ''}`
    : `flex min-h-0 flex-col overflow-hidden rounded-2xl bg-slate-950/95 border border-slate-800/70 ${className ?? ''}`;

  return (
    <div className={containerClasses}>
      {/* Header */}
      <LiveStreamWindowHeader
        title={title}
        subtitle={isPreview ? undefined : 'File stream'}
        variant={variant}
        status={status}
        showControls={showControls}
        onClose={onClose}
        onMinimize={onMinimize}
        onExpand={onExpand}
        rightContent={
          <div className="flex items-center gap-2">
            {/* Diff stats */}
            {diffStats && !isPreview && (
              <span className="text-[10px] font-mono text-slate-400">
                <span className="text-emerald-400">+{diffStats.added}</span>{' '}
                <span className="text-rose-400">-{diffStats.removed}</span>
              </span>
            )}
            {/* View mode toggle (full variant only) */}
            {hasDiff && !isPreview && (
              <div className="flex rounded-md border border-slate-700/70 bg-slate-900/70 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setViewMode('code')}
                  className={`px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.15em] transition-colors ${
                    viewMode === 'code'
                      ? 'bg-slate-700/80 text-slate-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Code
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('diff')}
                  className={`px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.15em] transition-colors ${
                    viewMode === 'diff'
                      ? 'bg-slate-700/80 text-slate-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Diff
                </button>
              </div>
            )}
            {/* Language badge */}
            <span className="rounded-full border border-slate-700/70 bg-slate-900/70 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.2em] text-slate-300">
              {languageLabel}
            </span>
          </div>
        }
      />

      {/* History navigation bar (full variant only) */}
      {hasHistory && !isPreview && (
        <div className="flex items-center justify-between border-b border-slate-800/50 bg-slate-900/40 px-4 py-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                setSelectedFrameIndex(Math.min(selectedFrameIndex + 1, fileFrames.length - 1))
              }
              disabled={selectedFrameIndex >= fileFrames.length - 1}
              className="rounded px-2 py-1 text-[11px] text-slate-400 hover:bg-slate-800/50 hover:text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed"
              title="Previous version"
            >
              ← Older
            </button>
            <span className="text-[11px] text-slate-500">
              {selectedFrameIndex + 1} / {fileFrames.length}
            </span>
            <button
              type="button"
              onClick={() => setSelectedFrameIndex(Math.max(selectedFrameIndex - 1, 0))}
              disabled={selectedFrameIndex <= 0}
              className="rounded px-2 py-1 text-[11px] text-slate-400 hover:bg-slate-800/50 hover:text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed"
              title="Next version"
            >
              Newer →
            </button>
          </div>
          {operationLabel && operationStyle && (
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${operationStyle}`}>
              {operationLabel}
            </span>
          )}
        </div>
      )}

      {/* File content */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {viewMode === 'diff' && diffContent ? (
          // Diff view
          <CodePreview
            value={diffContent}
            language="diff"
            className="h-full"
            scrollable
            textSize={isPreview ? 'xxs' : 'xs'}
            showLineNumbers={!isPreview}
          />
        ) : displayContent ? (
          // Code view
          <CodePreview
            value={displayContent}
            language={languageFormat ?? undefined}
            className="h-full"
            scrollable
            textSize={isPreview ? 'xxs' : 'xs'}
            showLineNumbers={!isPreview}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-slate-500 text-sm">
            No file content available
          </div>
        )}
      </div>

      {/* Footer with summary/annotation */}
      {footerText && <LiveStreamWindowFooter text={footerText} variant={variant} />}
    </div>
  );
});
