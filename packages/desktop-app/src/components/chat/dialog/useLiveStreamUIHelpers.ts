import { useEffect, useMemo, useRef, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import {
  getVisualFrames,
  isDesktopStream,
  isFileStream,
  isStreamRunning,
  isTerminalStream,
} from '../../../stores/liveStreamStore';
import { isSessionFileActivityStream } from '../live-stream/sessionFileActivityStream';
import {
  canRenderInLiveStreamSurface,
  isRunningDesktopLiveStream,
} from '../live-stream/liveStreamSurfaceEligibility';

const LAST_ACTIVE_STREAM_STORAGE_PREFIX = 'aglit:last-live-stream:';
export const WINDOWED_PERSISTED_RESTORE_MIN_WIDTH_PX = 1024;
export const PUBLIC_LIVE_STREAM_TOOL_HOLD_MS = 5_000;
export const PUBLIC_LIVE_STREAM_STALE_MS = 30_000;

export const getPublicRuntimeUnavailablePollDelay = (failureCount: number): number =>
  Math.min(12_000, 3_000 * 2 ** Math.min(Math.max(0, failureCount), 2));

export const getPublicEmptyStreamPollDelay = (emptyPollCount: number): number =>
  Math.min(30_000, 3_000 * 2 ** Math.min(Math.max(0, emptyPollCount), 4));

export const shouldPollPublicLiveStreamState = ({
  isPublicLayout,
  hasUsablePreferredStream,
  hasSelectedRenderableStream,
}: {
  isPublicLayout: boolean;
  hasUsablePreferredStream: boolean;
  hasSelectedRenderableStream: boolean;
}): boolean => isPublicLayout && !hasUsablePreferredStream && !hasSelectedRenderableStream;

export function shouldKeepDesktopStreamSurfaceMounted({
  stream,
  isPublicLayout,
  desktopStreamPinned,
  pendingDesktopOpen,
}: {
  stream: LiveStream | null | undefined;
  isPublicLayout: boolean;
  desktopStreamPinned: boolean;
  pendingDesktopOpen: boolean;
}): boolean {
  if (!stream || !isDesktopStream(stream) || !canRenderInLiveStreamSurface(stream)) {
    return false;
  }
  return !isPublicLayout || desktopStreamPinned || pendingDesktopOpen;
}

export const toIdentifierString = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
};

const normalizeNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export { normalizeNonEmptyString };

export const resolveStreamEntryRecency = (entry: LiveStream): number => {
  if (
    typeof entry.latestAnnotationTimestamp === 'number' &&
    Number.isFinite(entry.latestAnnotationTimestamp)
  ) {
    return entry.latestAnnotationTimestamp;
  }
  if (entry.annotations && entry.annotations.length > 0) {
    const latestAnnotation = entry.annotations[entry.annotations.length - 1];
    if (latestAnnotation && typeof latestAnnotation.timestamp === 'number') {
      return latestAnnotation.timestamp;
    }
  }
  if (typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)) {
    return entry.updatedAt;
  }
  if (typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp)) {
    return entry.timestamp;
  }
  if (typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)) {
    return entry.createdAt;
  }
  return 0;
};

export const compareStreamRecencyDesc = (a: LiveStream, b: LiveStream): number =>
  resolveStreamEntryRecency(b) - resolveStreamEntryRecency(a);

/**
 * Stable thumbnail ordering timestamp. Unlike activity recency, this deliberately ignores
 * updatedAt and latestAnnotationTimestamp so tool activity cannot move an existing card.
 */
export const resolveStreamCreationTimestamp = (entry: LiveStream): number => {
  if (typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)) {
    return entry.createdAt;
  }
  const candidates = [
    entry.timestamp,
    entry.frames?.[0]?.timestamp,
    entry.annotations?.[0]?.timestamp,
  ].filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (candidates.length > 0) {
    return Math.min(...candidates);
  }
  return 0;
};

export const compareStreamCreationDesc = (a: LiveStream, b: LiveStream): number =>
  resolveStreamCreationTimestamp(b) - resolveStreamCreationTimestamp(a);

/**
 * Stream thumbnail rail order: newest interactive targets first, stable desktop/file surfaces last.
 */
export const compareStreamThumbnailOrder = (a: LiveStream, b: LiveStream): number => {
  const aPinned = (isDesktopStream(a) && !a.registeredDeviceId) || isFileStream(a);
  const bPinned = (isDesktopStream(b) && !b.registeredDeviceId) || isFileStream(b);
  if (aPinned !== bPinned) {
    return Number(aPinned) - Number(bPinned);
  }
  return compareStreamCreationDesc(a, b);
};

const hasRenderablePreviewContent = (stream: LiveStream | null | undefined): boolean =>
  Boolean(
    stream &&
    Array.isArray(stream.frames) &&
    stream.frames.some(frame => {
      if (!frame || typeof frame !== 'object') {
        return false;
      }
      if (frame.type === 'terminal') {
        return typeof frame.path === 'string' && frame.path.trim().length > 0;
      }
      if (frame.type !== 'visual') {
        return false;
      }
      const visualFrame = frame as {
        path?: unknown;
        sessionAssetUri?: unknown;
        url?: unknown;
        localUri?: unknown;
      };
      return [
        visualFrame.sessionAssetUri,
        visualFrame.path,
        visualFrame.url,
        visualFrame.localUri,
      ].some(value => typeof value === 'string' && value.trim().length > 0);
    })
  );

export const isFreshPublicVisualStream = (
  entry: LiveStream,
  now = Date.now(),
  staleMs = PUBLIC_LIVE_STREAM_STALE_MS
): boolean => now - resolveStreamEntryRecency(entry) <= staleMs;

export const getMostRecentStream = <T extends LiveStream>(streams: T[]): T | null =>
  [...streams].sort(compareStreamRecencyDesc)[0] ?? null;

export const isPublicLiveStreamHoldActive = ({
  activeStreamId,
  heldStreamId,
  holdUntil,
  now = Date.now(),
}: {
  activeStreamId: string | null;
  heldStreamId: string | null;
  holdUntil: number;
  now?: number;
}): boolean => {
  if (!activeStreamId || !heldStreamId) {
    return false;
  }
  if (activeStreamId !== heldStreamId) {
    return false;
  }
  return holdUntil > now;
};

export function selectPreferredPublicVisualStream({
  scopedVisualCandidates,
  desktopStream,
  publicToolHoldState,
  preserveDesktopStream = false,
  now = Date.now(),
}: {
  scopedVisualCandidates: LiveStream[];
  desktopStream: LiveStream | null;
  publicToolHoldState: { streamId: string | null; holdUntil: number };
  preserveDesktopStream?: boolean;
  now?: number;
}): LiveStream | null {
  const freshScopedVisualCandidates = scopedVisualCandidates.filter(stream =>
    isFreshPublicVisualStream(stream, now)
  );
  if (
    isRunningDesktopLiveStream(desktopStream) &&
    (preserveDesktopStream || isFreshPublicVisualStream(desktopStream, now))
  ) {
    return desktopStream;
  }

  const heldCandidate =
    publicToolHoldState.streamId && publicToolHoldState.holdUntil > now
      ? (freshScopedVisualCandidates.find(
          stream =>
            stream.streamId === publicToolHoldState.streamId &&
            !isDesktopStream(stream) &&
            getVisualFrames(stream).length > 0
        ) ?? null)
      : null;
  if (heldCandidate) {
    return heldCandidate;
  }

  const nonDesktopRunningCandidates = freshScopedVisualCandidates
    .filter(stream => !isDesktopStream(stream) && isStreamRunning(stream))
    .sort(compareStreamRecencyDesc);
  if (nonDesktopRunningCandidates.length > 0) {
    return getMostRecentStream(nonDesktopRunningCandidates);
  }

  return freshScopedVisualCandidates.find(canRenderInLiveStreamSurface) ?? null;
}

export function usePreferredPublicVisualStream({
  isPublicLayout,
  scopedVisualCandidates,
  desktopStream,
  preserveDesktopStream = false,
  resetKey,
}: {
  isPublicLayout: boolean;
  scopedVisualCandidates: LiveStream[];
  desktopStream: LiveStream | null;
  preserveDesktopStream?: boolean;
  resetKey: string | null;
}): {
  preferredPublicVisualStream: LiveStream | null;
  publicToolHoldState: { streamId: string | null; holdUntil: number };
} {
  const [publicToolHoldState, setPublicToolHoldState] = useState<{
    streamId: string | null;
    holdUntil: number;
  }>({
    streamId: null,
    holdUntil: 0,
  });
  const publicToolHoldTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setPublicToolHoldState({ streamId: null, holdUntil: 0 });
  }, [resetKey]);

  useEffect(() => {
    return () => {
      if (publicToolHoldTimeoutRef.current) {
        clearTimeout(publicToolHoldTimeoutRef.current);
        publicToolHoldTimeoutRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isPublicLayout) {
      return;
    }
    const latestToolVisualStream = getMostRecentStream(
      scopedVisualCandidates.filter(stream => !isDesktopStream(stream))
    );
    if (!latestToolVisualStream?.streamId) {
      return;
    }
    if (
      publicToolHoldState.streamId === latestToolVisualStream.streamId &&
      publicToolHoldState.holdUntil > Date.now()
    ) {
      return;
    }
    setPublicToolHoldState({
      streamId: latestToolVisualStream.streamId,
      holdUntil: Date.now() + PUBLIC_LIVE_STREAM_TOOL_HOLD_MS,
    });
  }, [
    isPublicLayout,
    publicToolHoldState.holdUntil,
    publicToolHoldState.streamId,
    scopedVisualCandidates,
  ]);

  useEffect(() => {
    if (!publicToolHoldState.streamId || publicToolHoldState.holdUntil <= Date.now()) {
      return;
    }
    if (publicToolHoldTimeoutRef.current) {
      clearTimeout(publicToolHoldTimeoutRef.current);
    }
    publicToolHoldTimeoutRef.current = setTimeout(
      () => {
        setPublicToolHoldState(current =>
          current.streamId === publicToolHoldState.streamId
            ? { streamId: current.streamId, holdUntil: 0 }
            : current
        );
      },
      Math.max(0, publicToolHoldState.holdUntil - Date.now())
    );
    return () => {
      if (publicToolHoldTimeoutRef.current) {
        clearTimeout(publicToolHoldTimeoutRef.current);
        publicToolHoldTimeoutRef.current = null;
      }
    };
  }, [publicToolHoldState.holdUntil, publicToolHoldState.streamId]);

  const preferredPublicVisualStream = useMemo(() => {
    return selectPreferredPublicVisualStream({
      scopedVisualCandidates,
      desktopStream,
      publicToolHoldState,
      preserveDesktopStream,
    });
  }, [
    desktopStream,
    preserveDesktopStream,
    publicToolHoldState.holdUntil,
    publicToolHoldState.streamId,
    scopedVisualCandidates,
  ]);

  return {
    preferredPublicVisualStream,
    publicToolHoldState,
  };
}

export function resolveOpenStreamState(
  streamId: string,
  liveStreams: Array<Pick<LiveStream, 'streamId'>>
): { activeStreamId: string | null; pendingStreamId: string | null } {
  const streamExists = liveStreams.some(stream => stream.streamId === streamId);
  if (streamExists) {
    return { activeStreamId: streamId, pendingStreamId: null };
  }
  return { activeStreamId: null, pendingStreamId: streamId };
}

export function resolvePendingStreamActivation(
  pendingStreamId: string | null,
  liveStreams: Array<Pick<LiveStream, 'streamId'>>
): string | null {
  if (!pendingStreamId) {
    return null;
  }
  const streamExists = liveStreams.some(stream => stream.streamId === pendingStreamId);
  return streamExists ? pendingStreamId : null;
}

export type CollapsedPreviewClickAction =
  | 'focus-target'
  | 'open-terminal-dialog'
  | 'open-file-dialog'
  | 'open-desktop-fullscreen'
  | 'none';

export function shouldOpenCollapsedPreviewHistory(stream: LiveStream): boolean {
  // Capture completion does not mean a browser tab or app window has closed.
  // Exact target activation still enforces the original session's ownership.
  return (
    (stream.status === 'ended' || stream.status === 'error') &&
    resolveCollapsedPreviewClickAction(stream) !== 'focus-target'
  );
}

export function resolveCollapsedPreviewClickAction(
  stream: LiveStream | null | undefined
): CollapsedPreviewClickAction {
  if (!stream) {
    return 'none';
  }
  if (isTerminalStream(stream)) {
    return 'open-terminal-dialog';
  }
  if (isFileStream(stream) || isSessionFileActivityStream(stream)) {
    return 'open-file-dialog';
  }
  if (isDesktopStream(stream)) {
    return 'open-desktop-fullscreen';
  }
  return 'focus-target';
}

/** Compact visual thumbnails show the computer while retaining the clicked focus target. */
export function resolveCollapsedPreviewExpansionTarget({
  stream,
  desktopStream,
  isCompactViewport,
}: {
  stream: LiveStream;
  desktopStream: LiveStream | null;
  isCompactViewport: boolean;
}): LiveStream | null {
  if (!isCompactViewport || resolveCollapsedPreviewClickAction(stream) !== 'focus-target') {
    return stream;
  }
  // Never substitute another chat's desktop. Null tells the caller to start this chat's capture.
  if (
    !desktopStream ||
    !isDesktopStream(desktopStream) ||
    !isStreamRunning(desktopStream) ||
    (stream.sessionId && desktopStream.sessionId && stream.sessionId !== desktopStream.sessionId)
  ) {
    return null;
  }
  return desktopStream;
}

export function shouldMountCollapsedPreviewActivityDialog({
  isCompactPublicViewport,
  isMiniChat = false,
}: {
  isCompactPublicViewport: boolean;
  isMiniChat?: boolean;
}): boolean {
  if (isMiniChat) {
    return true;
  }
  // Compact public chat already expands the persistent live-stream surface to
  // fullscreen. Opening ActivityStreamDialog in parallel mounts a second WebRTC
  // viewer and overflows the JS stack on physical iOS WebViews.
  return !isCompactPublicViewport;
}

export function getVisibleCollapsedStreams({
  orderedStreams,
  isPublicLayout,
  suppressPublicStreamPane = false,
  shouldRenderPublicSplitLayout,
  livePublicPaneStream,
  intendedPublicPaneStream,
  includeDesktopStream = true,
}: {
  orderedStreams: LiveStream[];
  isPublicLayout: boolean;
  suppressPublicStreamPane?: boolean;
  shouldRenderPublicSplitLayout: boolean;
  livePublicPaneStream: LiveStream | null;
  intendedPublicPaneStream?: LiveStream | null;
  includeDesktopStream?: boolean;
}): LiveStream[] {
  const renderableStreams = orderedStreams.filter(stream => {
    if (!canRenderInLiveStreamSurface(stream)) {
      return false;
    }
    if (!includeDesktopStream && isDesktopStream(stream)) {
      return false;
    }
    return true;
  });
  if (!isPublicLayout) {
    return collapseTerminalStreamsToLatest(renderableStreams);
  }
  const suppressPaneStream = livePublicPaneStream ?? intendedPublicPaneStream ?? null;
  const isPrimaryPaneStream = (stream: LiveStream): boolean => {
    if (!suppressPaneStream || stream.streamId !== suppressPaneStream.streamId) {
      return false;
    }
    if (!stream.sessionId || !suppressPaneStream.sessionId) {
      return true;
    }
    return stream.sessionId === suppressPaneStream.sessionId;
  };
  if (suppressPaneStream && shouldRenderPublicSplitLayout && !suppressPublicStreamPane) {
    const primaryRenderableStream =
      renderableStreams.find(isPrimaryPaneStream) ?? suppressPaneStream;
    const nonPrimaryStreams = renderableStreams.filter(stream => !isPrimaryPaneStream(stream));
    const hasNonPrimaryPreviewContent = nonPrimaryStreams.some(hasRenderablePreviewContent);
    if (
      !hasNonPrimaryPreviewContent &&
      (hasRenderablePreviewContent(primaryRenderableStream) ||
        isStreamRunning(primaryRenderableStream))
    ) {
      return [];
    }
  }
  const paneFilteredStreams =
    suppressPublicStreamPane || !shouldRenderPublicSplitLayout || !suppressPaneStream
      ? renderableStreams
      : renderableStreams.filter(stream => !isPrimaryPaneStream(stream));
  const seenUrlKeys = new Set<string>();
  const dedupedStreams = paneFilteredStreams.filter(stream => {
    if (isDesktopStream(stream)) {
      return true;
    }
    const url =
      normalizeNonEmptyString((stream as { tabUrl?: unknown }).tabUrl) ??
      normalizeNonEmptyString((stream as { url?: unknown }).url);
    if (!url) {
      return true;
    }
    const key = url.toLowerCase();
    if (seenUrlKeys.has(key)) {
      return false;
    }
    seenUrlKeys.add(key);
    return true;
  });
  return collapseTerminalStreamsToLatest(dedupedStreams);
}

/** Keep terminal navigation compact while retaining every terminal in the detail dialog. */
export function collapseTerminalStreamsToLatest(streams: readonly LiveStream[]): LiveStream[] {
  let terminalIncluded = false;
  return streams.filter(stream => {
    if (!isTerminalStream(stream)) {
      return true;
    }
    if (terminalIncluded) {
      return false;
    }
    terminalIncluded = true;
    return true;
  });
}

export function shouldAllowPublicSidebarStreamPane({
  isRemoteScopedWorkspaceStreamSurface,
  isRemoteScopedWorkspaceChatSurface,
  isExistingRouteChatSession,
  hasVisibleChatMessages,
  hasExplicitStreamSelection,
}: {
  isRemoteScopedWorkspaceStreamSurface: boolean;
  isRemoteScopedWorkspaceChatSurface: boolean;
  isExistingRouteChatSession: boolean;
  hasVisibleChatMessages: boolean;
  hasExplicitStreamSelection: boolean;
}): boolean {
  if (isRemoteScopedWorkspaceStreamSurface) {
    return true;
  }
  if (!isRemoteScopedWorkspaceChatSurface) {
    return false;
  }
  if (isExistingRouteChatSession || hasVisibleChatMessages) {
    return hasExplicitStreamSelection;
  }
  return true;
}

export function shouldUseMobileFullscreenStreamLayout({
  isCompactPublicViewport,
  isMobileEmbeddedPublicChat,
  hasExplicitStreamSelection,
  hasLiveStream,
  suppressPublicStreamPane,
}: {
  isCompactPublicViewport: boolean;
  isMobileEmbeddedPublicChat: boolean;
  hasExplicitStreamSelection: boolean;
  hasLiveStream: boolean;
  suppressPublicStreamPane: boolean;
}): boolean {
  return (
    !suppressPublicStreamPane &&
    (isCompactPublicViewport || isMobileEmbeddedPublicChat) &&
    hasExplicitStreamSelection &&
    hasLiveStream
  );
}

export function getSessionFileActivityCollapsedStreams(
  orderedStreams: readonly LiveStream[],
  { hidden = false }: { hidden?: boolean } = {}
): LiveStream[] {
  if (hidden) {
    return [];
  }
  return orderedStreams.filter(isSessionFileActivityStream);
}

export function getCompactPublicCollapsedStreams(
  orderedStreams: readonly LiveStream[],
  fileActivityStreams: readonly LiveStream[],
  { includeDesktop = true }: { includeDesktop?: boolean } = {}
): LiveStream[] {
  const navigation = collapseTerminalStreamsToLatest(
    orderedStreams.filter(
      stream =>
        (!isDesktopStream(stream) || Boolean(stream.registeredDeviceId)) &&
        !isFileStream(stream) &&
        !isSessionFileActivityStream(stream) &&
        canRenderInLiveStreamSurface(stream)
    )
  );
  const desktop = includeDesktop
    ? (orderedStreams.find(
        stream => !stream.registeredDeviceId && isRunningDesktopLiveStream(stream)
      ) ??
      orderedStreams.find(
        stream =>
          !stream.registeredDeviceId &&
          isDesktopStream(stream) &&
          canRenderInLiveStreamSurface(stream)
      ))
    : null;
  const previews = [...navigation, ...fileActivityStreams];
  if (desktop && !previews.some(stream => stream.streamId === desktop.streamId))
    previews.push(desktop);
  return previews.sort(compareStreamThumbnailOrder);
}

export function shouldShowCollapsedStreamPreviews({
  isVoiceMode,
  isExistingRouteChatSession,
  isMiniChat = false,
}: {
  isVoiceMode: boolean;
  isPublicLayout: boolean;
  isExistingRouteChatSession: boolean;
  hasVisibleChatMessages: boolean;
  windowed?: boolean;
  isMiniChat?: boolean;
}): boolean {
  if (isVoiceMode) {
    return false;
  }
  if (isMiniChat) {
    return isExistingRouteChatSession;
  }
  // The public web/mobile chat already has one canonical stream surface. Rendering the
  // historical collapsed-preview rail here duplicates browser/desktop viewers for every
  // stream in the session, including while the rail is merely acting as navigation. A single
  // busy session can therefore keep several WebRTC decoders and image previews resident in
  // one tab. Keep compact previews only for native mini-chat windows, where they are the
  // primary stream destination.
  return false;
}

export function getPersistedLastLiveStreamId(sessionId: string | null | undefined): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const normalizedSessionId = normalizeNonEmptyString(sessionId);
  if (!normalizedSessionId) {
    return null;
  }
  try {
    const value = window.localStorage.getItem(
      `${LAST_ACTIVE_STREAM_STORAGE_PREFIX}${normalizedSessionId}`
    );
    const normalized = normalizeNonEmptyString(value);
    return normalized ?? null;
  } catch {
    return null;
  }
}

export function persistLastLiveStreamId(
  sessionId: string | null | undefined,
  streamId: string | null | undefined
): void {
  if (typeof window === 'undefined') {
    return;
  }
  const normalizedSessionId = normalizeNonEmptyString(sessionId);
  const normalizedStreamId = normalizeNonEmptyString(streamId);
  if (!normalizedSessionId || !normalizedStreamId) {
    return;
  }
  try {
    window.localStorage.setItem(
      `${LAST_ACTIVE_STREAM_STORAGE_PREFIX}${normalizedSessionId}`,
      normalizedStreamId
    );
  } catch {
    // Ignore storage write failures.
  }
}
