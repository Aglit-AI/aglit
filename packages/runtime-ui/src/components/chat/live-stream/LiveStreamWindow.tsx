import { memo, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { VmDisplayVisibilityContext } from './VmDisplayVisibilityContext';

import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

import {
  findBestMatchingLiveStreamAcrossSessions,
  useLiveStreamStore,
} from '../../../stores/liveStreamStore';
import { SKETCH_APP_ID } from '../sketch/sketchConstants';
import { type LiveStreamWindowVariant } from './LiveStreamWindowHeader';
import { MusicLiveStreamWindow } from './MusicLiveStreamWindow';
import { SessionFileActivityStreamWindow } from './SessionFileActivityStreamWindow';
import { SketchLiveStreamWindow } from './SketchLiveStreamWindow';
import { TerminalLiveStreamWindow } from './TerminalLiveStreamWindow';
import { VisualLiveStreamWindow } from './VisualLiveStreamWindow';
import { WebRTCLiveStreamWindow } from './WebRTCLiveStreamWindow';
import type { LiveStreamWindowBaseProps, StartFrameSpec } from './live-stream-props';
import { isSessionFileActivityStream } from './sessionFileActivityStream';
import { getVisualStreamType } from './useVisualStreamInteraction';
import { shouldUseDedicatedWebRtcVisualStream } from './visualStreamIdentity';
import {
  getWebRtcLiveStreamKey,
  isWebRtcDisabledForStream,
  requestWebRtcRetryForStream,
} from './webRtcLiveStreamState';

export type { LiveStreamWindowVariant, StartFrameSpec };

const autoRequestedWebRtcStreamKeys = new Set<string>();

const isLiveStreamWindowDebugLoggingEnabled = (): boolean => {
  if (process.env.NODE_ENV === 'development') {
    return true;
  }
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    return (
      window.localStorage?.getItem('aglit:live-stream-debug') === '1' ||
      (window as typeof window & { __AGLIT_LIVE_STREAM_DEBUG_LOGS__?: boolean })
        .__AGLIT_LIVE_STREAM_DEBUG_LOGS__ === true
    );
  } catch {
    return false;
  }
};

const summarizeLiveStreamWindowEvent = (
  event: LiveStreamWindowBaseProps['event'] | null | undefined
) => {
  if (!event) {
    return null;
  }
  const frames = event.frames ?? [];
  const latestVisualFrame = [...frames].reverse().find(frame => frame.type === 'visual') as
    | { path?: string | null; timestamp?: number | null }
    | undefined;
  return {
    streamId: event.streamId,
    sessionId: event.sessionId ?? null,
    employeeId: event.employeeId ?? null,
    appId: event.appId ?? null,
    appName: event.appName ?? null,
    windowId: event.windowId ?? null,
    windowName: event.windowName ?? null,
    tabId: event.tabId ?? null,
    tabName: event.tabName ?? null,
    type: event.type ?? null,
    status: event.status ?? null,
    displayName: event.displayName ?? null,
    alias: event.alias ?? null,
    frameCount: frames.length,
    visualFrameCount: frames.filter(frame => frame.type === 'visual').length,
    latestVisualFrameTimestamp: latestVisualFrame?.timestamp ?? null,
    latestVisualFramePath: latestVisualFrame?.path ?? null,
    updatedAt: event.updatedAt ?? null,
  };
};

const debugLiveStreamWindow = (source: string, payload: Record<string, unknown>): void => {
  if (!isLiveStreamWindowDebugLoggingEnabled()) {
    return;
  }
  console.debug(`[LiveStreamWindow] ${source}`, payload);
};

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
 * - file → SessionFileActivityStreamWindow (handles all file types: code, images, PDFs, etc.)
 */
export const LiveStreamWindow = memo(function LiveStreamWindow(props: LiveStreamWindowProps) {
  const { visible: displayVisible } = useContext(VmDisplayVisibilityContext);
  const appId = props.event.appId;
  const contentOnly = appId === WELL_KNOWN_APP_IDS.TERMINAL || appId === WELL_KNOWN_APP_IDS.FILE ||
    appId === WELL_KNOWN_APP_IDS.MUSIC || appId === SKETCH_APP_ID || isSessionFileActivityStream(props.event);
  // Unmount the existing visual viewer so its owned peer/input/video cleanup runs.
  // Preserve terminal/file content and the guest's stream/session lifecycle.
  return displayVisible || contentOnly ? <VisibleLiveStreamWindow {...props} /> : null;
});

const VisibleLiveStreamWindow = memo(function VisibleLiveStreamWindow({
  event,
  deviceId,
  interactionBlocked = false,
  suppressInteractionBlockedNotice = false,
  attachmentSessionId,
  attachmentStorageKey,
  signalingSessionId,
  deferWebRtc = false,
  fitPreviewToContent = false,
  browserProfileId,
  hideUserActionsFromAgent,
  variant = 'full',
  allowPreviewWebRtc = false,
  onClose,
  onLiveOpened,
  showControls = true,
  showAuditFramesByDefault = false,
  auditAnnotation,
  hideWindowHeader = false,
  showDeviceSelector = true,
  lockStreamTarget = false,
  onTerminalInput,
  className,
  startFrame,
  onChangeStartFrame,
  zIndex,
  compact,
  borderless,
  forceWindowChrome,
  transparentHeader,
  showFooter,
  suppressInternalLandscapeRotation,
  suppressStatusOverlay,
  onOpenStream,
  availableVisualStreams,
  allowOpenChatButton,
  onOpenChat,
  onOpenComputer,
  onOpenTerminal,
  onToggleFullscreen,
  isFullscreenOverride,
  fullBleed,
  showDesktopActionControls,
  showAppPickerControl,
  isDemoComputer,
  onAskMillyAboutHiring,
}: LiveStreamWindowProps) {
  const liveTargetEvent = useLiveStreamStore(
    useCallback(
      state => {
        const normalizedSessionId =
          typeof event.sessionId === 'string' ? event.sessionId.trim() : '';
        if (normalizedSessionId.length > 0) {
          const sessionStreams = state.streams[normalizedSessionId];
          if (!sessionStreams) {
            return null;
          }

          const exactStreamId =
            event.streamId != null ? (sessionStreams[String(event.streamId)] ?? null) : null;
          if (exactStreamId) {
            return exactStreamId;
          }

          return findBestMatchingLiveStreamAcrossSessions(
            { [normalizedSessionId]: sessionStreams },
            {
              sessionId: normalizedSessionId,
              streamId: event.streamId,
              appId: event.appId,
              windowId: event.windowId,
              tabId: event.tabId,
            }
          );
        }

        return findBestMatchingLiveStreamAcrossSessions(state.streams, {
          sessionId: event.sessionId,
          streamId: event.streamId,
          appId: event.appId,
          windowId: event.windowId,
          tabId: event.tabId,
        });
      },
      [event.appId, event.sessionId, event.streamId, event.windowId, event.tabId]
    )
  );
  const effectiveLiveEvent = useMemo(() => liveTargetEvent ? {
    ...liveTargetEvent,
    employeeId: liveTargetEvent.employeeId ?? event.employeeId,
    sessionId: liveTargetEvent.sessionId ?? event.sessionId,
  } : event, [event, liveTargetEvent]);
  const { appId } = effectiveLiveEvent;
  const effectiveVisualStreamType = getVisualStreamType(
    effectiveLiveEvent.appId,
    effectiveLiveEvent.type
  );
  const latestVisualFrameTimestamp = useMemo(() => {
    const frames = effectiveLiveEvent.frames;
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
  }, [effectiveLiveEvent.frames]);
  const eligibleForDedicatedWebRtcViewer =
    !showAuditFramesByDefault &&
    !deferWebRtc &&
    shouldUseDedicatedWebRtcVisualStream({
      captureTransport: effectiveLiveEvent.captureTransport,
      appId: effectiveLiveEvent.appId,
      allowPreviewWebRtc,
      variant,
      status: effectiveLiveEvent.status,
      sessionId: effectiveLiveEvent.sessionId,
      streamId: effectiveLiveEvent.streamId,
      streamType: effectiveVisualStreamType,
      windowId: effectiveLiveEvent.windowId,
      latestActivityTimestamp:
        latestVisualFrameTimestamp ??
        effectiveLiveEvent.updatedAt ??
        effectiveLiveEvent.timestamp ??
        null,
    });
  const defaultStartFrame =
    startFrame ??
    (variant === 'full' &&
    !eligibleForDedicatedWebRtcViewer &&
    effectiveLiveEvent.status !== 'running' &&
    (effectiveVisualStreamType === 'desktop' ||
      effectiveVisualStreamType === 'app' ||
      effectiveVisualStreamType === 'browser')
      ? latestVisualFrameTimestamp
      : null);
  const [selectedStartFrame, setSelectedStartFrame] = useState<StartFrameSpec | null>(
    defaultStartFrame
  );
  const webRtcStreamKey = getWebRtcLiveStreamKey(
    effectiveLiveEvent.sessionId ?? event.sessionId,
    effectiveLiveEvent.streamId ?? event.streamId
  );
  const shouldAutoRequestWebRtc = useCallback((): boolean => {
    // An explicit audit frame must survive mount even when this target is
    // eligible for a live connection. Activation runs independently.
    return eligibleForDedicatedWebRtcViewer && startFrame == null;
  }, [eligibleForDedicatedWebRtcViewer, startFrame]);

  useEffect(() => {
    setSelectedStartFrame(defaultStartFrame);
  }, [defaultStartFrame, effectiveLiveEvent.streamId]);

  useEffect(() => {
    const shouldAutoRequest = shouldAutoRequestWebRtc();
    if (
      shouldAutoRequest &&
      webRtcStreamKey &&
      !autoRequestedWebRtcStreamKeys.has(webRtcStreamKey)
    ) {
      autoRequestedWebRtcStreamKeys.add(webRtcStreamKey);
      if (isWebRtcDisabledForStream(webRtcStreamKey)) {
        requestWebRtcRetryForStream(webRtcStreamKey);
      }
      setSelectedStartFrame(null);
    }
  }, [effectiveLiveEvent.streamId, shouldAutoRequestWebRtc, webRtcStreamKey]);

  const handleChangeStartFrame = useCallback(
    (nextStartFrame: StartFrameSpec | null) => {
      const resolvedStartFrame =
        nextStartFrame == null && effectiveVisualStreamType !== 'desktop'
          ? latestVisualFrameTimestamp
          : nextStartFrame;
      if (resolvedStartFrame == null && eligibleForDedicatedWebRtcViewer) {
        if (isWebRtcDisabledForStream(webRtcStreamKey)) {
          requestWebRtcRetryForStream(webRtcStreamKey);
        }
      }
      setSelectedStartFrame(resolvedStartFrame);
      onChangeStartFrame?.(resolvedStartFrame);
    },
    [
      effectiveVisualStreamType,
      eligibleForDedicatedWebRtcViewer,
      latestVisualFrameTimestamp,
      onChangeStartFrame,
      webRtcStreamKey,
    ]
  );

  const shouldRenderDedicatedWebRtcViewer =
    eligibleForDedicatedWebRtcViewer && selectedStartFrame == null;

  useEffect(() => {
    debugLiveStreamWindow('discriminator', {
      input: summarizeLiveStreamWindowEvent(event),
      effective: summarizeLiveStreamWindowEvent(effectiveLiveEvent),
      usedStoreEvent: Boolean(liveTargetEvent),
      variant,
      effectiveVisualStreamType,
      latestVisualFrameTimestamp,
      eligibleForDedicatedWebRtcViewer,
      selectedStartFrame,
      shouldRenderDedicatedWebRtcViewer,
      webRtcStreamKey,
      appId,
    });
  }, [
    appId,
    effectiveLiveEvent,
    effectiveVisualStreamType,
    eligibleForDedicatedWebRtcViewer,
    event,
    latestVisualFrameTimestamp,
    liveTargetEvent,
    selectedStartFrame,
    shouldRenderDedicatedWebRtcViewer,
    variant,
    webRtcStreamKey,
  ]);

  if (isSessionFileActivityStream(effectiveLiveEvent)) {
    return (
      <SessionFileActivityStreamWindow
        event={effectiveLiveEvent}
        fitPreviewToContent={fitPreviewToContent}
        browserProfileId={browserProfileId}
        variant={variant}
        onClose={onClose}
        showControls={showControls}
        hideWindowHeader={hideWindowHeader}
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
  }

  // Discriminate by appId
  switch (appId) {
    case WELL_KNOWN_APP_IDS.TERMINAL:
      return (
        <TerminalLiveStreamWindow
          attachmentSessionId={attachmentSessionId}
          attachmentStorageKey={attachmentStorageKey}
          event={effectiveLiveEvent}
          deviceId={deviceId}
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
          allowOpenChatButton={allowOpenChatButton}
          onOpenChat={onOpenChat}
          onOpenComputer={onOpenComputer}
          onOpenTerminal={onOpenTerminal}
          onToggleFullscreen={onToggleFullscreen}
          isFullscreenOverride={isFullscreenOverride}
          fullBleed={fullBleed}
          lockStreamTarget={lockStreamTarget}
          showDeviceSelector={showDeviceSelector}
          showDesktopActionControls={showDesktopActionControls}
          showAppPickerControl={showAppPickerControl}
        />
      );

    case WELL_KNOWN_APP_IDS.FILE:
      return (
        <SessionFileActivityStreamWindow
          event={effectiveLiveEvent}
          deviceId={deviceId}
          fitPreviewToContent={fitPreviewToContent}
          browserProfileId={browserProfileId}
          variant={variant}
          onClose={onClose}
          showControls={showControls}
          hideWindowHeader={hideWindowHeader}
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
          attachmentStorageKey={attachmentStorageKey}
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
          deviceId={deviceId}
          event={effectiveLiveEvent}
          interactionBlocked={interactionBlocked}
          attachmentSessionId={attachmentSessionId}
          attachmentStorageKey={attachmentStorageKey}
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
          attachmentSessionId={attachmentSessionId}
          attachmentStorageKey={attachmentStorageKey}
          event={effectiveLiveEvent}
          interactionBlocked={interactionBlocked}
          suppressInteractionBlockedNotice={suppressInteractionBlockedNotice}
          fitPreviewToContent={fitPreviewToContent}
          browserProfileId={browserProfileId}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          variant={variant}
          allowPreviewWebRtc={allowPreviewWebRtc}
          onClose={onClose}
          showControls={showControls}
          showAuditFramesByDefault={showAuditFramesByDefault}
          className={className}
          deviceId={deviceId}
          startFrame={selectedStartFrame ?? undefined}
          signalingSessionId={signalingSessionId}
          onChangeStartFrame={handleChangeStartFrame}
          zIndex={zIndex}
          compact={compact}
          borderless={borderless}
          forceWindowChrome={forceWindowChrome}
          transparentHeader={transparentHeader}
          showFooter={showFooter}
          suppressInternalLandscapeRotation={suppressInternalLandscapeRotation}
          suppressStatusOverlay={suppressStatusOverlay}
          onOpenStream={onOpenStream}
          availableVisualStreams={availableVisualStreams}
          allowOpenChatButton={allowOpenChatButton}
          onOpenChat={onOpenChat}
          onOpenComputer={onOpenComputer}
          onOpenTerminal={onOpenTerminal}
          onToggleFullscreen={onToggleFullscreen}
          isFullscreenOverride={isFullscreenOverride}
          fullBleed={fullBleed}
          lockStreamTarget={lockStreamTarget}
          showDeviceSelector={showDeviceSelector}
          showDesktopActionControls={showDesktopActionControls}
          showAppPickerControl={showAppPickerControl}
          isDemoComputer={isDemoComputer}
          onAskMillyAboutHiring={onAskMillyAboutHiring}
        />
      ) : (
        <VisualLiveStreamWindow
          onLiveOpened={onLiveOpened}
          event={effectiveLiveEvent}
          interactionBlocked={interactionBlocked}
          suppressInteractionBlockedNotice={suppressInteractionBlockedNotice}
          fitPreviewToContent={fitPreviewToContent}
          browserProfileId={browserProfileId}
          hideUserActionsFromAgent={hideUserActionsFromAgent}
          variant={variant}
          onClose={onClose}
          showControls={showControls}
          showAuditFramesByDefault={showAuditFramesByDefault}
          auditAnnotation={auditAnnotation}
          className={className}
          deviceId={deviceId}
          startFrame={selectedStartFrame ?? undefined}
          signalingSessionId={signalingSessionId}
          onChangeStartFrame={handleChangeStartFrame}
          zIndex={zIndex}
          compact={compact}
          borderless={borderless}
          onOpenStream={onOpenStream}
          availableVisualStreams={availableVisualStreams}
          allowOpenChatButton={allowOpenChatButton}
          onOpenChat={onOpenChat}
          onOpenComputer={onOpenComputer}
          onOpenTerminal={onOpenTerminal}
        />
      );
  }
});
