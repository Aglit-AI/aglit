type RecoverConnectedWebRtcVideoOptions = {
  connected: boolean;
  onDecodedFrame: () => void;
  onPlayError?: (error: unknown) => void;
  remoteStream: MediaStream | null;
  speakerAudioEnabled: boolean;
  video: HTMLVideoElement | null;
};

const hasLiveVideoTrack = (stream: MediaStream): boolean =>
  stream.getVideoTracks().some(track => track.readyState === 'live');

export const applyWebRtcMediaElementAudioState = (
  video: HTMLVideoElement,
  speakerAudioEnabled: boolean
): void => {
  video.muted = !speakerAudioEnabled;
  video.defaultMuted = !speakerAudioEnabled;
  video.volume = speakerAudioEnabled ? 1 : 0;
};

export const recoverConnectedWebRtcVideoElement = ({
  connected,
  onDecodedFrame,
  onPlayError,
  remoteStream,
  speakerAudioEnabled,
  video,
}: RecoverConnectedWebRtcVideoOptions): { attempted: boolean; reattached: boolean } => {
  if (!connected || !video || !remoteStream || !hasLiveVideoTrack(remoteStream)) {
    return { attempted: false, reattached: false };
  }

  const decodedReadinessLost =
    video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
    video.videoWidth <= 0 ||
    video.videoHeight <= 0;
  const reattached = video.srcObject !== remoteStream || decodedReadinessLost;
  if (reattached) {
    video.srcObject = null;
    video.srcObject = remoteStream;
  }

  applyWebRtcMediaElementAudioState(video, speakerAudioEnabled);
  try {
    void video.play().catch(error => onPlayError?.(error));
  } catch (error) {
    onPlayError?.(error);
  }

  const frameVideo = video as HTMLVideoElement & {
    requestVideoFrameCallback?: (callback: () => void) => number;
  };
  if (typeof frameVideo.requestVideoFrameCallback === 'function') {
    frameVideo.requestVideoFrameCallback(() => onDecodedFrame());
  } else {
    video.addEventListener('loadeddata', onDecodedFrame, { once: true });
    video.addEventListener('timeupdate', onDecodedFrame, { once: true });
  }

  return { attempted: true, reattached };
};
