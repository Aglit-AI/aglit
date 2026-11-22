export const isTimelineAtBottom = (
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number
): boolean => scrollHeight - scrollTop - clientHeight <= 2;

// Following is reader intent, not pixel-perfect contact with the scroll limit.
export const isTimelineNearBottom = (
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number
): boolean => scrollHeight - scrollTop - clientHeight <= 80;

// Layout changes and our own animation must not change reading intent.
export const resolveTimelineFollowing = (
  following: boolean,
  scrollTop: number,
  previousScrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  isAutoScrolling: boolean
): boolean => {
  if (isAutoScrolling) return following;
  // A user can return to the tail in the same frame that a new card arrives.
  if (scrollTop > previousScrollTop && isTimelineNearBottom(scrollHeight, scrollTop, clientHeight)) {
    return true;
  }
  // Moving up out of the tail is reader intent even while streaming changes the
  // height in the same frame (scrollbar drags, keyboard). Layout-only changes
  // clamp a following viewport to the end, so they stay near the bottom here.
  if (scrollTop < previousScrollTop) {
    return following && isTimelineNearBottom(scrollHeight, scrollTop, clientHeight);
  }
  return following;
};
