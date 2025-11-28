import type { LiveStreamEvent } from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

import { FileLiveStreamWindow } from './FileLiveStreamWindow';
import { type LiveStreamWindowVariant } from './LiveStreamWindowHeader';
import { TerminalLiveStreamWindow } from './TerminalLiveStreamWindow';
import { VisualLiveStreamWindow } from './VisualLiveStreamWindow';

export type { LiveStreamWindowVariant };

export interface LiveStreamWindowProps {
  /** The live stream event containing frames, annotations, and metadata */
  event: LiveStreamEvent;
  /** Display variant - 'preview' for dock/compact view, 'full' for expanded window */
  variant?: LiveStreamWindowVariant;
  /** Optional callback when stream window is closed */
  onClose?: () => void;
  /** Optional callback when stream window is minimized */
  onMinimize?: () => void;
  /** Optional callback when stream window is expanded */
  onExpand?: () => void;
  /** Whether to show window control buttons */
  showControls?: boolean;
  /** Whether the stream supports interaction (e.g., terminal input) */
  interactive?: boolean;
  /** Callback for terminal input */
  onTerminalInput?: (data: string) => void;
  /** Additional CSS classes */
  className?: string;
}

/**
 * LiveStreamWindow - A discriminator component that routes to the appropriate
 * stream-type-specific window based on the event's appId.
 *
 * - terminal → TerminalLiveStreamWindow
 * - browser/desktop/app (bundleId) → VisualLiveStreamWindow
 * - file → FileLiveStreamWindow
 */
export function LiveStreamWindow({
  event,
  variant = 'full',
  onClose,
  onMinimize,
  onExpand,
  showControls = true,
  interactive = false,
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
          variant={variant}
          onClose={onClose}
          onMinimize={onMinimize}
          onExpand={onExpand}
          showControls={showControls}
          interactive={interactive}
          onInput={onTerminalInput}
          className={className}
        />
      );

    case WELL_KNOWN_APP_IDS.FILE:
      return (
        <FileLiveStreamWindow
          event={event}
          variant={variant}
          onClose={onClose}
          onMinimize={onMinimize}
          onExpand={onExpand}
          showControls={showControls}
          className={className}
        />
      );

    case WELL_KNOWN_APP_IDS.BROWSER:
    case WELL_KNOWN_APP_IDS.DESKTOP:
    default:
      // browser, desktop, or any native app bundleId → visual stream
      return (
        <VisualLiveStreamWindow
          event={event}
          variant={variant}
          onClose={onClose}
          onMinimize={onMinimize}
          onExpand={onExpand}
          showControls={showControls}
          className={className}
        />
      );
  }
}
