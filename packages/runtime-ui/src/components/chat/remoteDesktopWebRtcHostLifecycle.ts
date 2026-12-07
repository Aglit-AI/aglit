export type ReportableRemoteDesktopPeerState = 'connected' | 'disconnected' | 'failed' | 'closed';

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

export const finishRemoteDesktopHostOnTerminalPeer = (
  connectionState: RTCPeerConnectionState,
  reportPeerState: (state: ReportableRemoteDesktopPeerState) => void,
  stopHost: (options: { markSessionClosed: boolean }) => void,
): void => {
  const releaseState = resolveRemoteDesktopPeerPinReleaseState({ connectionState });
  if (releaseState) {
    reportPeerState(releaseState);
    stopHost({ markSessionClosed: true });
  }
};
