import {
  getFlatWebRtcVideoProgressReason,
  hasWebRtcVideoProgressAdvanced,
  type WebRtcVideoProgressSample,
} from './webRtcMediaProgress';

const sample = (overrides: Partial<WebRtcVideoProgressSample>): WebRtcVideoProgressSample => ({
  currentTime: 10,
  decodedFrames: 100,
  hasAttachedStream: true,
  paused: false,
  readyState: HTMLMediaElement.HAVE_ENOUGH_DATA,
  videoHeight: 900,
  videoWidth: 1440,
  ...overrides,
});

describe('webRtcMediaProgress', () => {
  it('classifies connected-looking frozen playback as flat progress', () => {
    const previous = sample({});
    const next = sample({});

    expect(hasWebRtcVideoProgressAdvanced(previous, next)).toBe(false);
    expect(getFlatWebRtcVideoProgressReason(previous, next)).toBe('flat-playback-time');
  });

  it('does not classify advancing playback as flat progress', () => {
    const previous = sample({});
    const next = sample({ currentTime: 10.4 });

    expect(hasWebRtcVideoProgressAdvanced(previous, next)).toBe(true);
    expect(getFlatWebRtcVideoProgressReason(previous, next)).toBeNull();
  });

  it('classifies slow playback without decoded frame progress', () => {
    const previous = sample({});
    const next = sample({ currentTime: 10.1, decodedFrames: 100 });

    expect(hasWebRtcVideoProgressAdvanced(previous, next)).toBe(false);
    expect(getFlatWebRtcVideoProgressReason(previous, next)).toBe('flat-decoded-frames');
  });
});
