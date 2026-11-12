import { handleTimelineScrollInput, timelineWheelDeltaPixels } from './timelineScrollInput';

describe('timeline reader scroll intent', () => {
  it('pauses following on the first small upward gesture while streaming', () => {
    const cancel = jest.fn();
    const pause = jest.fn();
    handleTimelineScrollInput(
      { scrollHeight: 1600, clientHeight: 600, scrollTop: 1000 },
      -6,
      cancel,
      pause
    );
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it('does not pause for downward gestures or a chat without scrollable history', () => {
    const pause = jest.fn();
    handleTimelineScrollInput(
      { scrollHeight: 1600, clientHeight: 600, scrollTop: 900 }, 6, jest.fn(), pause
    );
    handleTimelineScrollInput(
      { scrollHeight: 600, clientHeight: 600, scrollTop: 0 }, -6, jest.fn(), pause
    );
    expect(pause).not.toHaveBeenCalled();
  });

  it('requests older history on an upward gesture at the top of a short page', () => {
    const requestOlder = jest.fn();
    handleTimelineScrollInput(
      { scrollHeight: 600, clientHeight: 600, scrollTop: 0 },
      -6, jest.fn(), jest.fn(), requestOlder
    );
    expect(requestOlder).toHaveBeenCalledTimes(1);
  });

  it('requests at an overflowing top edge, but not on downward or mid-page input', () => {
    const requestOlder = jest.fn();
    const viewport = { scrollHeight: 1600, clientHeight: 600, scrollTop: 0 };
    handleTimelineScrollInput(viewport, -6, jest.fn(), jest.fn(), requestOlder);
    handleTimelineScrollInput(viewport, 6, jest.fn(), jest.fn(), requestOlder);
    handleTimelineScrollInput({ ...viewport, scrollTop: 30 }, -6, jest.fn(), jest.fn(), requestOlder);
    handleTimelineScrollInput(null, -6, jest.fn(), jest.fn(), requestOlder);
    expect(requestOlder).toHaveBeenCalledTimes(1);
  });

  it('normalizes wheel line and page units', () => {
    expect(timelineWheelDeltaPixels(-2, 1, 600)).toBe(-32);
    expect(timelineWheelDeltaPixels(-1, 2, 600)).toBe(-600);
  });
});
