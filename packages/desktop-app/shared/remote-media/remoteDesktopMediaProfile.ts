/**
 * One bounded media profile for the persistent desktop publisher.
 *
 * Keep getDisplayMedia capture constraints minimal. Electron's desktop capture
 * rejects width, height, and frame-rate constraints on some managed machines;
 * the sender encoding applies the frame-rate and bitrate ceiling instead.
 */
export const REMOTE_DESKTOP_MEDIA_PROFILE = {
  // Interactive control: frame interval is part of every pointer/key round trip.
  idealFrameRate: 30,
  maxFrameRate: 30,
  maxBitrate: 8_000_000,
  // Encode at most 2560 px on the long edge. A 4K/5K display at 30 fps otherwise
  // saturates the publisher encoder and queues frames, which the viewer sees as lag.
  maxEncodedLongEdge: 2560,
} as const;

/** Sender downscale that keeps the encoded long edge within the profile cap. */
export const remoteDesktopScaleResolutionDownBy = (
  width: number | undefined,
  height: number | undefined
): number => {
  const longEdge = Math.max(Number(width) || 0, Number(height) || 0);
  if (!Number.isFinite(longEdge) || longEdge <= REMOTE_DESKTOP_MEDIA_PROFILE.maxEncodedLongEdge) {
    return 1;
  }
  return longEdge / REMOTE_DESKTOP_MEDIA_PROFILE.maxEncodedLongEdge;
};

export const buildRemoteDesktopDisplayMediaOptions = (): DisplayMediaStreamOptions => ({
  audio: false,
  video: true,
});

export const buildRemoteDesktopSendEncodings = (): RTCRtpEncodingParameters[] => [
  {
    maxBitrate: REMOTE_DESKTOP_MEDIA_PROFILE.maxBitrate,
    maxFramerate: REMOTE_DESKTOP_MEDIA_PROFILE.maxFrameRate,
  },
];

type CodecWithPayloadType = RTCRtpCodec & { preferredPayloadType?: number };

const LOW_LATENCY_DESKTOP_CODEC_PRIORITY = new Map<string, number>([
  ['H264', 0],
  ['VP8', 1],
  ['VP9', 2],
  ['AV1', 3],
]);

const codecName = (codec: RTCRtpCodec): string =>
  codec.mimeType.split('/').at(-1)?.toUpperCase() ?? '';

/**
 * Desktop publishers send H.264 first. macOS encodes H.264 in hardware (VideoToolbox), while
 * VP9/AV1 are software encodes that queue frames on a 1440p+ screen and add hundreds of ms
 * to every drag. Hyper-V guests commonly expose no usable VP9/AV1 hardware encoder either.
 * RTX stays immediately after the media codec it protects.
 */
export const orderLowLatencyDesktopPublisherCodecs = (
  codecs: RTCRtpCodec[]
): RTCRtpCodec[] => {
  const mediaCodecs = codecs.filter(codec => codecName(codec) !== 'RTX');
  const rtxCodecs = codecs.filter(codec => codecName(codec) === 'RTX');
  const sortedMedia = [...mediaCodecs].sort((left, right) => {
    const leftPriority = LOW_LATENCY_DESKTOP_CODEC_PRIORITY.get(codecName(left)) ?? 10;
    const rightPriority = LOW_LATENCY_DESKTOP_CODEC_PRIORITY.get(codecName(right)) ?? 10;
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

/**
 * Reorders the host's answer codecs. Note: an m-line's order states what that side prefers to
 * receive, so this does not choose what a send-only host encodes; the viewer's offer order does
 * (useWebRtcLiveStreamViewer DESKTOP_SCREEN_CODEC_PRIORITY). Kept so the answer stays consistent.
 */
export const preferLowLatencyDesktopPublisherCodecs = (
  transceiver: RTCRtpTransceiver,
  runtimePlatform: string
): string | null => {
  if (!/^(mac|win)/i.test(runtimePlatform) || typeof transceiver.setCodecPreferences !== 'function') {
    return null;
  }
  const capabilities =
    typeof RTCRtpSender !== 'undefined' && typeof RTCRtpSender.getCapabilities === 'function'
      ? RTCRtpSender.getCapabilities('video')
      : null;
  if (!capabilities?.codecs?.length) return null;
  const ordered = orderLowLatencyDesktopPublisherCodecs(capabilities.codecs);
  transceiver.setCodecPreferences(ordered);
  return ordered[0]?.mimeType ?? null;
};
