export type ReportableRemoteDesktopPeerState = 'connected' | 'disconnected' | 'failed' | 'closed';

export const BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS = 1_000;
export const BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_ACTIVE = 1_000;
export const BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_WARM_IDLE = 1_500;
export const BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_COLD_IDLE = 2_500;
export const BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_HIDDEN = 5_000;

export const shouldHandlePushedRemoteDesktopWebRtcRequest = ({
  isIsolatedHost,
  mountedSessionId,
  requestChatSessionId,
}: {
  isIsolatedHost: boolean;
  mountedSessionId?: string | null;
  requestChatSessionId?: string | null;
}): boolean => {
  if (isIsolatedHost) {
    return true;
  }
  if (!mountedSessionId || !requestChatSessionId) {
    return true;
  }
  return requestChatSessionId === mountedSessionId;
};

export const resolveWebRtcDiscoveryPollDelayMs = ({
  hasActiveHosts,
  isIsolatedHost,
  visibilityState,
  emptyDiscoveryPollCount,
}: {
  hasActiveHosts: boolean;
  isIsolatedHost: boolean;
  visibilityState?: string | null;
  emptyDiscoveryPollCount: number;
}): number => {
  if (hasActiveHosts || isIsolatedHost) {
    return BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_ACTIVE;
  }
  if (visibilityState && visibilityState !== 'visible') {
    return BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_HIDDEN;
  }
  if (emptyDiscoveryPollCount >= 12) {
    return BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_COLD_IDLE;
  }
  if (emptyDiscoveryPollCount >= 4) {
    return BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_WARM_IDLE;
  }
  return BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS;
};

export const resolveRemoteDesktopPeerPinReleaseState = ({
  connectionState,
  disconnectedGraceExpired = false,
}: {
  connectionState: RTCPeerConnectionState;
  disconnectedGraceExpired?: boolean;
}): Exclude<ReportableRemoteDesktopPeerState, 'connected'> | null => {
  if (connectionState === 'failed' || connectionState === 'closed') {
    return connectionState;
  }
  if (connectionState === 'disconnected' && disconnectedGraceExpired) {
    return 'disconnected';
  }
  return null;
};
