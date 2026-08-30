/**
 * One bounded media profile for the persistent desktop publisher.
 *
 * ScreenCaptureKit may expose Retina-sized frames even when the remote surface is
 * rendered much smaller. Bounding the source avoids paying capture and encode cost
 * for pixels no viewer can use while retaining enough detail for desktop text.
 */
export const REMOTE_DESKTOP_MEDIA_PROFILE = {
  maxWidth: 1920,
  maxHeight: 1200,
  idealFrameRate: 20,
  maxFrameRate: 24,
  maxBitrate: 10_000_000,
} as const;

export const buildRemoteDesktopDisplayMediaOptions = (): DisplayMediaStreamOptions => ({
  audio: false,
  video: {
    width: { max: REMOTE_DESKTOP_MEDIA_PROFILE.maxWidth },
    height: { max: REMOTE_DESKTOP_MEDIA_PROFILE.maxHeight },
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
  },
];
