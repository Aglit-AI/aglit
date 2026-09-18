import { nextWebRtcHttpSignalingPollDelayMs } from './webRtcSignalingPollDelay';

describe('nextWebRtcHttpSignalingPollDelayMs', () => {
  it('restarts immediately after a successful long-poll hold', () => {
    expect(nextWebRtcHttpSignalingPollDelayMs({ heldMs: 25_000, receivedEvents: false })).toBe(0);
  });

  it('restarts immediately when events arrived', () => {
    expect(nextWebRtcHttpSignalingPollDelayMs({ heldMs: 80, receivedEvents: true })).toBe(0);
  });

  it('backs off only when waitMs did not hold', () => {
    expect(
      nextWebRtcHttpSignalingPollDelayMs({
        heldMs: 40,
        receivedEvents: false,
        busyWaitBackoffMs: 5_000,
      })
    ).toBe(5_000);
  });
});
