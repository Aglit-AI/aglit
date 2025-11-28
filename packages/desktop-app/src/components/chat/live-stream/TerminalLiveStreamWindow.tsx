import { memo, useMemo } from 'react';

import type { LiveStreamEvent, TerminalFrame, ToolAnnotation } from '@aglit-ai/types';
import { deriveStreamTitle } from '@aglit-ai/types';

import { LiveStreamWindowFooter, PREVIEW_FOOTER_HEIGHT } from './LiveStreamWindowFooter';
import { LiveStreamWindowHeader, type LiveStreamWindowVariant } from './LiveStreamWindowHeader';
import { TerminalStreamView } from './TerminalStreamView';

export interface TerminalLiveStreamWindowProps {
  /** The live stream event containing terminal frames and annotations */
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
  /** Whether terminal accepts input */
  interactive?: boolean;
  /** Callback for terminal input */
  onInput?: (data: string) => void;
  /** Additional CSS classes */
  className?: string;
}

/**
 * Extract terminal content from frames.
 * Takes the latest TerminalFrame's text content.
 */
function getTerminalContent(frames: LiveStreamEvent['frames']): string {
  if (!Array.isArray(frames) || frames.length === 0) {
    return '';
  }

  // Find the latest terminal frame
  for (let i = frames.length - 1; i >= 0; i--) {
    const frame = frames[i];
    if (frame.type === 'terminal') {
      return (frame as TerminalFrame).text ?? '';
    }
  }

  return '';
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
 * Format footer text from annotation.
 */
function formatFooterText(annotation: ToolAnnotation | null): string | null {
  if (!annotation) {
    return null;
  }

  if (annotation.toolReason) {
    return `Command: ${annotation.toolReason}`;
  }

  if (annotation.action) {
    return annotation.action;
  }

  return null;
}

// Style constants for preview variant
const PREVIEW_HEIGHT = 220;
const PREVIEW_HEADER_HEIGHT = 40;
const PREVIEW_BODY_HEIGHT = PREVIEW_HEIGHT - PREVIEW_HEADER_HEIGHT - PREVIEW_FOOTER_HEIGHT;

/**
 * TerminalLiveStreamWindow - Renders a terminal stream with xterm.js.
 *
 * Uses:
 * - event.frames (TerminalFrame[]) for terminal content
 * - event.annotations for footer text (tool reasons)
 * - event.appName/windowName for title
 *
 * Supports two variants:
 * - 'preview': Compact view for dock display (fixed height, smaller controls)
 * - 'full': Expanded view for full window display (flex layout, larger controls)
 */
export const TerminalLiveStreamWindow = memo(function TerminalLiveStreamWindow({
  event,
  variant = 'full',
  onClose,
  onMinimize,
  onExpand,
  showControls = true,
  interactive = false,
  onInput,
  className,
}: TerminalLiveStreamWindowProps) {
  const { streamId, appName, windowName, frames, annotations, status } = event;

  const isPreview = variant === 'preview';

  // Derive display title
  const title = useMemo(() => deriveStreamTitle(appName, windowName), [appName, windowName]);

  // Get terminal content from latest frame
  const terminalContent = useMemo(() => getTerminalContent(frames), [frames]);

  // Get latest annotation for footer
  const latestAnnotation = useMemo(() => getLatestAnnotation(annotations), [annotations]);
  const footerText = useMemo(() => formatFooterText(latestAnnotation), [latestAnnotation]);

  const isRunning = status === 'running';

  // Container classes based on variant
  const containerClasses = isPreview
    ? 'relative rounded-xl border border-slate-800/70 bg-slate-950/85 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl overflow-hidden flex flex-col'
    : 'flex min-h-0 flex-col overflow-hidden rounded-2xl bg-slate-950/95 border border-slate-800/70';

  return (
    <div
      className={`${containerClasses} ${className ?? ''}`}
      style={
        isPreview ? { height: `${PREVIEW_HEIGHT}px`, minHeight: `${PREVIEW_HEIGHT}px` } : undefined
      }
    >
      {/* Header */}
      <LiveStreamWindowHeader
        title={title}
        variant={variant}
        status={status}
        showControls={showControls}
        onClose={onClose}
        onMinimize={onMinimize}
        onExpand={onExpand}
      />

      {/* Terminal body */}
      <div
        className={`${isPreview ? '' : 'flex-1 min-h-0'} bg-[#181a1e]`}
        style={isPreview ? { height: `${PREVIEW_BODY_HEIGHT}px` } : undefined}
      >
        <TerminalStreamView
          content={terminalContent}
          className="h-full w-full"
          variant={isPreview ? 'compact' : 'full'}
          showHeader={false}
          interactive={interactive && !isPreview}
          onInput={onInput}
          streamId={streamId}
          autoScroll={isRunning}
        />
      </div>

      {/* Footer with annotation */}
      <LiveStreamWindowFooter text={footerText} variant={variant} />
    </div>
  );
});
