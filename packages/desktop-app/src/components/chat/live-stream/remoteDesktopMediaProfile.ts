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

type CodecWithPayloadType = RTCRtpCodec & { preferredPayloadType?: number };

const WINDOWS_DESKTOP_CODEC_PRIORITY = new Map<string, number>([
  ['H264', 0],
  ['VP8', 1],
  ['VP9', 2],
  ['AV1', 3],
]);

const codecName = (codec: RTCRtpCodec): string =>
  codec.mimeType.split('/').at(-1)?.toUpperCase() ?? '';

/**
 * Hyper-V guests commonly expose no usable VP9/AV1 hardware encoder. Prefer the codecs that
 * Chromium can encode with the lowest latency there, while leaving macOS and Linux negotiation
 * untouched. RTX stays immediately after the media codec it protects.
 */
export const orderWindowsRemoteDesktopPublisherCodecs = (
  codecs: RTCRtpCodec[]
): RTCRtpCodec[] => {
  const mediaCodecs = codecs.filter(codec => codecName(codec) !== 'RTX');
  const rtxCodecs = codecs.filter(codec => codecName(codec) === 'RTX');
  const sortedMedia = [...mediaCodecs].sort((left, right) => {
    const leftPriority = WINDOWS_DESKTOP_CODEC_PRIORITY.get(codecName(left)) ?? 10;
    const rightPriority = WINDOWS_DESKTOP_CODEC_PRIORITY.get(codecName(right)) ?? 10;
    return leftPriority - rightPriority || mediaCodecs.indexOf(left) - mediaCodecs.indexOf(right);
  });
  const result: RTCRtpCodec[] = [];
  const consumedRtx = new Set<RTCRtpCodec>();
  for (const mediaCodec of sortedMedia) {
    result.push(mediaCodec);
    const payloadType = (mediaCodec as CodecWithPayloadType).preferredPayloadType;
    if (typeof payloadType !== 'number') continue;
    for (const rtxCodec of rtxCodecs) {
      if (rtxCodec.sdpFmtpLine?.split(';').some(part => part.trim() === `apt=${payloadType}`)) {
        result.push(rtxCodec);
        consumedRtx.add(rtxCodec);
      }
    }
  }
  result.push(...rtxCodecs.filter(codec => !consumedRtx.has(codec)));
  return result;
};

export const preferLowLatencyWindowsDesktopPublisherCodecs = (
  transceiver: RTCRtpTransceiver,
  runtimePlatform: string
): boolean => {
  if (!/^win/i.test(runtimePlatform) || typeof transceiver.setCodecPreferences !== 'function') {
    return false;
  }
  const capabilities =
    typeof RTCRtpSender !== 'undefined' && typeof RTCRtpSender.getCapabilities === 'function'
      ? RTCRtpSender.getCapabilities('video')
      : null;
  if (!capabilities?.codecs?.length) return false;
  transceiver.setCodecPreferences(orderWindowsRemoteDesktopPublisherCodecs(capabilities.codecs));
  return true;
};
