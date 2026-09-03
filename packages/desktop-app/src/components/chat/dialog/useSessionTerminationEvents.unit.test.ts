import { isRepeatedTerminalEvent } from './sessionTerminationEventGuards';

describe('isRepeatedTerminalEvent', () => {
  it('absorbs replayed terminal events for the same ended session', () => {
    expect(
      isRepeatedTerminalEvent({
        sessionEnded: true,
        endedSessionId: 'session-1',
        trackedSessionId: 'session-1',
      })
    ).toBe(true);
  });

  it('allows the first terminal event', () => {
    expect(
      isRepeatedTerminalEvent({
        sessionEnded: false,
        endedSessionId: null,
        trackedSessionId: 'session-1',
      })
    ).toBe(false);
  });

  it('allows a terminal event after switching sessions', () => {
    expect(
      isRepeatedTerminalEvent({
        sessionEnded: true,
        endedSessionId: 'session-1',
        trackedSessionId: 'session-2',
      })
    ).toBe(false);
  });
});
