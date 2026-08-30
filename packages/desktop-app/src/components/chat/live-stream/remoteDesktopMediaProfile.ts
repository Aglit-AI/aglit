/**
 * One detail-first media profile for the persistent desktop publisher.
 *
 * The capture source is the authority for resolution. Capping display media here can
 * turn a Retina desktop into its logical 1x dimensions and makes text permanently
 * blurry when the viewer is enlarged. CPU/network adaptation belongs to WebRTC's
 * frame cadence, not a destructive source-resolution cap.
 */
export const REMOTE_DESKTOP_MEDIA_PROFILE = {
  idealFrameRate: 24,
  maxFrameRate: 30,
  maxBitrate: 20_000_000,
} as const;

export const buildRemoteDesktopDisplayMediaOptions = (): DisplayMediaStreamOptions => ({
  audio: false,
  video: {
    frameRate: {
      ideal: REMOTE_DESKTOP_MEDIA_PROFILE.idealFrameRate,
      max: REMOTE_DESKTOP_MEDIA_PROFILE.maxFrameRate,
    },
  },
});

export const buildRemoteDesktopSendEncodings = (): RTCRtpEncodingParameters[] => [
  {
    maxBitrate: REMOTE_DESKTOP_MEDIA_PROFILE.maxBitrate,
    maxFramerate: REMOTE_DESKTOP_MEDIA_PROFILE.maxFrameRate,
    scaleResolutionDownBy: 1,
  },
];
