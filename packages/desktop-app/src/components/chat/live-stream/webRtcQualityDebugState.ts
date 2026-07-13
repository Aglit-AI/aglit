export type WebRtcQualityDebugSide = 'host' | 'viewer';

/** Publishes sanitized RTC stats for live audit without candidate addresses or SDP. */
export const publishWebRtcQualityDebugState = (
  side: WebRtcQualityDebugSide,
  quality: Record<string, unknown>
): void => {
  if (typeof window === 'undefined') return;
  const current = ((window as any).__aglitRemoteDesktopWebRtcDebugState ?? {}) as Record<
    string,
    unknown
  >;
  const next = {
    ...current,
    latestQuality: {
      ...((current.latestQuality as Record<string, unknown> | undefined) ?? {}),
      [side]: quality,
    },
  };
  (window as any).__aglitRemoteDesktopWebRtcDebugState = next;
  (window as any).__AGLIT_REMOTE_DESKTOP_WEBRTC_DEBUG__ = next;
};
