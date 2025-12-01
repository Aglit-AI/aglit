import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

import { FileLiveStreamWindow } from './FileLiveStreamWindow';
import { type LiveStreamWindowVariant } from './LiveStreamWindowHeader';
import { TerminalLiveStreamWindow } from './TerminalLiveStreamWindow';
import { VisualLiveStreamWindow } from './VisualLiveStreamWindow';
import type { LiveStreamWindowBaseProps } from './live-stream-props';

export type { LiveStreamWindowVariant };

/**
 * Props for the main LiveStreamWindow discriminator component.
 * Extends base props with optional callbacks for stream-specific interactions.
 */
export interface LiveStreamWindowProps extends LiveStreamWindowBaseProps {
  /** Callback for terminal input (passed to TerminalLiveStreamWindow) */
  onTerminalInput?: (data: string) => void;
}

/**
 * LiveStreamWindow - A discriminator component that routes to the appropriate
 * stream-type-specific window based on the event's appId.
 *
 * - terminal → TerminalLiveStreamWindow
 * - browser/desktop/app (bundleId) → VisualLiveStreamWindow
 * - file → FileLiveStreamWindow (handles all file types: code, images, PDFs, etc.)
 */
export function LiveStreamWindow({
  event,
  browserProfileId,
  hideUserActionsFromAgent,
  variant = 'full',
  placement,
  onClose,
  onMinimize,
  onExpand,
  showControls = true,
  onTerminalInput,
  className,
}: LiveStreamWindowProps) {
  const { appId } = event;

  // Discriminate by appId
  switch (appId) {
    case WELL_KNOWN_APP_IDS.TERMINAL:
      return (
        <TerminalLiveStreamWindow
          event={event}
          browserProfileId={browserProfileId}
          variant={variant}
          placement={placement}
          onClose={onClose}
          onMinimize={onMinimize}
          onExpand={onExpand}
          showControls={showControls}
          onInput={onTerminalInput}
          className={className}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
        />
      );

    case WELL_KNOWN_APP_IDS.FILE:
      return (
        <FileLiveStreamWindow
          event={event}
          browserProfileId={browserProfileId}
          variant={variant}
          placement={placement}
          onClose={onClose}
          onMinimize={onMinimize}
          onExpand={onExpand}
          showControls={showControls}
          className={className}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
        />
      );

    case WELL_KNOWN_APP_IDS.BROWSER:
    case WELL_KNOWN_APP_IDS.DESKTOP:
    default:
      // browser, desktop, or any native app bundleId → visual stream
      return (
        <VisualLiveStreamWindow
          event={event}
          browserProfileId={browserProfileId}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          variant={variant}
          placement={placement}
          onClose={onClose}
          onMinimize={onMinimize}
          onExpand={onExpand}
          showControls={showControls}
          className={className}
        />
      );
  }
}
