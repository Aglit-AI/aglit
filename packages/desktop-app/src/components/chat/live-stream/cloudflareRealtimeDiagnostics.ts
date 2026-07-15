import type { CloudflareRealtimeDisconnectDiagnostic } from './cloudflareRealtimeProtocol';

const finiteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

export const createCloudflareRealtimeDisconnectDiagnostic = (input: {
  component: CloudflareRealtimeDisconnectDiagnostic['component'];
  correlationId: string;
  reason: string;
  sessionId: string | null;
  reconnectAttempt: number;
  reconnectDelayMs?: number;
  peer: RTCPeerConnection | null;
  mediaTrack?: MediaStreamTrack | null;
  inputChannel?: RTCDataChannel | null;
  error?: unknown;
}): CloudflareRealtimeDisconnectDiagnostic => ({
  component: input.component,
  correlationId: input.correlationId,
  reason: input.reason,
  timestamp: new Date().toISOString(),
  sessionId: input.sessionId,
  reconnectAttempt: input.reconnectAttempt,
  ...(input.reconnectDelayMs == null ? {} : { reconnectDelayMs: input.reconnectDelayMs }),
  connectionState: input.peer?.connectionState ?? null,
  iceConnectionState: input.peer?.iceConnectionState ?? null,
  iceGatheringState: input.peer?.iceGatheringState ?? null,
  signalingState: input.peer?.signalingState ?? null,
  browserOnline: typeof navigator === 'undefined' ? null : navigator.onLine,
  visibilityState: typeof document === 'undefined' ? null : document.visibilityState,
  mediaTrackState: input.mediaTrack?.readyState ?? null,
  mediaTrackMuted: input.mediaTrack?.muted ?? null,
  inputChannelState: input.inputChannel?.readyState ?? null,
  ...(input.error == null
    ? {}
    : { error: input.error instanceof Error ? input.error.message : String(input.error) }),
});

export const collectCloudflareRealtimePeerStats = async (
  peer: RTCPeerConnection | null
): Promise<Record<string, string | number | boolean | null>> => {
  if (!peer || typeof peer.getStats !== 'function') return {};
  const report = await peer.getStats();
  const stats: Record<string, string | number | boolean | null> = {};
  report.forEach(entry => {
    const kind = entry.kind ?? entry.mediaType;
    if (entry.type === 'inbound-rtp' && kind === 'video') {
      stats.inboundBytes = finiteNumber(entry.bytesReceived);
      stats.inboundFramesDecoded = finiteNumber(entry.framesDecoded);
      stats.inboundFramesDropped = finiteNumber(entry.framesDropped);
      stats.inboundFramesPerSecond = finiteNumber(entry.framesPerSecond);
      stats.inboundJitter = finiteNumber(entry.jitter);
      stats.inboundPacketsLost = finiteNumber(entry.packetsLost);
      stats.inboundQpSum = finiteNumber(entry.qpSum);
    } else if (entry.type === 'outbound-rtp' && kind === 'video') {
      stats.outboundBytes = finiteNumber(entry.bytesSent);
      stats.outboundFramesEncoded = finiteNumber(entry.framesEncoded);
      stats.outboundFramesPerSecond = finiteNumber(entry.framesPerSecond);
      stats.outboundQpSum = finiteNumber(entry.qpSum);
      stats.outboundQualityLimitationReason = entry.qualityLimitationReason ?? null;
    } else if (
      entry.type === 'candidate-pair' &&
      (entry.selected === true || (entry.nominated === true && entry.state === 'succeeded'))
    ) {
      stats.candidatePairState = entry.state ?? null;
      stats.currentRoundTripTime = finiteNumber(entry.currentRoundTripTime);
      stats.availableIncomingBitrate = finiteNumber(entry.availableIncomingBitrate);
      stats.availableOutgoingBitrate = finiteNumber(entry.availableOutgoingBitrate);
      stats.bytesReceived = finiteNumber(entry.bytesReceived);
      stats.bytesSent = finiteNumber(entry.bytesSent);
    }
  });
  return stats;
};
