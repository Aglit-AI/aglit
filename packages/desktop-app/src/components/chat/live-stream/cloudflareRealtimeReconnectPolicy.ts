export const CLOUDFLARE_ICE_DISCONNECTED_RECONNECT_GRACE_MS = 8_000;

const MEDIA_SESSION_REPLACE_REASONS = new Set([
  'peer-connection-failed',
  'remote-video-track-ended',
  'reconnect-retry',
  'reconnect-attempt-failed',
  // Cloudflare permits the SCTP transport to be established only once per viewer
  // session. If its negotiated input channel never opens or later dies, that viewer
  // session cannot recover control in place. Replace only the subscriber session;
  // the device's persistent publisher/capture remains shared by every viewer.
  'input-never-opened',
  'input-channel-closed',
  'input-channel-error',
  // An open SCTP channel is not proof that the current publisher still owns the
  // other end. Require the publisher's protocol-ready reply; otherwise replace
  // the orphaned subscriber session and resolve the current publisher source.
  'input-control-ready-timeout',
  // A rejected canReply grant leaves video connected but makes the input channel permanently
  // one-way. Replace the viewer session after the public API exhausts its idempotent SFU retries.
  'input-reply-grant-failed',
  // A hidden tab can freeze SCTP while readyState stays "open". After the user
  // returns, a silent probe replaces only this subscriber session.
  'input-foreground-stale',
]);

const CONTROL_PLANE_FAILURE_REASONS = new Set([
  'input-channel-closed',
  'input-channel-error',
  'input-reply-grant-failed',
  'input-control-ready-timeout',
  'input-ack-timeout',
  'input-heartbeat-timeout',
  'input-heartbeat-send-failed',
]);

const INPUT_CHANNEL_DEAD_REASONS = new Set([
  'input-channel-closed',
  'input-channel-error',
  'input-control-ready-timeout',
  'input-foreground-stale',
  'input-reply-grant-failed',
]);

/**
 * Control-plane failures must not replace a healthy Cloudflare Realtime
 * video session. Brief ICE drops also stay on the current peer; a freeze
 * that remains disconnected past the grace period is recovered separately.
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

export const shouldReconnectOnInputHostSilence = (_input: {
  hostSilentForMs: number | null | undefined;
  graceMs?: number;
}): boolean => false;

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
