import {
  REMOTE_DESKTOP_HOST_STATS_INPUT_IDLE_MS,
  shouldCollectRemoteDesktopHostStats,
} from './remoteDesktopWebRtcHostStats';

const baseGate = {
  now: 100_000,
  lastInputReceivedAt: 100_000,
  inputPending: false,
  sampleInFlight: false,
  captureTrackMuted: false,
  debugEnabled: false,
};

describe('shouldCollectRemoteDesktopHostStats', () => {
  it('defers routine stats while remote input is active', () => {
    expect(shouldCollectRemoteDesktopHostStats(baseGate)).toBe(false);
    expect(
      shouldCollectRemoteDesktopHostStats({
        ...baseGate,
        now: baseGate.now + REMOTE_DESKTOP_HOST_STATS_INPUT_IDLE_MS - 1,
      })
    ).toBe(false);
  });

  it('allows routine stats after the input idle window', () => {
    expect(
      shouldCollectRemoteDesktopHostStats({
        ...baseGate,
        now: baseGate.now + REMOTE_DESKTOP_HOST_STATS_INPUT_IDLE_MS,
      })
    ).toBe(true);
  });

  it('keeps capture recovery and explicit diagnostics available', () => {
    expect(shouldCollectRemoteDesktopHostStats({ ...baseGate, captureTrackMuted: true })).toBe(
      true
    );
    expect(shouldCollectRemoteDesktopHostStats({ ...baseGate, debugEnabled: true })).toBe(true);
  });

  it('never overlaps a sample or samples while dispatch work is pending', () => {
    expect(
      shouldCollectRemoteDesktopHostStats({
        ...baseGate,
        captureTrackMuted: true,
        sampleInFlight: true,
      })
    ).toBe(false);
    expect(
      shouldCollectRemoteDesktopHostStats({
        ...baseGate,
        debugEnabled: true,
        inputPending: true,
      })
    ).toBe(false);
  });
});
