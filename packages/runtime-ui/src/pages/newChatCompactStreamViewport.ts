import { MOBILE_LAYOUT_MAX_VIEWPORT_WIDTH } from '../constants/responsiveLayout';

export const COMPACT_STREAM_WINDOW_MAX_WIDTH_PX = MOBILE_LAYOUT_MAX_VIEWPORT_WIDTH;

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
  isCompactChat = false,
}: {
  hasActiveChat: boolean;
  participantDesktopOpen: boolean;
  hasStreamStageSurface: boolean;
  isRemoteLaunchedDesktopView: boolean;
  isAuditChatRoute?: boolean;
  isCompactChat?: boolean;
}): boolean =>
  hasActiveChat &&
  (isAuditChatRoute ||
    (!participantDesktopOpen &&
      (isCompactChat || !hasStreamStageSurface) &&
      !isRemoteLaunchedDesktopView));

/** A scoped desktop placeholder is a valid fullscreen selection before its first stream event. */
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
