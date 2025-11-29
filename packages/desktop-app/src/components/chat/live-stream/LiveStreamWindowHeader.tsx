import { type MouseEvent, type ReactNode, memo } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { X } from 'lucide-react';

import { LiveStreamDebugButton } from './LiveStreamDebugger';
import { WindowControlButtons } from './WindowControlButtons';
import type { LiveStreamInteractionMode, LiveStreamWindowVariant } from './live-stream-props';

// Re-export for backwards compatibility
export type { LiveStreamWindowVariant };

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
  /** The stream object for debugging (optional, only used in dev mode) */
  stream?: LiveStream;

  // ---- Interaction Mode Toggle ----

  /**
   * Current interaction mode.
   * When provided along with onModeChange, shows the Replay/Interact toggle.
   */
  mode?: LiveStreamInteractionMode;
  /**
   * Callback when user toggles the mode.
   * If not provided, the mode toggle is not shown.
   */
  onModeChange?: (mode: LiveStreamInteractionMode) => void;
  /**
   * Whether interact mode is supported for this stream type.
   * When false, only shows "Replay" without toggle.
   * @default true
   */
  supportsInteract?: boolean;
}

/**
 * Mode toggle button component for Replay/Interact switching.
 */
const ModeToggle = memo(function ModeToggle({
  mode,
  onModeChange,
  supportsInteract,
}: {
  mode: LiveStreamInteractionMode;
  onModeChange: (mode: LiveStreamInteractionMode) => void;
  supportsInteract: boolean;
}) {
  const isReplay = mode === 'replay';

  // If interact mode is not supported, don't show the toggle
  if (!supportsInteract) {
    return null;
  }

  return (
    <div className="flex rounded-md border border-slate-700/70 bg-slate-900/70 overflow-hidden">
      <button
        type="button"
        onClick={() => onModeChange('replay')}
        className={`px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.15em] transition-colors ${
          isReplay ? 'bg-slate-700/80 text-slate-200' : 'text-slate-400 hover:text-slate-200'
        }`}
        title="View frame history"
      >
        Replay
      </button>
      <button
        type="button"
        onClick={() => onModeChange('interact')}
        className={`px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.15em] transition-colors ${
          !isReplay ? 'bg-slate-700/80 text-slate-200' : 'text-slate-400 hover:text-slate-200'
        }`}
        title="Interact with the resource"
      >
        Interact
      </button>
    </div>
  );
});

/**
 * Standardized header for all LiveStreamWindow variants.
 * Includes traffic light controls, title, subtitle, status indicator, and optional mode toggle.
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
  stream,
  mode,
  onModeChange,
  supportsInteract = true,
}: LiveStreamWindowHeaderProps) {
  const isPreview = variant === 'preview';
  const isRunning = status === 'running';
  const isError = status === 'error';

  // Show mode toggle only in full variant when both mode and onModeChange are provided
  const showModeToggle = !isPreview && mode != null && onModeChange != null;

  // Derive default subtitle from status if not provided
  const displaySubtitle =
    subtitle ?? (isRunning ? 'Live preview' : isError ? 'Error' : 'Session ended');

  const handleClose = (e: MouseEvent) => {
    e.stopPropagation();
    onClose?.();
  };

  // Header classes based on variant
  const headerClasses = isPreview
    ? 'flex items-center justify-between border-b border-slate-800/80 bg-slate-900/80 px-3 py-2 shrink-0 rounded-t-xl'
    : 'flex items-start justify-between border-b border-slate-800/70 px-4 py-3 cursor-default select-none rounded-t-2xl';

  return (
    <div className={headerClasses}>
      <div className="flex min-w-0 flex-1 items-center gap-1.5" style={{ maxWidth: '75%' }}>
        {/* Only show traffic light controls for full variant, not preview */}
        {showControls && !isPreview && (
          <WindowControlButtons onClose={onClose} onMinimize={onMinimize} onExpand={onExpand} />
        )}
        {isPreview ? (
          // Preview: single line title (no ml-3 needed since no traffic lights)
          <span className="truncate-start text-xs font-medium uppercase tracking-[0.18em] text-slate-200">
            {title}
          </span>
        ) : (
          // Full: title + subtitle stacked
          <div className="ml-3 min-w-0 flex-1">
            <p
              className="truncate text-left text-xs font-semibold uppercase tracking-[0.18em] text-slate-200"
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
      <div className="flex shrink-0 items-center gap-2">
        {/* Mode toggle (full variant only, when props provided) */}
        {showModeToggle && (
          <ModeToggle
            mode={mode!}
            onModeChange={onModeChange!}
            supportsInteract={supportsInteract}
          />
        )}
        {isRunning && (
          <span
            className={`${isPreview ? 'h-1.5 w-1.5' : 'h-2 w-2'} rounded-full bg-green-500 animate-pulse`}
          />
        )}
        {isError && (
          <span className={`${isPreview ? 'h-1.5 w-1.5' : 'h-2 w-2'} rounded-full bg-red-500`} />
        )}
        {rightContent}
        {/* Debug button (dev only, full variant only) */}
        {!isPreview && stream && <LiveStreamDebugButton stream={stream} />}
        {/* X close button for full variant */}
        {!isPreview && onClose && (
          <button
            type="button"
            onClick={handleClose}
            className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
});
