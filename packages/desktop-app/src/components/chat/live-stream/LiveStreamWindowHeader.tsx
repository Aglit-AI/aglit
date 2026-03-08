import { useTypedTranslation } from '@/i18n';

import { type ReactNode, memo } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { ExternalLink, Focus, Settings, X } from 'lucide-react';

import { LiveStreamDebugButton } from './LiveStreamDebugger';
import type { LiveStreamWindowVariant } from './live-stream-props';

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
  /** Display variant - 'preview' for dock/compact view, 'full' for expanded window */
  variant?: LiveStreamWindowVariant;
  /** Stream status */
  status?: 'running' | 'ended' | 'error';
  /** Whether to show window control buttons */
  showControls?: boolean;
  /** Callback when window is closed */
  onClose?: () => void;
  /** Callback when settings is clicked */
  onSettings?: () => void;
  /** Optional additional content to render on the right side */
  rightContent?: ReactNode;
  /** The stream object for debugging (optional, only used in dev mode) */
  stream?: LiveStream;
  /** Callback when focus button is clicked (for visual streams - brings window to foreground) */
  onFocus?: () => void;
  /** Callback when open button is clicked (for file streams - opens file in editor) */
  onOpenInEditor?: () => void;
}

/**
 * Simplified header for LiveStreamWindow variants.
 * Shows app name with window title below, status indicator, and control buttons.
 */
export const LiveStreamWindowHeader = memo(function LiveStreamWindowHeader({
  title,
  appId,
  appIcon,
  windowTitle,
  variant = 'full',
  status,
  showControls = true,
  onClose,
  onSettings,
  rightContent,
  stream,
  browserProfileId,
  onFocus,
  onOpenInEditor,
}: LiveStreamWindowHeaderProps) {
  const { t } = useTypedTranslation();
  const isPreview = variant === 'preview';
  const isRunning = status === 'running';
  const isError = status === 'error';

  // Parse title into appId and windowTitle if not explicitly provided
  // Expected format: "AppId: WindowTitle" or just "Title"
  const parsedAppId = appId ?? (title.includes(': ') ? title.split(': ')[0] : null);
  const parsedWindowTitle =
    windowTitle ?? (title.includes(': ') ? title.split(': ').slice(1).join(': ') : title);

  // Use appIcon from props, or try to get it from stream
  const displayIcon = appIcon ?? stream?.appIcon;

  // Header classes based on variant
  const headerClasses = isPreview
    ? 'flex items-center justify-between border-b border-slate-800/80 bg-slate-900/80 px-2 py-1 shrink-0'
    : 'flex items-center justify-between border-b border-slate-700/85 bg-[linear-gradient(180deg,rgba(15,23,42,0.78),rgba(2,6,23,0.92))] px-4 py-3 cursor-default select-none backdrop-blur-xl';

  return (
    <div className={headerClasses}>
      {/* Left side: icon + app name / window title */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {displayIcon && (
          <img
            src={displayIcon}
            alt=""
            className={`${isPreview ? 'h-4 w-4' : 'h-5 w-5'} shrink-0 object-contain`}
          />
        )}
        <div className="flex flex-col min-w-0">
          <span
            className={`${isPreview ? 'text-[10px]' : 'text-xs'} font-medium text-slate-200 truncate`}
          >
            {parsedAppId || parsedWindowTitle}
          </span>
          {parsedAppId && parsedWindowTitle && parsedAppId !== parsedWindowTitle && (
            <span className={`${isPreview ? 'text-[9px]' : 'text-[10px]'} text-slate-400 truncate`}>
              {parsedWindowTitle}
            </span>
          )}
        </div>
        {!isPreview && stream && (
          <span className="shrink-0 ml-1">
            <LiveStreamDebugButton stream={stream} browserProfileId={browserProfileId} />
          </span>
        )}
      </div>

      {/* Right side: status indicator + controls */}
      <div className="flex shrink-0 items-center gap-1">
        {isRunning && (
          <span
            className={`${isPreview ? 'h-1.5 w-1.5' : 'h-2 w-2'} rounded-full bg-green-500 animate-pulse`}
          />
        )}
        {isError && (
          <span className={`${isPreview ? 'h-1.5 w-1.5' : 'h-2 w-2'} rounded-full bg-red-500`} />
        )}
        {rightContent}
        {showControls && onFocus && (
          <button
            onClick={onFocus}
            className="rounded-full border border-slate-700/80 bg-slate-900/85 p-1.5 text-slate-300 transition hover:border-slate-500 hover:text-white"
            title={t('liveStream.windowHeader.focusWindow')}
          >
            <Focus className={isPreview ? 'h-3 w-3' : 'h-4 w-4'} />
          </button>
        )}
        {showControls && onOpenInEditor && (
          <button
            onClick={onOpenInEditor}
            className="rounded-full border border-slate-700/80 bg-slate-900/85 p-1.5 text-slate-300 transition hover:border-slate-500 hover:text-white"
            title={t('liveStream.windowHeader.openInEditor')}
          >
            <ExternalLink className={isPreview ? 'h-3 w-3' : 'h-4 w-4'} />
          </button>
        )}
        {showControls && onSettings && (
          <button
            onClick={onSettings}
            className="rounded-full border border-slate-700/80 bg-slate-900/85 p-1.5 text-slate-300 transition hover:border-slate-500 hover:text-white"
            title={t('liveStream.windowHeader.settings')}
          >
            <Settings className={isPreview ? 'h-3 w-3' : 'h-4 w-4'} />
          </button>
        )}
        {showControls && onClose && (
          <button
            onClick={onClose}
            className="rounded-full border border-slate-700/80 bg-slate-900/85 p-1.5 text-slate-300 transition hover:border-slate-500 hover:text-white"
            title={t('liveStream.windowHeader.close')}
          >
            <X className={isPreview ? 'h-3 w-3' : 'h-4 w-4'} />
          </button>
        )}
      </div>
    </div>
  );
});
