export type WebRtcLiveStreamRenderStateInput = {
  hasConnectedRemoteVideoTrack: boolean;
  hasRenderableVideo: boolean;
};

export type WebRtcLiveStreamRenderState = {
  waitingForDecodedVideo: boolean;
  showStatusOverlay: boolean;
};

export const isRenderableWebRtcVideoSource = ({
  renderableSource,
  remoteStream,
}: {
  renderableSource: object | null;
  remoteStream: object | null;
}): boolean => Boolean(remoteStream && renderableSource === remoteStream);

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

export const shouldShowWebRtcFallbackFrame = ({
  latestFramePath,
  hasRenderableVideo,
}: {
  latestFramePath: string | null | undefined;
  hasConnectedRemoteVideoTrack: boolean;
  hasRenderableVideo: boolean;
}): boolean => Boolean(latestFramePath && !hasRenderableVideo);

export const shouldSuppressSnapshotFallbackStatus = ({
  showFallbackFrame,
  hasConnectedRemoteVideoTrack,
  webRtcBootstrapping,
  webRtcUnavailableMessage,
}: {
  showFallbackFrame: boolean;
  hasConnectedRemoteVideoTrack: boolean;
  webRtcBootstrapping: boolean;
  webRtcUnavailableMessage: string | null | undefined;
}): boolean =>
  showFallbackFrame &&
  !hasConnectedRemoteVideoTrack &&
  !webRtcBootstrapping &&
  !webRtcUnavailableMessage;

export const shouldRevealWebRtcVideoSurface = ({
  webRtcConnected,
  webRtcBootstrapping,
  hasRenderableVideo,
}: {
  webRtcConnected: boolean;
  webRtcBootstrapping: boolean;
  hasRenderableVideo: boolean;
}): boolean => webRtcConnected && !webRtcBootstrapping && hasRenderableVideo;

export const shouldShowPreservedWebRtcFrame = ({
  hasPreservedFrame,
  webRtcConnected,
  webRtcBootstrapping,
  hasRenderableVideo,
}: {
  hasPreservedFrame: boolean;
  webRtcConnected: boolean;
  webRtcBootstrapping: boolean;
  hasRenderableVideo: boolean;
}): boolean =>
  hasPreservedFrame &&
  !shouldRevealWebRtcVideoSurface({
    webRtcConnected,
    webRtcBootstrapping,
    hasRenderableVideo,
  });

export const shouldSuppressWebRtcStatusOverlayForContinuity = ({
  showPreservedDecodedFrame,
}: {
  showPreservedDecodedFrame: boolean;
}): boolean => showPreservedDecodedFrame === true;
