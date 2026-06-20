jest.mock('../../../config/api', () => ({}));

import {
  buildWebRtcViewerTargetKey,
  WEBRTC_IDLE_STOP_GRACE_MS,
  getWebRtcViewerStopDelay,
} from './useWebRtcLiveStreamViewerHelpers';

describe('getWebRtcViewerStopDelay', () => {
  it('keeps the viewer alive briefly when the target clears', () => {
    expect(getWebRtcViewerStopDelay('viewer-target-cleared')).toBe(WEBRTC_IDLE_STOP_GRACE_MS);
  });

  it('keeps the viewer alive briefly when the session idles out', () => {
    expect(getWebRtcViewerStopDelay('viewer-disabled')).toBe(WEBRTC_IDLE_STOP_GRACE_MS);
  });

  it('stops immediately for explicit target switches', () => {
    expect(getWebRtcViewerStopDelay('viewer-target-changed')).toBe(0);
  });
});

describe('buildWebRtcViewerTargetKey', () => {
  it('ignores presentation-only fields that can change during stream hydration', () => {
    const stableKey = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'stream_demo',
      streamType: 'browser',
      windowId: 'window_demo',
      browserInteractionWindowId: 'window_demo',
      browserTabId: 7,
      desktopDisplayId: null,
    });

    const keyAfterTitleHydration = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'stream_demo',
      streamType: 'browser',
      windowId: 'window_demo',
      browserInteractionWindowId: 'window_demo',
      browserTabId: 7,
      desktopDisplayId: null,
    });

    expect(stableKey).toBe(keyAfterTitleHydration);
  });

  it('changes when the scoped device changes for the same session stream', () => {
    const firstDeviceKey = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'display-1',
      streamType: 'desktop',
      deviceId: 'device_a',
    });

    const secondDeviceKey = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'display-1',
      streamType: 'desktop',
      deviceId: 'device_b',
    });

    expect(firstDeviceKey).not.toBe(secondDeviceKey);
  });

  it('keeps local speaker playback out of the viewer target identity', () => {
    const mutedPlaybackKey = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'display-1',
      streamType: 'desktop',
      deviceId: 'device_a',
      desktopDisplayId: 1,
      speakerAudioEnabled: false,
    } as any);

    const enabledPlaybackKey = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'display-1',
      streamType: 'desktop',
      deviceId: 'device_a',
      desktopDisplayId: 1,
      speakerAudioEnabled: true,
    } as any);

    expect(enabledPlaybackKey).toBe(mutedPlaybackKey);
  });

  it('changes when viewer microphone capture changes', () => {
    const microphoneOffKey = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'display-1',
      streamType: 'desktop',
      deviceId: 'device_a',
      viewerMicrophoneEnabled: false,
    });

    const microphoneOnKey = buildWebRtcViewerTargetKey({
      shouldUseDedicatedWebRtc: true,
      sessionId: 'session_demo',
      streamId: 'display-1',
      streamType: 'desktop',
      deviceId: 'device_a',
      viewerMicrophoneEnabled: true,
    });

    expect(microphoneOnKey).not.toBe(microphoneOffKey);
  });

  it('returns null when dedicated webrtc is not active', () => {
    expect(
      buildWebRtcViewerTargetKey({
        shouldUseDedicatedWebRtc: false,
        sessionId: 'session_demo',
        streamId: 'stream_demo',
        streamType: 'browser',
      })
    ).toBeNull();
  });
});
