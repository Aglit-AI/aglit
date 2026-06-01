export type WebRtcLiveStreamRenderStateInput = {
  hasFallbackFrame: boolean;
  hasConnectedRemoteVideoTrack: boolean;
  hasRenderableVideo: boolean;
  allowLiveFrameFallback?: boolean;
};

export type WebRtcLiveStreamRenderState = {
  waitingForDecodedVideo: boolean;
  showFallbackFrame: boolean;
  showStatusOverlay: boolean;
  shouldRefreshFallbackFrame: boolean;
};

export const resolveWebRtcLiveStreamRenderState = ({
  hasFallbackFrame,
  hasConnectedRemoteVideoTrack,
  hasRenderableVideo,
  allowLiveFrameFallback = false,
}: WebRtcLiveStreamRenderStateInput): WebRtcLiveStreamRenderState => {
  const waitingForDecodedVideo = hasConnectedRemoteVideoTrack && !hasRenderableVideo;
  const showFallbackFrame =
    allowLiveFrameFallback && hasFallbackFrame && (!hasConnectedRemoteVideoTrack || waitingForDecodedVideo);

  return {
    waitingForDecodedVideo,
    showFallbackFrame,
    showStatusOverlay: !showFallbackFrame && (!hasConnectedRemoteVideoTrack || waitingForDecodedVideo),
    shouldRefreshFallbackFrame: hasFallbackFrame && waitingForDecodedVideo,
  };
};
