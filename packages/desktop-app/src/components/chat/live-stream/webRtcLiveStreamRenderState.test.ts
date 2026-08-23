import {
  isRenderableWebRtcVideoSource,
  resolveWebRtcLiveStreamRenderState,
  shouldRevealWebRtcVideoSurface,
  shouldShowPreservedWebRtcFrame,
  shouldSuppressSnapshotFallbackStatus,
  shouldSuppressWebRtcStatusOverlayForContinuity,
} from './webRtcLiveStreamRenderState';

describe('WebRTC video source readiness', () => {
  it('does not reuse decoded readiness when a reconnect replaces the MediaStream', () => {
    const previousStream = {};
    const replacementStream = {};

    expect(
      isRenderableWebRtcVideoSource({
        renderableSource: previousStream,
        remoteStream: replacementStream,
      })
    ).toBe(false);
  });

  it('reveals only the exact MediaStream that produced a decoded frame', () => {
    const decodedStream = {};

    expect(
      isRenderableWebRtcVideoSource({
        renderableSource: decodedStream,
        remoteStream: decodedStream,
      })
    ).toBe(true);
  });
});

describe('resolveWebRtcLiveStreamRenderState', () => {
  it('does not mask WebRTC decode failures with fallback frames by default', () => {
    expect(
      resolveWebRtcLiveStreamRenderState({
        hasConnectedRemoteVideoTrack: true,
        hasRenderableVideo: false,
      })
    ).toEqual({
      waitingForDecodedVideo: true,
      showStatusOverlay: true,
    });
  });

  it('shows the status overlay when the video track is missing', () => {
    expect(
      resolveWebRtcLiveStreamRenderState({
        hasConnectedRemoteVideoTrack: false,
        hasRenderableVideo: false,
      })
    ).toEqual({
      waitingForDecodedVideo: false,
      showStatusOverlay: true,
    });
  });

  it('switches to WebRTC video only after decoded frames are renderable', () => {
    expect(
      resolveWebRtcLiveStreamRenderState({
        hasConnectedRemoteVideoTrack: true,
        hasRenderableVideo: true,
      })
    ).toEqual({
      waitingForDecodedVideo: false,
      showStatusOverlay: false,
    });
  });

  it('shows the status overlay when no fallback frame or renderable video is available', () => {
    expect(
      resolveWebRtcLiveStreamRenderState({
        hasConnectedRemoteVideoTrack: false,
        hasRenderableVideo: false,
      })
    ).toEqual({
      waitingForDecodedVideo: false,
      showStatusOverlay: true,
    });
  });
});

describe('snapshot fallback status visibility', () => {
  it('suppresses the unavailable overlay for a healthy snapshot-only stream', () => {
    expect(
      shouldSuppressSnapshotFallbackStatus({
        showFallbackFrame: true,
        hasConnectedRemoteVideoTrack: false,
        webRtcBootstrapping: false,
        webRtcUnavailableMessage: null,
      })
    ).toBe(true);
  });

  it('keeps decode and handshake failures visible', () => {
    expect(
      shouldSuppressSnapshotFallbackStatus({
        showFallbackFrame: true,
        hasConnectedRemoteVideoTrack: true,
        webRtcBootstrapping: false,
        webRtcUnavailableMessage: null,
      })
    ).toBe(false);
    expect(
      shouldSuppressSnapshotFallbackStatus({
        showFallbackFrame: true,
        hasConnectedRemoteVideoTrack: false,
        webRtcBootstrapping: false,
        webRtcUnavailableMessage: 'Live stream unavailable.',
      })
    ).toBe(false);
  });

  it('hides connecting status when a snapshot is already on screen during bootstrap', () => {
    expect(
      shouldSuppressSnapshotFallbackStatus({
        showFallbackFrame: true,
        hasConnectedRemoteVideoTrack: false,
        webRtcBootstrapping: true,
        webRtcUnavailableMessage: null,
      })
    ).toBe(true);
  });
});

describe('preserved WebRTC frame visibility', () => {
  it('keeps the last decoded frame visible while a foreground reconnect bootstraps', () => {
    expect(
      shouldShowPreservedWebRtcFrame({
        hasPreservedFrame: true,
        webRtcConnected: false,
        webRtcBootstrapping: true,
        hasRenderableVideo: true,
      })
    ).toBe(true);
  });

  it('keeps the last decoded frame visible after returning from a hidden tab', () => {
    expect(
      shouldShowPreservedWebRtcFrame({
        hasPreservedFrame: true,
        webRtcConnected: false,
        webRtcBootstrapping: false,
        hasRenderableVideo: false,
      })
    ).toBe(true);
  });

  it('reveals live video only after reconnection and decoding both complete', () => {
    expect(
      shouldRevealWebRtcVideoSurface({
        webRtcConnected: true,
        webRtcBootstrapping: false,
        hasRenderableVideo: true,
      })
    ).toBe(true);
    expect(
      shouldShowPreservedWebRtcFrame({
        hasPreservedFrame: true,
        webRtcConnected: true,
        webRtcBootstrapping: false,
        hasRenderableVideo: true,
      })
    ).toBe(false);
  });
});

describe('reconnect status overlay continuity', () => {
  it('hides the connecting overlay while the last decoded frame is still on screen', () => {
    expect(
      shouldSuppressWebRtcStatusOverlayForContinuity({
        showPreservedDecodedFrame: true,
      })
    ).toBe(true);
  });

  it('keeps the connecting overlay when there is no last decoded frame to paint', () => {
    expect(
      shouldSuppressWebRtcStatusOverlayForContinuity({
        showPreservedDecodedFrame: false,
      })
    ).toBe(false);
  });
});
