import { resolveWebRtcLiveStreamRenderState } from './webRtcLiveStreamRenderState';

describe('resolveWebRtcLiveStreamRenderState', () => {
  it('does not mask WebRTC decode failures with fallback frames by default', () => {
    expect(
      resolveWebRtcLiveStreamRenderState({
        hasFallbackFrame: true,
        hasConnectedRemoteVideoTrack: true,
        hasRenderableVideo: false,
      })
    ).toEqual({
      waitingForDecodedVideo: true,
      showFallbackFrame: false,
      showStatusOverlay: true,
      shouldRefreshFallbackFrame: true,
    });
  });

  it('can explicitly show fallback frames for audit/history surfaces', () => {
    expect(
      resolveWebRtcLiveStreamRenderState({
        hasFallbackFrame: true,
        hasConnectedRemoteVideoTrack: true,
        hasRenderableVideo: false,
        allowLiveFrameFallback: true,
      })
    ).toEqual({
      waitingForDecodedVideo: true,
      showFallbackFrame: true,
      showStatusOverlay: false,
      shouldRefreshFallbackFrame: true,
    });
  });

  it('switches to WebRTC video only after decoded frames are renderable', () => {
    expect(
      resolveWebRtcLiveStreamRenderState({
        hasFallbackFrame: true,
        hasConnectedRemoteVideoTrack: true,
        hasRenderableVideo: true,
      })
    ).toEqual({
      waitingForDecodedVideo: false,
      showFallbackFrame: false,
      showStatusOverlay: false,
      shouldRefreshFallbackFrame: false,
    });
  });

  it('shows the status overlay when no fallback frame or renderable video is available', () => {
    expect(
      resolveWebRtcLiveStreamRenderState({
        hasFallbackFrame: false,
        hasConnectedRemoteVideoTrack: false,
        hasRenderableVideo: false,
      })
    ).toEqual({
      waitingForDecodedVideo: false,
      showFallbackFrame: false,
      showStatusOverlay: true,
      shouldRefreshFallbackFrame: false,
    });
  });
});
