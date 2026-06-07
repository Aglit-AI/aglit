import { useTypedTranslation } from '@/i18n';

import { type CSSProperties, type ReactNode, memo } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import {
  Apple,
  ExternalLink,
  Focus,
  Monitor,
  PanelBottom,
  PanelBottomClose,
  Settings,
  X,
} from 'lucide-react';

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
  /** Callback when back is clicked in mobile/public surfaces */
  onBack?: () => void;
  /** Whether the audit frame strip is currently visible */
  framesVisible?: boolean;
  /** Callback when the audit frame strip visibility is toggled */
  onToggleFramesVisible?: () => void;
  /** Use a transparent overlay treatment for mobile remote surfaces */
  transparent?: boolean;
  /** Hide stream title text for compact mobile remote surfaces */
  hideTitleText?: boolean;
  /** Use tighter spacing and a single title line for constrained surfaces. */
  dense?: boolean;
}

const WindowsPlatformIcon = ({ className }: { className?: string }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="currentColor"
    className={className}
    aria-hidden="true"
  >
    <rect x="2" y="3" width="9" height="8" rx="0.75" />
    <rect x="13" y="3" width="9" height="8" rx="0.75" />
    <rect x="2" y="13" width="9" height="8" rx="0.75" />
    <rect x="13" y="13" width="9" height="8" rx="0.75" />
  </svg>
);

/**
 * Simplified header for LiveStreamWindow variants.
 * Shows app name with window title below and window controls.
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
  onBack,
  framesVisible = true,
  onToggleFramesVisible,
  transparent = false,
  hideTitleText = false,
  dense = false,
}: LiveStreamWindowHeaderProps) {
  const { t } = useTypedTranslation();
  const isPreview = variant === 'preview';
  const isError = status === 'error';
  const noDragStyle = { WebkitAppRegion: 'no-drag' } as CSSProperties;

  // Parse title into appId and windowTitle if not explicitly provided
  // Expected format: "AppId: WindowTitle" or just "Title"
  const parsedAppId = appId ?? (title.includes(': ') ? title.split(': ')[0] : null);
  const parsedWindowTitle =
    windowTitle ?? (title.includes(': ') ? title.split(': ').slice(1).join(': ') : title);

  const isDesktopStream = stream?.appId === 'desktop';
  const displayIcon = !isDesktopStream ? (appIcon ?? stream?.appIcon) : null;
  const desktopPlatform = stream?.desktopPlatform?.toLowerCase?.() ?? null;
  const iconSizeClass = isPreview ? 'h-4 w-4' : 'h-[18px] w-[18px]';
  const fullHeaderPaddingClass = dense ? 'px-2 py-1.5' : 'px-3 py-2';
  const desktopPlatformIcon = isDesktopStream ? (
    desktopPlatform === 'darwin' ? (
      <Apple className={`${iconSizeClass} shrink-0 text-slate-200`} />
    ) : desktopPlatform === 'win32' ? (
      <WindowsPlatformIcon className={`${iconSizeClass} shrink-0 text-slate-200`} />
    ) : (
      <Monitor className={`${iconSizeClass} shrink-0 text-slate-200`} />
    )
  ) : null;

  // Header classes based on variant
  const headerClasses = isPreview
    ? 'stream-window-header-theme flex items-center justify-between px-2 py-1 shrink-0'
    : `stream-window-header-theme flex items-center justify-between shrink-0 cursor-default select-none backdrop-blur-xl ${
        transparent
          ? 'border-b-0 bg-transparent px-[max(env(safe-area-inset-left),0.9rem)] py-[max(env(safe-area-inset-top),0.75rem)] pr-[max(env(safe-area-inset-right),0.9rem)]'
          : fullHeaderPaddingClass
      }`;

  return (
    <div className={headerClasses}>
      {/* Left side: icon + app name / window title */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            className="inline-flex shrink-0 items-center justify-center px-2.5 py-1 text-2xl leading-none text-white drop-shadow-[0_1px_2px_rgba(2,6,23,0.72)] transition hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80"
            aria-label={t('chatHeader.goBack')}
            style={noDragStyle}
          >
            ‹
          </button>
        ) : null}
        {desktopPlatformIcon}
        {!desktopPlatformIcon && displayIcon && (
          <img src={displayIcon} alt="" className={`${iconSizeClass} shrink-0 object-contain`} />
        )}
        {!hideTitleText ? (
          <div
            className={
              dense
                ? 'flex min-w-0 flex-1 items-baseline gap-1.5 overflow-x-auto whitespace-nowrap'
                : 'flex min-w-0 flex-col'
            }
          >
            <span
              className={`${isPreview ? 'text-[10px]' : 'text-[11px]'} font-medium text-slate-200 ${
                dense ? 'shrink-0 whitespace-nowrap' : 'min-w-0 truncate'
              }`}
            >
              {parsedAppId || parsedWindowTitle}
            </span>
            {parsedAppId && parsedWindowTitle && parsedAppId !== parsedWindowTitle && (
              <span
                className={`${isPreview ? 'text-[9px]' : 'text-[9px]'} text-slate-400 ${
                  dense ? 'shrink-0 whitespace-nowrap' : 'min-w-0 truncate'
                }`}
              >
                {parsedWindowTitle}
              </span>
            )}
          </div>
        ) : null}
        {!isPreview && stream && (
          <span className="shrink-0 ml-1">
            <LiveStreamDebugButton stream={stream} browserProfileId={browserProfileId} />
          </span>
        )}
      </div>

      {/* Right side: controls */}
      <div className="flex shrink-0 items-center gap-1 pointer-events-auto" style={noDragStyle}>
        {isError && (
          <span
            className={`${isPreview ? 'h-1.5 w-1.5' : 'h-1.5 w-1.5'} rounded-full bg-red-500`}
          />
        )}
        {rightContent}
        {showControls && onToggleFramesVisible && (
          <button
            type="button"
            onClick={onToggleFramesVisible}
            className="stream-window-icon-button-plain rounded-full p-1"
            style={noDragStyle}
            title={
              framesVisible
                ? t('liveStream.windowHeader.hideFrames')
                : t('liveStream.windowHeader.showFrames')
            }
            aria-pressed={framesVisible}
            aria-label={
              framesVisible
                ? t('liveStream.windowHeader.hideFrames')
                : t('liveStream.windowHeader.showFrames')
            }
          >
            {framesVisible ? (
              <PanelBottom className={isPreview ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
            ) : (
              <PanelBottomClose className={isPreview ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
            )}
          </button>
        )}
        {showControls && onFocus && (
          <button
            type="button"
            onClick={onFocus}
            className="stream-window-icon-button-plain rounded-full p-1"
            style={noDragStyle}
            title={t('liveStream.windowHeader.focusWindow')}
          >
            <Focus className={isPreview ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
          </button>
        )}
        {showControls && onOpenInEditor && (
          <button
            type="button"
            onClick={onOpenInEditor}
            className="stream-window-control-button rounded-full p-1"
            style={noDragStyle}
            title={t('liveStream.windowHeader.openInEditor')}
          >
            <ExternalLink className={isPreview ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
          </button>
        )}
        {showControls && onSettings && (
          <button
            type="button"
            onClick={onSettings}
            className="stream-window-control-button rounded-full p-1"
            style={noDragStyle}
            title={t('liveStream.windowHeader.settings')}
          >
            <Settings className={isPreview ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
          </button>
        )}
        {showControls && onClose && (
          <button
            type="button"
            onClick={onClose}
            className="stream-window-icon-button-plain rounded-full p-1"
            style={noDragStyle}
            title={t('liveStream.windowHeader.close')}
          >
            <X className={isPreview ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
          </button>
        )}
      </div>
    </div>
  );
});
