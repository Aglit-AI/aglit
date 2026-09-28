import { isTimelineAtBottom } from './timelineScrollPosition';

describe('isTimelineAtBottom', () => {
  it('follows only when the timeline is actually at its end', () => {
    expect(isTimelineAtBottom(1000, 500, 500)).toBe(true);
    expect(isTimelineAtBottom(1000, 499, 500)).toBe(true);
    expect(isTimelineAtBottom(1000, 420, 500)).toBe(false);
    expect(isTimelineAtBottom(1000, 300, 500)).toBe(false);
  });
});
