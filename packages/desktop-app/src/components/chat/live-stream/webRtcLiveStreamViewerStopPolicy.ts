const WEBRTC_TERMINATING_STOP_REASONS = new Set([
  'frame-fallback-enabled',
  'handshake-timeout',
  'host-error',
  'peer-connection-failed',
  'poll-failure',
  'startup-error',
  'viewer-disabled',
  'viewer-inactive',
  'viewer-target-changed',
  'viewer-target-cleared',
  'viewer-unmount',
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
  return isMobileWebRtcClient() && reason.startsWith('soft-retry-');
};
