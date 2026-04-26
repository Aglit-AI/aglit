export const WEBRTC_STREAM_ATTEMPT_COOLDOWN_MS = 2500;
// Workspace/public remote viewers can take a few seconds to discover the
// local host, start desktop capture, and return the first remote track.
// A 1.8s timeout causes premature fallback to stale-frame mode even though
// the session often connects successfully moments later.
export const WEBRTC_HANDSHAKE_TIMEOUT_MS = 20000;
export const WEBRTC_POLL_FAILURE_LIMIT = 3;

export const WEBRTC_RETRY_EVENT = 'aglit:retry-webrtc-stream';

const webRtcAttemptByStream = new Map<string, number>();
const webRtcDisabledByStream = new Set<string>();

export const getWebRtcLiveStreamKey = (
  sessionId: string | null | undefined,
  streamId: string | null | undefined
): string | null => {
  const trimmedStreamId = typeof streamId === 'string' ? streamId.trim() : '';
  if (!trimmedStreamId) {
    return null;
  }
  const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  return trimmedSessionId ? `${trimmedSessionId}:${trimmedStreamId}` : trimmedStreamId;
};

export const getWebRtcLastAttemptForStream = (streamId: string | null | undefined): number => {
  if (!streamId) {
    return 0;
  }
  return webRtcAttemptByStream.get(streamId) ?? 0;
};

export const recordWebRtcAttemptForStream = (
  streamId: string | null | undefined,
  timestamp: number = Date.now()
): void => {
  if (!streamId) {
    return;
  }
  webRtcAttemptByStream.set(streamId, timestamp);
};

export const clearWebRtcAttemptForStream = (streamId: string | null | undefined): void => {
  if (!streamId) {
    return;
  }
  webRtcAttemptByStream.delete(streamId);
};

export const isWebRtcDisabledForStream = (streamId: string | null | undefined): boolean => {
  if (!streamId) {
    return false;
  }
  return webRtcDisabledByStream.has(streamId);
};

export const disableWebRtcForStream = (streamId: string | null | undefined): void => {
  if (!streamId) {
    return;
  }
  webRtcDisabledByStream.add(streamId);
};

export const enableWebRtcForStream = (streamId: string | null | undefined): void => {
  if (!streamId) {
    return;
  }
  webRtcDisabledByStream.delete(streamId);
};

export const requestWebRtcRetryForStream = (streamId: string | null | undefined): void => {
  if (!streamId) {
    return;
  }
  enableWebRtcForStream(streamId);
  webRtcAttemptByStream.delete(streamId);
  if (typeof window === 'undefined') {
    return;
  }
  window.dispatchEvent(
    new CustomEvent(WEBRTC_RETRY_EVENT, {
      detail: { streamId },
    })
  );
};
