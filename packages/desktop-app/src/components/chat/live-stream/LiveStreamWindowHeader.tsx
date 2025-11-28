import { type ReactNode, memo } from 'react';

import { WindowControlButtons } from './WindowControlButtons';

/** Display variant for the stream window */
export type LiveStreamWindowVariant = 'preview' | 'full';

export interface LiveStreamWindowHeaderProps {
  /** Display title for the stream */
  title: string;
  /** Optional subtitle (e.g., "Live preview", "Session ended") */
  subtitle?: string | null;
  /** Display variant - 'preview' for dock/compact view, 'full' for expanded window */
  variant?: LiveStreamWindowVariant;
  /** Stream status */
  status?: 'running' | 'ended' | 'error';
  /** Whether to show window control buttons */
  showControls?: boolean;
  /** Callback when window is closed */
  onClose?: () => void;
  /** Callback when window is minimized */
  onMinimize?: () => void;
  /** Callback when window is expanded */
  onExpand?: () => void;
  /** Optional additional content to render on the right side */
  rightContent?: ReactNode;
}

/**
 * Standardized header for all LiveStreamWindow variants.
 * Includes traffic light controls, title, subtitle, and status indicator.
 */
export const LiveStreamWindowHeader = memo(function LiveStreamWindowHeader({
  title,
  subtitle,
  variant = 'full',
  status,
  showControls = true,
  onClose,
  onMinimize,
  onExpand,
  rightContent,
}: LiveStreamWindowHeaderProps) {
  const isPreview = variant === 'preview';
  const isRunning = status === 'running';
  const isError = status === 'error';

  // Derive default subtitle from status if not provided
  const displaySubtitle =
    subtitle ?? (isRunning ? 'Live preview' : isError ? 'Error' : 'Session ended');

  // Header classes based on variant
  const headerClasses = isPreview
    ? 'flex items-center justify-between border-b border-slate-800/80 bg-slate-900/80 px-3 py-2 shrink-0 rounded-t-xl'
    : 'flex items-start justify-between border-b border-slate-800/70 px-4 py-3 cursor-default select-none rounded-t-2xl';

  return (
    <div className={headerClasses}>
      <div className="flex items-center gap-1.5">
        {showControls && (
          <WindowControlButtons onClose={onClose} onMinimize={onMinimize} onExpand={onExpand} />
        )}
        {isPreview ? (
          // Preview: single line title
          <span className="truncate-start ml-3 text-xs font-medium uppercase tracking-[0.18em] text-slate-200">
            {title}
          </span>
        ) : (
          // Full: title + subtitle stacked
          <div className="ml-3 min-w-0">
            <p
              className="truncate-start text-xs font-semibold uppercase tracking-[0.18em] text-slate-200"
              title={title}
            >
              {title}
            </p>
            {displaySubtitle && (
              <p className="text-[10px] uppercase tracking-[0.14em] text-slate-400">
                {displaySubtitle}
              </p>
            )}
          </div>
        )}
      </div>
      <div className="flex items-center gap-2">
        {isRunning && (
          <span
            className={`${isPreview ? 'h-1.5 w-1.5' : 'h-2 w-2'} rounded-full bg-green-500 animate-pulse`}
          />
        )}
        {isError && (
          <span className={`${isPreview ? 'h-1.5 w-1.5' : 'h-2 w-2'} rounded-full bg-red-500`} />
        )}
        {rightContent}
      </div>
    </div>
  );
});
