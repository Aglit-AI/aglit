import { act, renderHook } from '@testing-library/react';

import { useTimelineActivityFollow } from './useTimelineActivityFollow';
import { resolveTimelineFollowing } from './timelineScrollPosition';

describe('timeline activity follows only the bottom', () => {
  let frames: Map<number, FrameRequestCallback>;
  beforeEach(() => {
    frames = new Map();
    let id = 0;
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      frames.set(++id, callback);
      return id;
    });
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => {
      frames.delete(id);
    });
  });
  afterEach(() => jest.restoreAllMocks());
  const flush = () =>
    act(() => {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach(callback => callback(1));
    });
  function setup(atBottom = false) {
    const options = {
      sessionId: 'chat',
      activity: [{ key: 'first', timestamp: 1 }],
      loadingHistory: false,
      historyRestoreRef: { current: null as { pending: boolean } | null },
      atBottomRef: { current: atBottom },
      scrollFrameRef: { current: null as number | null },
      scrollToEnd: jest.fn(),
    };
    const hook = renderHook(props => useTimelineActivityFollow(props), { initialProps: options });
    return { options, ...hook };
  }
  it('preserves a reading position as messages and tools arrive', () => {
    const { options, rerender } = setup();
    rerender({ ...options, activity: [...options.activity, { key: 'reply', timestamp: 2 }] });
    flush();
    rerender({
      ...options,
      activity: [
        ...options.activity,
        { key: 'reply', timestamp: 2 },
        { key: 'tool', timestamp: 3 },
      ],
    });
    flush();
    expect(options.scrollToEnd).not.toHaveBeenCalled();
  });
  it('follows new activity at the bottom', () => {
    const { options, rerender } = setup(true);
    rerender({ ...options, activity: [...options.activity, { key: 'reply', timestamp: 2 }] });
    flush();
    expect(options.scrollToEnd).toHaveBeenCalledWith('smooth');
  });
  it('follows tool growth then a speak card after a small upward movement', () => {
    const { options, rerender } = setup(true);
    options.atBottomRef.current = resolveTimelineFollowing(true, 460, 500, 1000, 1000, 500, false);
    // The tool result grows without a new activity key, then speak adds a card.
    options.atBottomRef.current = resolveTimelineFollowing(
      options.atBottomRef.current,
      460,
      460,
      1300,
      1000,
      500,
      false
    );
    rerender({ ...options, activity: [...options.activity] });
    flush();
    rerender({ ...options, activity: [...options.activity, { key: 'speak', timestamp: 2 }] });
    flush();
    expect(options.scrollToEnd).toHaveBeenCalledTimes(1);
    expect(options.scrollToEnd).toHaveBeenCalledWith('smooth');
  });
  it('does not override paused reading intent with an existing animation', () => {
    const { options, rerender } = setup(false);
    options.scrollFrameRef.current = 42;
    rerender({ ...options, activity: [...options.activity, { key: 'reply', timestamp: 2 }] });
    flush();
    expect(options.scrollToEnd).not.toHaveBeenCalled();
  });
  it('honors a scroll away before the scheduled update', () => {
    const { options, rerender } = setup(true);
    rerender({ ...options, activity: [...options.activity, { key: 'reply', timestamp: 2 }] });
    options.atBottomRef.current = false;
    flush();
    expect(options.scrollToEnd).not.toHaveBeenCalled();
  });
  it('resumes following when the user returns to the bottom without replaying history', () => {
    const { options, rerender } = setup();
    const activity = [...options.activity, { key: 'reply', timestamp: 2 }];
    rerender({ ...options, activity });
    options.atBottomRef.current = true;
    rerender({ ...options, activity: [...activity, { key: 'older', timestamp: 0 }] });
    flush();
    expect(options.scrollToEnd).not.toHaveBeenCalled();
    rerender({ ...options, activity: [...activity, { key: 'new', timestamp: 3 }] });
    flush();
    expect(options.scrollToEnd).toHaveBeenCalledTimes(1);
  });
});
