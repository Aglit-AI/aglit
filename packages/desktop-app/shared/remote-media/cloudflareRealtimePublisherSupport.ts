import type {
  CloudflareRealtimeSessionApi,
  CloudflareRealtimeSource,
  CloudflareRealtimeState,
  RemoteDesktopInputControlReady,
} from './cloudflareRealtimeProtocol';
import type {
  RemoteDesktopInputPacket,
  CloudflareRealtimeDisconnectDiagnostic,
} from './cloudflareRealtimeProtocol';
import { INPUT_HEARTBEAT_TIMEOUT_MS } from './cloudflareRealtimeProtocol';
import { measureRemoteInputDelayMs } from './remoteInputClock';
import { getRemoteDesktopInputMaxAgeMs } from './cloudflareRealtimeReconnectPolicy';
import {
  collectCloudflareRealtimePeerStats,
  createCloudflareRealtimeDisconnectDiagnostic,
} from './cloudflareRealtimeDiagnostics';

const PUBLISHER_MEDIA_CONNECT_TIMEOUT_MS = 15_000;

export interface InputOwnerAssignmentOptions {
  keepReservedEmail?: boolean;
  reason?:
    | 'take-control'
    | 'input-without-live-owner'
    | 'hello-reclaim'
    | 'heartbeat-reclaim'
    | 'initial-attachment';
  requestSentAt?: number;
}

export const sendInputControlReady = (channel: RTCDataChannel): void => {
  if (channel.readyState !== 'open') return;
  channel.send(
    JSON.stringify({
      type: 'inputControlReady',
      protocolVersion: 2,
      heartbeatIntervalMs: 1_000,
      heartbeatTimeoutMs: 3_000,
    } satisfies RemoteDesktopInputControlReady)
  );
};

export const getPacketAgeMs = (
  viewerSessionId: string,
  packet: RemoteDesktopInputPacket,
  now = Date.now()
): number | null => {
  const sentAt =
    typeof packet.clientSentAtEpochMs === 'number'
      ? packet.clientSentAtEpochMs
      : typeof packet.sentAt === 'number'
        ? packet.sentAt
        : null;
  return sentAt === null || !Number.isFinite(sentAt)
    ? null
    : measureRemoteInputDelayMs(viewerSessionId, sentAt, now);
};

export const isVolatileRemoteDesktopInput = (type: unknown): boolean =>
  type === 'move' || type === 'mouseDrag' || type === 'scroll';

/** Hover/wheel/drag are latest-state samples. ACKing them on the shared ordered
 * input channel delays the next pointer packet and hitch the remote cursor. */
export const shouldAckVolatileRemoteDesktopInput = (type: unknown): boolean =>
  type !== 'move' && type !== 'scroll' && type !== 'mouseDrag';

export const getPacketMaxAgeMs = (packet: RemoteDesktopInputPacket): number =>
  getRemoteDesktopInputMaxAgeMs(packet.type);

export const getVolatileInputCoalesceKey = (
  viewerSessionId: string,
  type: RemoteDesktopInputPacket['type']
): string => `${viewerSessionId}\0${type}`;

export const waitForCloudflarePublisherMediaConnection = async (
  peer: RTCPeerConnection,
  timeoutMs = PUBLISHER_MEDIA_CONNECT_TIMEOUT_MS
): Promise<void> => {
  // Every browser RTCPeerConnection implements getStats. Lightweight unit fakes that only verify
  // SDP construction do not; they cannot model asynchronous ICE connectivity and may skip this gate.
  if (typeof peer.getStats !== 'function') return;
  if (peer.connectionState === 'connected') return;
  await new Promise<void>((resolve, reject) => {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (timeoutId != null) globalThis.clearTimeout(timeoutId);
      peer.removeEventListener?.('connectionstatechange', onConnectionStateChange);
    };
    const settle = (error?: Error) => {
      cleanup();
      error ? reject(error) : resolve();
    };
    const onConnectionStateChange = () => {
      if (peer.connectionState === 'connected') {
        settle();
      } else if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
        settle(new Error(`Cloudflare publisher media peer ${peer.connectionState} before ready`));
      }
    };
    peer.addEventListener('connectionstatechange', onConnectionStateChange);
    timeoutId = globalThis.setTimeout(
      () => settle(new Error('Cloudflare publisher media peer did not connect before timeout')),
      timeoutMs
    );
    onConnectionStateChange();
  });
};

export function formatCloudflarePublisherMediaStats(
  peer: RTCPeerConnection | null,
  sessionId: string | null,
  mediaStream: MediaStream | null,
  stats: Record<string, string | number | boolean | null>
): Record<string, string | number | boolean | null> {
  const tracks = mediaStream?.getVideoTracks() ?? [];
  const track = tracks[0];
  const settings = track?.getSettings();
  const videoSenders = peer?.getSenders().filter(sender => sender.track?.kind === 'video') ?? [];
  const senderStats: Record<string, string | number | boolean | null> = {};
  videoSenders.forEach((sender, senderIndex) => {
    const parameters = sender.getParameters();
    const prefix = `videoSender.${senderIndex}`;
    senderStats[`${prefix}.encodingCount`] = parameters.encodings.length;
    senderStats[`${prefix}.degradationPreference`] = parameters.degradationPreference ?? null;
    parameters.encodings.forEach((encoding, encodingIndex) => {
      const encodingPrefix = `${prefix}.encoding.${encodingIndex}`;
      senderStats[`${encodingPrefix}.active`] = encoding.active ?? true;
      senderStats[`${encodingPrefix}.rid`] = encoding.rid ?? null;
      senderStats[`${encodingPrefix}.maxBitrate`] = encoding.maxBitrate ?? null;
      senderStats[`${encodingPrefix}.maxFramerate`] = encoding.maxFramerate ?? null;
      senderStats[`${encodingPrefix}.scaleResolutionDownBy`] =
        encoding.scaleResolutionDownBy ?? null;
    });
  });
  return {
    ...stats,
    ...senderStats,
    publisherSessionId: sessionId,
    publisherPeerCount: peer ? 1 : 0,
    videoSenderCount: videoSenders.length,
    captureVideoTrackCount: tracks.length,
    captureWidth: settings?.width ?? null,
    captureHeight: settings?.height ?? null,
    captureFrameRate: settings?.frameRate ?? null,
    captureReadyState: track?.readyState ?? null,
    captureMuted: track?.muted ?? null,
    captureContentHint: track?.contentHint ?? null,
  };
}

export function emitCloudflarePublisherDisconnectDiagnostic(
  peer: RTCPeerConnection | null,
  mediaStream: MediaStream | null,
  correlationId: string,
  sessionId: string | null,
  reconnectAttempt: number,
  reason: string,
  options: { delayMs?: number; error?: unknown },
  onDiagnostic?: (diagnostic: CloudflareRealtimeDisconnectDiagnostic) => void
): void {
  const videoTrack = mediaStream?.getVideoTracks()[0] ?? null;
  const diagnostic = createCloudflareRealtimeDisconnectDiagnostic({
    component: 'publisher',
    correlationId: correlationId,
    reason,
    sessionId: sessionId,
    reconnectAttempt: reconnectAttempt,
    reconnectDelayMs: options.delayMs,
    peer,
    mediaTrack: videoTrack,
    error: options.error,
  });
  console.warn('[CloudflareRealtimePublisher] disconnect-diagnostic', diagnostic);
  onDiagnostic?.(diagnostic);
  void collectCloudflareRealtimePeerStats(peer)
    .then(stats => {
      if (Object.keys(stats).length === 0) return;
      const enriched = { ...diagnostic, reason: `${reason}:stats`, stats };
      console.warn('[CloudflareRealtimePublisher] disconnect-diagnostic', enriched);
      onDiagnostic?.(enriched);
    })
    .catch(error =>
      console.warn('[CloudflareRealtimePublisher] disconnect stats collection failed', error)
    );
}

export const RECONNECT_DELAY_MS = 1_500;

// Electron's console-message bridge flattens object arguments to [object Object].
export const logInputDiagnostic = (
  level: 'info' | 'warn',
  message: string,
  details: Record<string, unknown>
): void => {
  console[level](`[CloudflareRealtimePublisher] ${message}`, JSON.stringify(details));
};
// Keep inactive viewer leases long enough for a backgrounded browser tab to thaw and
// reconnect without turning one authenticated account into a competing controller.
export const SHARED_INPUT_VIEWER_GRACE_MS = 10 * 60_000;

export const listLiveViewerInputs = (
  viewerLastSeenAt: ReadonlyMap<string, number>,
  hasViewerInput: (viewerSessionId: string) => boolean
): string[] => {
  const now = Date.now();
  return [...viewerLastSeenAt]
    .filter(
      ([id, lastSeenAt]) => now - lastSeenAt <= INPUT_HEARTBEAT_TIMEOUT_MS && hasViewerInput(id)
    )
    .map(([id]) => id);
};

export const pruneViewerInputs = (
  viewerLastSeenAt: ReadonlyMap<string, number>,
  detachViewerInput: (viewerSessionId: string) => void
): string[] => {
  const now = Date.now();
  const expiredViewerSessionIds: string[] = [];
  for (const [viewerSessionId, lastSeenAt] of [...viewerLastSeenAt]) {
    // Discovery and attachment membership cannot renew a heartbeat. Retained IDs
    // get the existing reconnect grace, never an unlimited exemption from expiry.
    if (now - lastSeenAt < SHARED_INPUT_VIEWER_GRACE_MS) continue;
    detachViewerInput(viewerSessionId);
    expiredViewerSessionIds.push(viewerSessionId);
  }
  return expiredViewerSessionIds;
};

export type PendingVolatileInput = {
  packet: RemoteDesktopInputPacket;
  viewerSessionId: string;
};

export type CloudflareRealtimePublisherOptions = {
  api: CloudflareRealtimeSessionApi;
  correlationId: string;
  createPeer?: (configuration: RTCConfiguration) => RTCPeerConnection;
  onInput: (packet: RemoteDesktopInputPacket, viewerSessionId: string) => Promise<void>;
  onDisconnectDiagnostic?: (diagnostic: CloudflareRealtimeDisconnectDiagnostic) => void;
  onPublished?: (source: CloudflareRealtimeSource) => Promise<void> | void;
  onStateChange?: (state: CloudflareRealtimeState) => void;
};
