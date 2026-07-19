export type ReportableRemoteDesktopPeerState = 'connected' | 'disconnected' | 'failed' | 'closed';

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
