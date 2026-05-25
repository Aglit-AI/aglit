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

const WEBRTC_VIEWER_LIFECYCLE_STOP_REASONS = new Set([
  'viewer-disabled',
  'viewer-inactive',
  'viewer-target-changed',
  'viewer-target-cleared',
  'viewer-unmount',
]);

type WebRtcViewerStopPolicyOptions = {
  preserveRemoteDesktopSession?: boolean;
};

export const isMobileWebRtcClient = (): boolean =>
  typeof window !== 'undefined' && (window as any).__AGLIT_MOBILE_CLIENT__ === true;

export const shouldTerminateWebRtcSessionOnStop = (
  reason: string,
  explicitTerminate: boolean | undefined,
  options?: WebRtcViewerStopPolicyOptions
): boolean => {
  if (explicitTerminate === true) {
    return true;
  }
  if (explicitTerminate === false) {
    return false;
  }
  if (
    options?.preserveRemoteDesktopSession === true &&
    WEBRTC_VIEWER_LIFECYCLE_STOP_REASONS.has(reason)
  ) {
    return false;
  }
  if (WEBRTC_TERMINATING_STOP_REASONS.has(reason)) {
    return true;
  }
  return isMobileWebRtcClient() && reason.startsWith('soft-retry-');
};
