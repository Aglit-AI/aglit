export const CLOUDFLARE_ICE_DISCONNECTED_RECONNECT_GRACE_MS = 8_000;

const MEDIA_SESSION_REPLACE_REASONS = new Set([
  'peer-connection-failed',
  'peer-connection-disconnected',
  'remote-video-track-ended',
  'reconnect-retry',
  'reconnect-attempt-failed',
  // First-connect and dead DataChannels leave video up with no mouse/keyboard
  // until the user swaps tabs. Replace the shared peer so input can recover.
  'input-never-opened',
  'input-channel-closed',
  'input-channel-error',
  'input-control-ready-timeout',
  'input-heartbeat-timeout',
  'input-heartbeat-send-failed',
]);

const CONTROL_PLANE_FAILURE_REASONS = new Set([
  'input-channel-closed',
  'input-channel-error',
  'input-control-ready-timeout',
  'input-ack-timeout',
  'input-heartbeat-timeout',
  'input-heartbeat-send-failed',
]);

const INPUT_CHANNEL_DEAD_REASONS = new Set(['input-channel-closed', 'input-channel-error']);

/**
 * Control-plane and brief ICE drops must not replace a healthy Cloudflare
 * Realtime video session. Web and mobile viewers were reconnecting the
 * decoded desktop stream every few seconds whenever input hello, heartbeat,
 * or ICE disconnected.
 */
export const shouldReplaceCloudflareRealtimeMediaSession = (reason: string): boolean =>
  MEDIA_SESSION_REPLACE_REASONS.has(reason);

export const isCloudflareRealtimeControlPlaneFailure = (reason: string): boolean =>
  CONTROL_PLANE_FAILURE_REASONS.has(reason);

export const shouldReconnectCloudflareRealtimeOnIceDisconnected = (
  disconnectedForMs: number
): boolean => disconnectedForMs >= CLOUDFLARE_ICE_DISCONNECTED_RECONNECT_GRACE_MS;

export const shouldDisposeCloudflareRealtimeInputOnControlFailure = (reason: string): boolean =>
  INPUT_CHANNEL_DEAD_REASONS.has(reason);

export const INPUT_HOST_SILENCE_GRACE_MS = 6_000;
export const RELIABLE_INPUT_MAX_AGE_MS = 3_000;
export const KEYBOARD_INPUT_MAX_AGE_MS = 30_000;

export const shouldReconnectOnInputHostSilence = ({
  hostSilentForMs,
  graceMs = INPUT_HOST_SILENCE_GRACE_MS,
}: {
  hostSilentForMs: number | null | undefined;
  graceMs?: number;
}): boolean => hostSilentForMs != null && hostSilentForMs >= graceMs;

export const getRemoteDesktopInputMaxAgeMs = (type: unknown): number => {
  if (type === 'move' || type === 'mouseDrag' || type === 'scroll') {
    return Number.POSITIVE_INFINITY;
  }
  // Burst typing shares the ordered DataChannel with hover. A 3s click-staleness
  // window drops keystrokes that are still in flight, which looks like a dead
  // keyboard even though heartbeats still land.
  if (type === 'type' || type === 'key') {
    return KEYBOARD_INPUT_MAX_AGE_MS;
  }
  return RELIABLE_INPUT_MAX_AGE_MS;
};

export const shouldReplacePersistentPublisherSessionOnInputAttachFailure = (
  error: unknown
): boolean => {
  const message = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  return (
    message.includes('sfu rejected') ||
    message.includes('did not return a valid numeric id') ||
    message.includes('cloudflare_realtime_datachannel_descriptor_missing') ||
    message.includes('cloudflare_realtime_rejected') ||
    (message.includes('(502)') &&
      (message.includes('datachannel') || message.includes('realtime')))
  );
};

export const nextExactViewerInputAttachAction = ({
  error,
  publisherReplacementsUsed,
  maxPublisherReplacements = 2,
}: {
  error: unknown;
  publisherReplacementsUsed: number;
  maxPublisherReplacements?: number;
}): 'replace-publisher-session' | 'retry-attach' | 'fail' => {
  if (!shouldReplacePersistentPublisherSessionOnInputAttachFailure(error)) {
    return 'retry-attach';
  }
  return publisherReplacementsUsed < maxPublisherReplacements
    ? 'replace-publisher-session'
    : 'fail';
};

/**
 * Burst typing can leave several reliable packets waiting on host acks.
 * Drop only the stale entries; do not tear down the DataChannel or video.
 */
export const pruneTimedOutReliableInputAcks = (
  pending: Map<string, number>,
  now: number,
  timeoutMs: number
): string[] => {
  const dropped: string[] = [];
  for (const [id, sentAt] of pending) {
    if (now - sentAt >= timeoutMs) {
      pending.delete(id);
      dropped.push(id);
    }
  }
  return dropped;
};
