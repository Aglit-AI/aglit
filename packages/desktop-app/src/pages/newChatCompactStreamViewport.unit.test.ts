import {
  COMPACT_STREAM_WINDOW_MAX_WIDTH_PX,
  isCompactStreamWindow,
  shouldShowConversationTextOnly,
  isSelectedStreamExpanded,
  shouldUseCompactStreamThumbnails,
} from './newChatCompactStreamViewport';

describe('new chat compact stream viewport', () => {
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
  it('shows a compact conversation without its desktop behind it until explicitly opened', () => {
    const scope = {
      hasActiveChat: true,
      hasStreamStageSurface: true,
      isRemoteLaunchedDesktopView: false,
      isCompactChat: true,
    };
    expect(shouldShowConversationTextOnly({ ...scope, participantDesktopOpen: false })).toBe(true);
    expect(shouldShowConversationTextOnly({ ...scope, participantDesktopOpen: true })).toBe(false);
  });

  it('expands the selected scoped placeholder before live inventory arrives and ignores stale selections', () => {
    expect(
      isSelectedStreamExpanded({
        selectedStreamId: 'desktop:chat-one',
        placeholderStreamId: 'desktop:chat-one',
      })
    ).toBe(true);
    expect(
      isSelectedStreamExpanded({
        selectedStreamId: 'desktop:chat-one',
        placeholderStreamId: 'desktop:chat-two',
      })
    ).toBe(false);
    expect(
      isSelectedStreamExpanded({ selectedStreamId: 'live:one', liveStreamId: 'live:one' })
    ).toBe(true);
    expect(
      isSelectedStreamExpanded({ selectedStreamId: null, placeholderStreamId: 'desktop:chat-one' })
    ).toBe(false);
  });
});
