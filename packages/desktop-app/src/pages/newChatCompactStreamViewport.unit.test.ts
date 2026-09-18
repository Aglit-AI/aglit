import {
  COMPACT_STREAM_WINDOW_MAX_WIDTH_PX,
  isCompactStreamWindow,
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
});
