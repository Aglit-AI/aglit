export type WebRtcLiveStreamRenderStateInput = {
  hasConnectedRemoteVideoTrack: boolean;
  hasRenderableVideo: boolean;
};

export type WebRtcLiveStreamRenderState = {
  waitingForDecodedVideo: boolean;
  showStatusOverlay: boolean;
};

export const resolveWebRtcLiveStreamRenderState = ({
  hasConnectedRemoteVideoTrack,
  hasRenderableVideo,
}: WebRtcLiveStreamRenderStateInput): WebRtcLiveStreamRenderState => {
  const waitingForDecodedVideo = hasConnectedRemoteVideoTrack && !hasRenderableVideo;

  return {
    waitingForDecodedVideo,
    showStatusOverlay: !hasConnectedRemoteVideoTrack || waitingForDecodedVideo,
  };
};
