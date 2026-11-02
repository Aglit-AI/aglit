const DEFAULT_MIN_HOLD_MS = 2_000;
const DEFAULT_BUSY_WAIT_BACKOFF_MS = 5_000;

/**
 * After a signaling long-poll returns, wait 0ms to start the next hold unless
 * the previous request did not actually wait (busy HTTP). Connected media must
 * not force a 5s HTTP heartbeat on top of a successful 25s waitMs hold.
 */
export const nextWebRtcHttpSignalingPollDelayMs = ({
  heldMs,
  receivedEvents,
  minHoldMs = DEFAULT_MIN_HOLD_MS,
  busyWaitBackoffMs = DEFAULT_BUSY_WAIT_BACKOFF_MS,
}: {
  heldMs: number;
  receivedEvents: boolean;
  minHoldMs?: number;
  busyWaitBackoffMs?: number;
}): number => {
  if (receivedEvents) return 0;
  if (!Number.isFinite(heldMs) || heldMs < minHoldMs) return busyWaitBackoffMs;
  return 0;
};
