import {
  MIN_FLOATING_CHAT_VIEWPORT_HEIGHT,
  MIN_FLOATING_CHAT_VIEWPORT_WIDTH,
  MOBILE_LAYOUT_MAX_VIEWPORT_HEIGHT,
  MOBILE_LAYOUT_MAX_VIEWPORT_WIDTH,
  isFloatingChatViewport,
} from './responsiveLayout';

describe('responsive layout breakpoints', () => {
  it('keeps floating mini chats on short desktop windows after employee switches', () => {
    expect(MIN_FLOATING_CHAT_VIEWPORT_WIDTH).toBe(MOBILE_LAYOUT_MAX_VIEWPORT_WIDTH + 1);

    expect(
      isFloatingChatViewport({
        innerWidth: MIN_FLOATING_CHAT_VIEWPORT_WIDTH,
        innerHeight: MIN_FLOATING_CHAT_VIEWPORT_HEIGHT,
      })
    ).toBe(true);
    expect(
      isFloatingChatViewport({
        innerWidth: MOBILE_LAYOUT_MAX_VIEWPORT_WIDTH,
        innerHeight: MIN_FLOATING_CHAT_VIEWPORT_HEIGHT,
      })
    ).toBe(false);
    expect(
      isFloatingChatViewport({
        innerWidth: MIN_FLOATING_CHAT_VIEWPORT_WIDTH,
        innerHeight: MOBILE_LAYOUT_MAX_VIEWPORT_HEIGHT,
      })
    ).toBe(true);
    expect(isFloatingChatViewport({ innerWidth: 1024, innerHeight: 464 })).toBe(true);
    expect(isFloatingChatViewport({ innerWidth: 1024, innerHeight: 319 })).toBe(false);
  });
});
