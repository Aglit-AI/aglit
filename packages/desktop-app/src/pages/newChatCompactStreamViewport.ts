export const COMPACT_STREAM_WINDOW_MAX_WIDTH_PX = 960;

export const isCompactStreamWindow = (windowWidth: number): boolean =>
  Number.isFinite(windowWidth) && windowWidth <= COMPACT_STREAM_WINDOW_MAX_WIDTH_PX;

/** Employee thumbs replace the stage only when there is no live desktop to keep showing. */
export const shouldUseCompactStreamThumbnails = ({
  isCompactWindow,
  hasExpandedLiveStream,
  hasLiveStream,
}: {
  isCompactWindow: boolean;
  hasExpandedLiveStream: boolean;
  hasLiveStream: boolean;
}): boolean => isCompactWindow && !hasExpandedLiveStream && !hasLiveStream;

export const shouldShowConversationTextOnly = ({
  hasActiveChat,
  participantDesktopOpen,
  hasStreamStageSurface,
  isRemoteLaunchedDesktopView,
  isAuditChatRoute = false,
}: {
  hasActiveChat: boolean;
  participantDesktopOpen: boolean;
  hasStreamStageSurface: boolean;
  isRemoteLaunchedDesktopView: boolean;
  isAuditChatRoute?: boolean;
}): boolean =>
  hasActiveChat &&
  (isAuditChatRoute ||
    (!participantDesktopOpen && !hasStreamStageSurface && !isRemoteLaunchedDesktopView));

/** A selected desktop placeholder can open fullscreen before its first stream event. */
export const isSelectedStreamExpanded = ({
  selectedStreamId,
  liveStreamId,
  placeholderStreamId,
}: {
  selectedStreamId: string | null;
  liveStreamId?: string | null;
  placeholderStreamId?: string | null;
}): boolean =>
  Boolean(
    selectedStreamId &&
    (selectedStreamId === liveStreamId || selectedStreamId === placeholderStreamId)
  );
