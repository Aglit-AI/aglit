import {
  isTimelineAtBottom,
  isTimelineNearBottom,
  resolveTimelineFollowing,
} from './timelineScrollPosition';

describe('isTimelineAtBottom', () => {
  it('follows only when the timeline is actually at its end', () => {
    expect(isTimelineAtBottom(1000, 500, 500)).toBe(true);
    expect(isTimelineAtBottom(1000, 499, 500)).toBe(true);
    expect(isTimelineAtBottom(1000, 420, 500)).toBe(false);
    expect(isTimelineAtBottom(1000, 300, 500)).toBe(false);
  });
});

describe('persistent timeline following', () => {
  it('allows an 80-pixel following margin while keeping exact-end checks strict', () => {
    expect(isTimelineNearBottom(1000, 420, 500)).toBe(true);
    expect(isTimelineNearBottom(1000, 419, 500)).toBe(false);
    expect(isTimelineAtBottom(1000, 420, 500)).toBe(false);
  });
  it('keeps following when a message or tool card grows', () => {
    expect(resolveTimelineFollowing(true, 500, 500, 1400, 1000, 500, false)).toBe(true);
    expect(resolveTimelineFollowing(true, 520, 500, 1400, 1400, 500, true)).toBe(true);
  });
  it('keeps following through small movements near the bottom', () => {
    expect(resolveTimelineFollowing(true, 499, 500, 1000, 1000, 500, false)).toBe(true);
    expect(resolveTimelineFollowing(true, 460, 500, 1000, 1000, 500, false)).toBe(true);
  });
  it('pauses when the reader scrolls above the bottom margin', () => {
    expect(resolveTimelineFollowing(true, 419, 500, 1000, 1000, 500, false)).toBe(false);
    expect(resolveTimelineFollowing(false, 499, 499, 1000, 1000, 500, false)).toBe(false);
  });
  it('keeps reading paused as cards resize or the reader scrolls down partway', () => {
    expect(resolveTimelineFollowing(false, 300, 300, 1400, 1000, 500, false)).toBe(false);
    expect(resolveTimelineFollowing(false, 300, 500, 800, 1000, 500, false)).toBe(false);
    expect(resolveTimelineFollowing(false, 400, 300, 1000, 1000, 500, false)).toBe(false);
  });
  it('resumes when the reader returns to the bottom', () => {
    expect(resolveTimelineFollowing(false, 460, 400, 1000, 1000, 500, false)).toBe(true);
    expect(resolveTimelineFollowing(false, 500, 400, 1000, 1000, 500, false)).toBe(true);
    expect(resolveTimelineFollowing(false, 900, 400, 1400, 1000, 500, false)).toBe(true);
  });
  it('does not interpret a shrinking tool card during animation as scrolling up', () => {
    expect(resolveTimelineFollowing(true, 300, 500, 800, 1000, 500, true)).toBe(true);
  });
  it('keeps following when viewport growth lowers scrollTop at the end', () => {
    expect(resolveTimelineFollowing(true, 400, 500, 1000, 1000, 600, false, 500)).toBe(true);
    expect(resolveTimelineFollowing(true, 400, 400, 1000, 1000, 600, false, 600)).toBe(true);
  });
  it('preserves history reading while the viewport changes size', () => {
    expect(resolveTimelineFollowing(false, 300, 400, 1000, 1000, 600, false, 500)).toBe(false);
  });
});
