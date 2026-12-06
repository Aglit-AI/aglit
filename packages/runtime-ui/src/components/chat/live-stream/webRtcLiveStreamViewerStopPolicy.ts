const WEBRTC_TERMINATING_STOP_REASONS = new Set([
  'active-reconnect-stale-connecting',
  'handshake-timeout',
  'host-error',
  'peer-connection-failed',
  'poll-failure',
  'startup-error',
  'viewer-disabled',
  // Another viewer took control: the booted viewer leaves the desktop instead of parking.
  'control-taken-over',
  // Hidden documents must release their exact per-viewer signaling session. This does
  // not stop the shared source publisher, and visible windows retain independent peers.
  'viewer-inactive',
]);

export const isMobileWebRtcClient = (): boolean =>
  typeof window !== 'undefined' && (window as any).__AGLIT_MOBILE_CLIENT__ === true;

export const shouldTerminateWebRtcSessionOnStop = (
  reason: string,
  explicitTerminate: boolean | undefined
): boolean => {
  if (explicitTerminate === true) {
    return true;
  }
  if (explicitTerminate === false) {
    return false;
  }
  if (WEBRTC_TERMINATING_STOP_REASONS.has(reason)) {
    return true;
  }
  if (reason.startsWith('media-progress-stalled:')) {
    return true;
  }
  // Soft retries are transient viewer/media recovery. Terminating the remote
  // signaling session here causes mobile WebViews to churn through empty
  // sessions while the host is still answering the previous offer.
  return false;
};

export const shouldPreserveWebRtcMediaDuringStop = (
  requestedPreservation: boolean | undefined,
  reason: string
): boolean =>
  requestedPreservation === true ||
  reason === 'replace-viewer-before-start' ||
  reason === 'poll-failure-stale-desktop-session' ||
  reason.startsWith('generation-session-loss:');
