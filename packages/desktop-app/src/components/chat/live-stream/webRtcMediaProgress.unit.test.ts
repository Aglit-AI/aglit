import {
  hasWebRtcVideoProgressAdvanced,
  isWebRtcVideoProgressMeasurable,
  type WebRtcVideoProgressSample,
} from './webRtcMediaProgress';

const sample = (overrides: Partial<WebRtcVideoProgressSample> = {}): WebRtcVideoProgressSample => ({
  currentTime: 0,
  decodedFrames: 1,
  hasAttachedStream: true,
  paused: false,
  readyState: 4,
  videoHeight: 1200,
  videoWidth: 1920,
  ...overrides,
});

describe('webRtcMediaProgress', () => {
  it('treats connected zero-time one-frame media as measurable but not advanced', () => {
    const first = sample();
    const next = sample();

    expect(isWebRtcVideoProgressMeasurable(next)).toBe(true);
    expect(hasWebRtcVideoProgressAdvanced(first, next)).toBe(false);
  });

  it('detects currentTime progress', () => {
    expect(hasWebRtcVideoProgressAdvanced(sample(), sample({ currentTime: 0.5 }))).toBe(true);
  });

  it('detects decoded-frame progress even when currentTime is flat', () => {
    expect(hasWebRtcVideoProgressAdvanced(sample(), sample({ decodedFrames: 4 }))).toBe(true);
  });

  it('requires an attached stream with dimensions before watchdog decisions', () => {
    expect(isWebRtcVideoProgressMeasurable(sample({ hasAttachedStream: false }))).toBe(false);
    expect(isWebRtcVideoProgressMeasurable(sample({ videoWidth: 0 }))).toBe(false);
    expect(isWebRtcVideoProgressMeasurable(sample({ videoHeight: 0 }))).toBe(false);
  });
});
