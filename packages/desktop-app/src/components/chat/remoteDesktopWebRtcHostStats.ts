export const REMOTE_DESKTOP_HOST_STATS_INPUT_IDLE_MS = 60_000;

export type RemoteDesktopHostStatsGate = {
  now: number;
  lastInputReceivedAt: number;
  inputPending: boolean;
  sampleInFlight: boolean;
  captureTrackMuted: boolean;
  debugEnabled: boolean;
};

/**
 * RTCPeerConnection.getStats() can monopolize Chromium's capture renderer under
 * encoder pressure. Input delivery shares that renderer, so routine quality
 * sampling must yield to an interactive remote-control session.
 */
export const shouldCollectRemoteDesktopHostStats = ({
  now,
  lastInputReceivedAt,
  inputPending,
  sampleInFlight,
  captureTrackMuted,
  debugEnabled,
}: RemoteDesktopHostStatsGate): boolean => {
  if (sampleInFlight || inputPending) {
    return false;
  }
  if (captureTrackMuted || debugEnabled) {
    return true;
  }
  return now - lastInputReceivedAt >= REMOTE_DESKTOP_HOST_STATS_INPUT_IDLE_MS;
};
