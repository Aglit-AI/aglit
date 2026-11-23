export const CLOUDFLARE_ICE_DISCONNECTED_RECONNECT_GRACE_MS = 8_000;

const MEDIA_SESSION_REPLACE_REASONS = new Set([
  'peer-connection-failed',
  'remote-video-track-ended',
  'reconnect-retry',
  'reconnect-attempt-failed',
  'publisher-replaced',
  'input-channel-closed',
  'input-channel-error',
  'input-never-opened',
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
  'input-reply-grant-failed',
]);

/**
 * Missing acknowledgements alone must not replace a healthy video session.
 * A closed shared SCTP channel or a replaced publisher requires a new peer.
 * Brief ICE drops stay on the current peer; a freeze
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
  // Clipboard text and dropped files are data the user handed over, not a
  // position-dependent click. A large paste or file can take seconds to cross
  // the channel; dropping it as "stale" silently lost pastes and drops.
  if (type === 'type' || type === 'key' || type === 'clipboard' || type === 'fileDrop') {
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
