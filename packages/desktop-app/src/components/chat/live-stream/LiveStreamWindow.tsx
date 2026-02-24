import { memo } from 'react';

import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

import { SKETCH_APP_ID } from '../sketch/sketchConstants';
import { ChatLiveStreamWindow } from './ChatLiveStreamWindow';
import { FileLiveStreamWindow } from './FileLiveStreamWindow';
import { type LiveStreamWindowVariant } from './LiveStreamWindowHeader';
import { MusicLiveStreamWindow } from './MusicLiveStreamWindow';
import { SketchLiveStreamWindow } from './SketchLiveStreamWindow';
import { TerminalLiveStreamWindow } from './TerminalLiveStreamWindow';
import { VisualLiveStreamWindow } from './VisualLiveStreamWindow';
import type { LiveStreamWindowBaseProps, StartFrameSpec } from './live-stream-props';

export type { LiveStreamWindowVariant, StartFrameSpec };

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
 * - chat → ChatLiveStreamWindow
 * - browser/desktop/app (appId) → VisualLiveStreamWindow
 * - file → FileLiveStreamWindow (handles all file types: code, images, PDFs, etc.)
 */
export const LiveStreamWindow = memo(function LiveStreamWindow({
  event,
  attachmentSessionId,
  fitPreviewToContent = false,
  browserProfileId,
  hideUserActionsFromAgent,
  variant = 'full',
  onClose,
  showControls = true,
  onTerminalInput,
  className,
  startFrame,
  zIndex,
  compact,
  borderless,
  onOpenStream,
  availableVisualStreams,
}: LiveStreamWindowProps) {
  const { appId } = event;

  // Discriminate by appId
  switch (appId) {
    case WELL_KNOWN_APP_IDS.TERMINAL:
      return (
        <TerminalLiveStreamWindow
          event={event}
          fitPreviewToContent={fitPreviewToContent}
          browserProfileId={browserProfileId}
          variant={variant}
          onClose={onClose}
          showControls={showControls}
          onInput={onTerminalInput}
          className={className}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          startFrame={startFrame}
          zIndex={zIndex}
          compact={compact}
          borderless={borderless}
          onOpenStream={onOpenStream}
          availableVisualStreams={availableVisualStreams}
        />
      );

    case WELL_KNOWN_APP_IDS.CHAT:
      return (
        <ChatLiveStreamWindow
          event={event}
          fitPreviewToContent={fitPreviewToContent}
          browserProfileId={browserProfileId}
          variant={variant}
          onClose={onClose}
          showControls={showControls}
          className={className}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          startFrame={startFrame}
          zIndex={zIndex}
          compact={compact}
          borderless={borderless}
          onOpenStream={onOpenStream}
          availableVisualStreams={availableVisualStreams}
        />
      );

    case WELL_KNOWN_APP_IDS.FILE:
      return (
        <FileLiveStreamWindow
          event={event}
          fitPreviewToContent={fitPreviewToContent}
          browserProfileId={browserProfileId}
          variant={variant}
          onClose={onClose}
          showControls={showControls}
          className={className}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          startFrame={startFrame}
          zIndex={zIndex}
          compact={compact}
          borderless={borderless}
          onOpenStream={onOpenStream}
          availableVisualStreams={availableVisualStreams}
        />
      );

    case WELL_KNOWN_APP_IDS.MUSIC:
      return (
        <MusicLiveStreamWindow
          event={event}
          attachmentSessionId={attachmentSessionId}
          fitPreviewToContent={fitPreviewToContent}
          browserProfileId={browserProfileId}
          variant={variant}
          onClose={onClose}
          showControls={showControls}
          className={className}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          startFrame={startFrame}
          zIndex={zIndex}
          compact={compact}
          borderless={borderless}
          onOpenStream={onOpenStream}
          availableVisualStreams={availableVisualStreams}
        />
      );

    case SKETCH_APP_ID:
      return (
        <SketchLiveStreamWindow
          event={event}
          attachmentSessionId={attachmentSessionId}
          fitPreviewToContent={fitPreviewToContent}
          browserProfileId={browserProfileId}
          variant={variant}
          onClose={onClose}
          showControls={showControls}
          className={className}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          startFrame={startFrame}
          zIndex={zIndex}
          compact={compact}
          borderless={borderless}
        />
      );

    case WELL_KNOWN_APP_IDS.DESKTOP:
    default:
      // desktop, or any app appId (including browsers) → visual stream
      return (
        <VisualLiveStreamWindow
          event={event}
          fitPreviewToContent={fitPreviewToContent}
          browserProfileId={browserProfileId}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          variant={variant}
          onClose={onClose}
          showControls={showControls}
          className={className}
          startFrame={startFrame}
          zIndex={zIndex}
          compact={compact}
          borderless={borderless}
          onOpenStream={onOpenStream}
          availableVisualStreams={availableVisualStreams}
        />
      );
  }
});
