export const isTimelineAtBottom = (
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number
): boolean => scrollHeight - scrollTop - clientHeight <= 2;

// Layout changes and our own animation must not change reading intent.
export const resolveTimelineFollowing = (
  following: boolean,
  scrollTop: number,
  previousScrollTop: number,
  scrollHeight: number,
  previousScrollHeight: number,
  clientHeight: number,
  isAutoScrolling: boolean,
  previousClientHeight: number = clientHeight
): boolean => {
  if (isAutoScrolling) return following;
  // A user can return to the tail in the same frame that a new card arrives.
  if (scrollTop > previousScrollTop && isTimelineAtBottom(scrollHeight, scrollTop, clientHeight)) {
    return true;
  }
  if (scrollHeight !== previousScrollHeight || clientHeight !== previousClientHeight) {
    return following;
  }
  if (scrollTop < previousScrollTop) return false;
  return (
    following ||
    (scrollTop > previousScrollTop && isTimelineAtBottom(scrollHeight, scrollTop, clientHeight))
  );
};
