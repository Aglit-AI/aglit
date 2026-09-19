import { shouldRequestOlderTimelineHistory } from './timelineHistoryPagination';

const readyState = {
  allowRequest: true,
  scrollTop: 72,
  triggerOffset: 72,
  hasOlderHistory: true,
  canRequestOlderHistory: true,
  isLoadingOlderHistory: false,
  isRequestPending: false,
  isScrollingTowardStart: true,
};

describe('shouldRequestOlderTimelineHistory', () => {
  it('does not paginate during the initial viewport measurement', () => {
    expect(
      shouldRequestOlderTimelineHistory({
        ...readyState,
        allowRequest: false,
        scrollTop: 0,
      })
    ).toBe(false);
  });

  it('paginates when a user scroll reaches the upper threshold', () => {
    expect(shouldRequestOlderTimelineHistory(readyState)).toBe(true);
  });

  it('does not paginate while the viewport is still at the latest messages', () => {
    expect(
      shouldRequestOlderTimelineHistory({
        ...readyState,
        scrollTop: 0,
        isAtBottom: true,
      })
    ).toBe(false);
  });

  it('does not paginate again merely because the viewport remains at the top', () => {
    expect(
      shouldRequestOlderTimelineHistory({
        ...readyState,
        scrollTop: 0,
        isScrollingTowardStart: false,
      })
    ).toBe(false);
  });

  it('paginates again at the top after an older page finishes', () => {
    expect(
      shouldRequestOlderTimelineHistory({
        ...readyState,
        scrollTop: 0,
        isLoadingOlderHistory: false,
        isRequestPending: false,
      })
    ).toBe(true);
  });

  it.each([
    ['outside the upper threshold', { scrollTop: 73 }],
    ['without older history', { hasOlderHistory: false }],
    ['when requests are disabled', { canRequestOlderHistory: false }],
    ['while an older page is loading', { isLoadingOlderHistory: true }],
    ['while an older request is pending', { isRequestPending: true }],
    ['while scrolling away from the start', { isScrollingTowardStart: false }],
  ])('does not paginate %s', (_label, override) => {
    expect(shouldRequestOlderTimelineHistory({ ...readyState, ...override })).toBe(false);
  });
});
