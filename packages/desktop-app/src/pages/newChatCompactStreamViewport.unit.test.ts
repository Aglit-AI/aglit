import {
  COMPACT_STREAM_WINDOW_MAX_WIDTH_PX,
  isCompactStreamWindow,
  isSelectedStreamExpanded,
  shouldShowConversationTextOnly,
  shouldUseCompactStreamThumbnails,
} from './newChatCompactStreamViewport';

describe('new chat compact stream viewport', () => {
  it('opens a selected desktop placeholder before the live event arrives', () => {
    expect(
      isSelectedStreamExpanded({
        selectedStreamId: 'desktop-placeholder',
        liveStreamId: null,
        placeholderStreamId: 'desktop-placeholder',
      })
    ).toBe(true);
    expect(
      isSelectedStreamExpanded({
        selectedStreamId: 'desktop-live',
        liveStreamId: 'desktop-live',
        placeholderStreamId: 'desktop-placeholder',
      })
    ).toBe(true);
  });

  it('collapses on exit and ignores a different selected stream', () => {
    expect(
      isSelectedStreamExpanded({
        selectedStreamId: null,
        liveStreamId: 'desktop-live',
        placeholderStreamId: 'desktop-placeholder',
      })
    ).toBe(false);
    expect(
      isSelectedStreamExpanded({
        selectedStreamId: 'other-desktop',
        liveStreamId: 'desktop-live',
        placeholderStreamId: 'desktop-placeholder',
      })
    ).toBe(false);
  });

  it('treats only the window width as compact, not a narrowed split pane', () => {
    expect(isCompactStreamWindow(COMPACT_STREAM_WINDOW_MAX_WIDTH_PX)).toBe(true);
    expect(isCompactStreamWindow(COMPACT_STREAM_WINDOW_MAX_WIDTH_PX + 1)).toBe(false);
    expect(isCompactStreamWindow(1440)).toBe(false);
  });

  it('keeps a live desktop instead of overlaying employee thumbnails', () => {
    expect(
      shouldUseCompactStreamThumbnails({
        isCompactWindow: false,
        hasExpandedLiveStream: false,
        hasLiveStream: true,
      })
    ).toBe(false);
    expect(
      shouldUseCompactStreamThumbnails({
        isCompactWindow: true,
        hasExpandedLiveStream: false,
        hasLiveStream: true,
      })
    ).toBe(false);
    expect(
      shouldUseCompactStreamThumbnails({
        isCompactWindow: true,
        hasExpandedLiveStream: false,
        hasLiveStream: false,
      })
    ).toBe(true);
  });

  it('keeps the stream stage visible when a chat opens, even without explicit stream focus', () => {
    expect(
      shouldShowConversationTextOnly({
        hasActiveChat: true,
        participantDesktopOpen: false,
        hasStreamStageSurface: true,
        isRemoteLaunchedDesktopView: false,
      })
    ).toBe(false);
    expect(
      shouldShowConversationTextOnly({
        hasActiveChat: true,
        participantDesktopOpen: false,
        hasStreamStageSurface: false,
        isRemoteLaunchedDesktopView: false,
      })
    ).toBe(true);
  });

  it('opens an audit conversation across the full chat canvas even with a live stream', () => {
    expect(
      shouldShowConversationTextOnly({
        hasActiveChat: true,
        participantDesktopOpen: true,
        hasStreamStageSurface: true,
        isRemoteLaunchedDesktopView: false,
        isAuditChatRoute: true,
      })
    ).toBe(true);
  });
});
