import { resolveWebRtcLiveStreamRenderState } from './webRtcLiveStreamRenderState';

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
