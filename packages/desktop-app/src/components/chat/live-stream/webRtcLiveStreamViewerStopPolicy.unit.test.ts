import {
  shouldPreserveWebRtcMediaDuringStop,
  shouldTerminateWebRtcSessionOnStop,
} from './webRtcLiveStreamViewerStopPolicy';

describe('legacy WebRTC rollout recovery policy', () => {
  it('terminates a deleted signaling session while retaining its last decoded media', () => {
    expect(shouldTerminateWebRtcSessionOnStop('poll-failure-stale-desktop-session', true)).toBe(
      true
    );
    expect(shouldPreserveWebRtcMediaDuringStop(true, 'poll-failure-stale-desktop-session')).toBe(
      true
    );
  });

  it('retains media across explicit generation session loss', () => {
    expect(
      shouldPreserveWebRtcMediaDuringStop(false, 'generation-session-loss:404-not-found')
    ).toBe(true);
  });

  it('does not retain media for an ordinary final close', () => {
    expect(shouldPreserveWebRtcMediaDuringStop(false, 'viewer-disabled')).toBe(false);
  });

  it('does not keep the previous device stream while switching laptop and phone', () => {
    expect(shouldPreserveWebRtcMediaDuringStop(false, 'viewer-target-changed')).toBe(false);
  });

  it('terminates a hidden viewer without conflating it with route handoff', () => {
    expect(shouldTerminateWebRtcSessionOnStop('viewer-inactive', undefined)).toBe(true);
    expect(shouldTerminateWebRtcSessionOnStop('viewer-unmount', undefined)).toBe(false);
  });
});
