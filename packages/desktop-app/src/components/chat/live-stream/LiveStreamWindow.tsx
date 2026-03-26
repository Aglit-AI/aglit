import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

import {
  findBestMatchingLiveStreamAcrossSessions,
  useLiveStreamStore,
} from '../../../stores/liveStreamStore';
import { SKETCH_APP_ID } from '../sketch/sketchConstants';
import { FileLiveStreamWindow } from './FileLiveStreamWindow';
import { type LiveStreamWindowVariant } from './LiveStreamWindowHeader';
import { MusicLiveStreamWindow } from './MusicLiveStreamWindow';
import { SketchLiveStreamWindow } from './SketchLiveStreamWindow';
import { TerminalLiveStreamWindow } from './TerminalLiveStreamWindow';
import { VisualLiveStreamWindow } from './VisualLiveStreamWindow';
import { WebRTCLiveStreamWindow } from './WebRTCLiveStreamWindow';
import type { LiveStreamWindowBaseProps, StartFrameSpec } from './live-stream-props';
import { getVisualStreamType } from './useVisualStreamInteraction';
import { shouldUseDedicatedWebRtcVisualStream } from './visualStreamIdentity';
import { getWebRtcLiveStreamKey, requestWebRtcRetryForStream } from './webRtcLiveStreamState';

export type { LiveStreamWindowVariant, StartFrameSpec };

const autoRequestedWebRtcStreamKeys = new Set<string>();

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
  onChangeStartFrame,
  zIndex,
  compact,
  borderless,
  onOpenStream,
  availableVisualStreams,
}: LiveStreamWindowProps) {
  const { appId } = event;
  const visualStreamType = getVisualStreamType(appId);
  const latestVisualFrameTimestamp = useMemo(() => {
    const frames = event.frames;
    if (!frames || frames.length === 0) {
      return null;
    }
    let latestTimestamp: number | null = null;
    for (const frame of frames) {
      if (frame.type !== 'visual') {
        continue;
      }
      if (latestTimestamp === null || frame.timestamp > latestTimestamp) {
        latestTimestamp = frame.timestamp;
      }
    }
    return latestTimestamp;
  }, [event.frames]);
  const defaultStartFrame =
    startFrame ??
    (variant === 'full' &&
    event.status !== 'running' &&
    (visualStreamType === 'desktop' || visualStreamType === 'app' || visualStreamType === 'browser')
      ? latestVisualFrameTimestamp
      : null);
  const [selectedStartFrame, setSelectedStartFrame] = useState<StartFrameSpec | null>(
    defaultStartFrame
  );
  const liveTargetEvent = useLiveStreamStore(
    useCallback(
      state =>
        findBestMatchingLiveStreamAcrossSessions(state.streams, {
          sessionId: event.sessionId,
          streamId: event.streamId,
          appId: event.appId,
          windowId: event.windowId,
          tabId: event.tabId,
        }),
      [event.appId, event.sessionId, event.streamId, event.windowId, event.tabId]
    )
  );
  const effectiveLiveEvent = liveTargetEvent ?? event;
  const webRtcStreamKey = getWebRtcLiveStreamKey(
    effectiveLiveEvent.sessionId ?? event.sessionId,
    effectiveLiveEvent.streamId ?? event.streamId
  );
  const eligibleForDedicatedWebRtcViewer = shouldUseDedicatedWebRtcVisualStream({
    appId: event.appId,
    variant,
    status: event.status,
    sessionId: event.sessionId,
    streamId: event.streamId,
    streamType: visualStreamType,
    windowId: event.windowId,
  });
  const shouldAutoRequestWebRtc = useCallback((): boolean => {
    if (!eligibleForDedicatedWebRtcViewer || variant !== 'full') {
      return false;
    }
    if (typeof window === 'undefined') {
      return false;
    }
    const chatMode = (window as any).__CHAT_MODE__;
    const pathname = window.location.pathname ?? '';
    const isPublicRemoteContext =
      chatMode === 'public' ||
      pathname === '/remote-access/public' ||
      pathname.startsWith('/remote-access/public/');
    return isPublicRemoteContext && window.innerWidth >= 1024;
  }, [eligibleForDedicatedWebRtcViewer, variant]);
  const [webRtcRequested, setWebRtcRequested] = useState(() => shouldAutoRequestWebRtc());

  useEffect(() => {
    setSelectedStartFrame(defaultStartFrame);
  }, [defaultStartFrame, event.streamId]);

  useEffect(() => {
    const shouldAutoRequest = shouldAutoRequestWebRtc();
    if (
      shouldAutoRequest &&
      webRtcStreamKey &&
      !autoRequestedWebRtcStreamKeys.has(webRtcStreamKey)
    ) {
      autoRequestedWebRtcStreamKeys.add(webRtcStreamKey);
      requestWebRtcRetryForStream(webRtcStreamKey);
      setSelectedStartFrame(null);
    }
    setWebRtcRequested(shouldAutoRequest);
  }, [event.streamId, shouldAutoRequestWebRtc, webRtcStreamKey]);

  const handleChangeStartFrame = useCallback(
    (nextStartFrame: StartFrameSpec | null) => {
      if (nextStartFrame == null && eligibleForDedicatedWebRtcViewer) {
        requestWebRtcRetryForStream(webRtcStreamKey);
        setWebRtcRequested(true);
      } else if (nextStartFrame != null) {
        setWebRtcRequested(false);
      }
      setSelectedStartFrame(nextStartFrame);
      onChangeStartFrame?.(nextStartFrame);
    },
    [eligibleForDedicatedWebRtcViewer, onChangeStartFrame, webRtcStreamKey]
  );

  const shouldRenderDedicatedWebRtcViewer =
    eligibleForDedicatedWebRtcViewer && webRtcRequested && selectedStartFrame == null;

  // Discriminate by appId
  switch (appId) {
    case WELL_KNOWN_APP_IDS.TERMINAL:
      return (
        <TerminalLiveStreamWindow
          event={effectiveLiveEvent}
          fitPreviewToContent={fitPreviewToContent}
          browserProfileId={browserProfileId}
          variant={variant}
          onClose={onClose}
          showControls={showControls}
          onInput={onTerminalInput}
          className={className}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          startFrame={selectedStartFrame ?? undefined}
          onChangeStartFrame={handleChangeStartFrame}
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
          event={effectiveLiveEvent}
          fitPreviewToContent={fitPreviewToContent}
          browserProfileId={browserProfileId}
          variant={variant}
          onClose={onClose}
          showControls={showControls}
          className={className}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          startFrame={selectedStartFrame ?? undefined}
          onChangeStartFrame={handleChangeStartFrame}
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
          event={effectiveLiveEvent}
          attachmentSessionId={attachmentSessionId}
          fitPreviewToContent={fitPreviewToContent}
          browserProfileId={browserProfileId}
          variant={variant}
          onClose={onClose}
          showControls={showControls}
          className={className}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          startFrame={selectedStartFrame ?? undefined}
          onChangeStartFrame={handleChangeStartFrame}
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
          event={effectiveLiveEvent}
          attachmentSessionId={attachmentSessionId}
          fitPreviewToContent={fitPreviewToContent}
          browserProfileId={browserProfileId}
          variant={variant}
          onClose={onClose}
          showControls={showControls}
          className={className}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          startFrame={selectedStartFrame ?? undefined}
          onChangeStartFrame={handleChangeStartFrame}
          zIndex={zIndex}
          compact={compact}
          borderless={borderless}
        />
      );

    case WELL_KNOWN_APP_IDS.DESKTOP:
    default:
      return shouldRenderDedicatedWebRtcViewer ? (
        <WebRTCLiveStreamWindow
          event={effectiveLiveEvent}
          fitPreviewToContent={fitPreviewToContent}
          browserProfileId={browserProfileId}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          variant={variant}
          onClose={onClose}
          showControls={showControls}
          className={className}
          startFrame={selectedStartFrame ?? undefined}
          onChangeStartFrame={handleChangeStartFrame}
          zIndex={zIndex}
          compact={compact}
          borderless={borderless}
          onOpenStream={onOpenStream}
          availableVisualStreams={availableVisualStreams}
        />
      ) : (
        <VisualLiveStreamWindow
          event={effectiveLiveEvent}
          fitPreviewToContent={fitPreviewToContent}
          browserProfileId={browserProfileId}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          variant={variant}
          onClose={onClose}
          showControls={showControls}
          className={className}
          startFrame={selectedStartFrame ?? undefined}
          onChangeStartFrame={handleChangeStartFrame}
          zIndex={zIndex}
          compact={compact}
          borderless={borderless}
          onOpenStream={onOpenStream}
          availableVisualStreams={availableVisualStreams}
        />
      );
  }
});
