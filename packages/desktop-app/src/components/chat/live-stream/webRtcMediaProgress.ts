export type WebRtcVideoProgressSample = {
  currentTime: number;
  decodedFrames: number;
  hasAttachedStream: boolean;
  paused: boolean;
  readyState: number;
  videoHeight: number;
  videoWidth: number;
};

type VideoWithLegacyFrameCount = HTMLVideoElement & {
  webkitDecodedFrameCount?: number;
};

export const getWebRtcVideoProgressSample = (
  video: HTMLVideoElement | null | undefined
): WebRtcVideoProgressSample | null => {
  if (!video) {
    return null;
  }

  const playbackQualityFrames =
    typeof video.getVideoPlaybackQuality === 'function'
      ? video.getVideoPlaybackQuality().totalVideoFrames
      : 0;
  const legacyDecodedFrames =
    typeof (video as VideoWithLegacyFrameCount).webkitDecodedFrameCount === 'number'
      ? ((video as VideoWithLegacyFrameCount).webkitDecodedFrameCount ?? 0)
      : 0;

  return {
    currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
    decodedFrames: Math.max(playbackQualityFrames || 0, legacyDecodedFrames || 0),
    hasAttachedStream: Boolean(video.srcObject),
    paused: video.paused,
    readyState: video.readyState,
    videoHeight: video.videoHeight || 0,
    videoWidth: video.videoWidth || 0,
  };
};

export const isWebRtcVideoProgressMeasurable = (
  sample: WebRtcVideoProgressSample | null | undefined
): boolean => Boolean(sample?.hasAttachedStream && sample.videoWidth > 0 && sample.videoHeight > 0);

export const hasWebRtcVideoProgressAdvanced = (
  previous: WebRtcVideoProgressSample,
  next: WebRtcVideoProgressSample
): boolean =>
  next.currentTime - previous.currentTime >= 0.25 ||
  next.decodedFrames - previous.decodedFrames >= 2;

export const getFlatWebRtcVideoProgressReason = (
  previous: WebRtcVideoProgressSample,
  next: WebRtcVideoProgressSample
): 'flat-playback-time' | 'flat-decoded-frames' | null => {
  if (hasWebRtcVideoProgressAdvanced(previous, next)) {
    return null;
  }
  if (next.currentTime === previous.currentTime) {
    return 'flat-playback-time';
  }
  return 'flat-decoded-frames';
};
