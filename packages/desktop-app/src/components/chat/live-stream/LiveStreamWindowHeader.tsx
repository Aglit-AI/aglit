import { type ReactNode, memo } from 'react';

import type { LiveStream } from '@aglit-ai/types';

import { LiveStreamDebugButton } from './LiveStreamDebugger';
import type { LiveStreamInteractionMode, LiveStreamWindowVariant } from './live-stream-props';

// Re-export for backwards compatibility
export type { LiveStreamWindowVariant };

export interface LiveStreamWindowHeaderProps {
  /** Display title for the stream (can be "AppId: WindowTitle" format or just a title) */
  title: string;
  /** Browser profile ID associated with the stream (if applicable) */
  browserProfileId?: string;
  /** Optional app identifier (e.g., "Terminal", "Browser") - never truncated */
  appId?: string | null;
  /** Optional app icon as base64 data URL */
  appIcon?: string | null;
  /** Optional window title (e.g., path or page title) - truncated from left */
  windowTitle?: string | null;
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
  const interactDisabled = !supportsInteract;
  const interactTitle = interactDisabled
    ? 'Interact mode requires an active session context'
    : 'Interact with the resource';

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
        disabled={interactDisabled}
        onClick={() => {
          if (interactDisabled) return;
          onModeChange('interact');
        }}
        className={`px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.15em] transition-colors ${
          !isReplay
            ? 'bg-slate-700/80 text-slate-200'
            : interactDisabled
              ? 'text-slate-500 cursor-not-allowed'
              : 'text-slate-400 hover:text-slate-200'
        }`}
        title={interactTitle}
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
  appId,
  appIcon,
  windowTitle,
  subtitle,
  variant = 'full',
  status,
  showControls: _showControls = true,
  onClose: _onClose,
  onMinimize: _onMinimize,
  onExpand: _onExpand,
  rightContent,
  stream,
  browserProfileId,
  mode,
  onModeChange,
  supportsInteract = true,
}: LiveStreamWindowHeaderProps) {
  const isPreview = variant === 'preview';
  const isRunning = status === 'running';
  const isError = status === 'error';

  // Parse title into appId and windowTitle if not explicitly provided
  // Expected format: "AppId: WindowTitle" or just "Title"
  const parsedAppId = appId ?? (title.includes(': ') ? title.split(': ')[0] : null);
  const parsedWindowTitle =
    windowTitle ?? (title.includes(': ') ? title.split(': ').slice(1).join(': ') : title);

  // Show mode toggle only in full variant when both mode and onModeChange are provided
  const showModeToggle = !isPreview && mode != null && onModeChange != null;

  // In interact mode, always show as "live" regardless of actual status
  const isInteractMode = mode === 'interact';
  const showAsLive = isRunning || isInteractMode;

  // Derive default subtitle from status if not provided
  // In interact mode, always show "Live Stream" to indicate active interaction
  const displaySubtitle =
    subtitle ??
    (isInteractMode
      ? 'Live Stream'
      : isRunning
        ? 'Live preview'
        : isError
          ? 'Error'
          : 'Session ended');

  // Header classes based on variant
  // Preview uses semi-transparent bg for glass effect with backdrop-blur
  // Full uses opaque bg since there's no backdrop-blur
  // No rounded corners needed - container's overflow-hidden handles clipping
  const headerClasses = isPreview
    ? 'flex items-center justify-between border-b border-slate-800/80 bg-slate-900/80 px-3 py-1.5 shrink-0'
    : 'flex flex-col border-b border-slate-800/70 bg-slate-900 px-4 py-2 cursor-default select-none';

  // Use appIcon from props, or try to get it from stream
  const displayIcon = appIcon ?? stream?.appIcon;

  return (
    <div className={headerClasses}>
      {isPreview ? (
        // Preview: single row layout
        <>
          <div className="flex min-w-0 flex-1 items-center gap-1.5" style={{ maxWidth: '85%' }}>
            {displayIcon && (
              <img src={displayIcon} alt="" className="h-4 w-4 shrink-0 object-contain" />
            )}
            <span className="flex items-center gap-1 min-w-0 text-xs font-medium uppercase tracking-[0.18em] text-slate-200">
              {parsedAppId && (
                <>
                  <span className="shrink-0">{parsedAppId}</span>
                  <span className="shrink-0 text-slate-400">:</span>
                </>
              )}
              <span className="truncate-start min-w-0">{parsedWindowTitle}</span>
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {showAsLive && <span className="h-1.5 w-1.5 rounded-full bg-green-500 animate-pulse" />}
            {isError && !isInteractMode && <span className="h-1.5 w-1.5 rounded-full bg-red-500" />}
            {rightContent}
          </div>
        </>
      ) : (
        // Full: two row layout - title row then subtitle row
        <>
          {/* Title row */}
          <div className="flex items-center justify-between w-full">
            <p
              className="flex items-center gap-1.5 text-left text-xs font-semibold uppercase tracking-[0.18em] text-slate-200 min-w-0"
              title={title}
            >
              {displayIcon && (
                <img src={displayIcon} alt="" className="h-5 w-5 shrink-0 object-contain" />
              )}
              {parsedAppId && (
                <>
                  <span className="shrink-0">{parsedAppId}</span>
                  <span className="shrink-0 text-slate-400">:</span>
                </>
              )}
              <span className="truncate-start min-w-0">{parsedWindowTitle}</span>
              {stream && (
                <span className="shrink-0">
                  <LiveStreamDebugButton stream={stream} browserProfileId={browserProfileId} />
                </span>
              )}
            </p>
            <div className="flex shrink-0 items-center gap-2">
              {showAsLive && <span className="h-2 w-2 rounded-full bg-green-500 animate-pulse" />}
              {isError && !isInteractMode && <span className="h-2 w-2 rounded-full bg-red-500" />}
              {rightContent}
            </div>
          </div>
          {/* Subtitle row */}
          {(displaySubtitle || showModeToggle) && (
            <div className="flex items-center justify-between w-full">
              {displaySubtitle && (
                <p className="text-[10px] uppercase tracking-[0.14em] text-slate-400">
                  {displaySubtitle}
                </p>
              )}
              {showModeToggle && (
                <ModeToggle
                  mode={mode!}
                  onModeChange={onModeChange!}
                  supportsInteract={supportsInteract}
                />
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
});
