export const WEBRTC_STREAM_ATTEMPT_COOLDOWN_MS = 2500;
// Workspace/public remote viewers can take a few seconds to discover the
// local host, start desktop capture, and return the first remote track.
// A 1.8s timeout causes premature fallback to stale-frame mode even though
// the session often connects successfully moments later.
export const WEBRTC_HANDSHAKE_TIMEOUT_MS = 20000;
export const REGISTERED_DEVICE_NATIVE_VIDEO_STARTUP_MS = 30_000;
export const REGISTERED_DEVICE_FRAME_STARTUP_MS = 18_000;
export const REGISTERED_DEVICE_HANDSHAKE_TIMEOUT_MS =
  REGISTERED_DEVICE_NATIVE_VIDEO_STARTUP_MS + REGISTERED_DEVICE_FRAME_STARTUP_MS + 10_000;
export const WEBRTC_POLL_FAILURE_LIMIT = 3;

export const WEBRTC_RETRY_EVENT = 'aglit:retry-webrtc-stream';

export const isWebRtcStreamSurfaceInteractive = (input: {
  isNativeFullscreen: boolean;
  isPreview: boolean;
}): boolean => !input.isPreview || input.isNativeFullscreen;

const webRtcAttemptByStream = new Map<string, number>();
const webRtcDisabledByStream = new Set<string>();
const webRtcActiveViewerByStream = new Map<string, symbol>();
const webRtcViewerAvailabilityListenersByStream = new Map<string, Set<() => void>>();

const normalizeWebRtcStreamKey = (streamId: string | null | undefined): string | null => {
  if (typeof streamId !== 'string') {
    return null;
  }
  const trimmed = streamId.trim();
  return trimmed.length > 0 ? trimmed : null;
};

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
  const streamKey = normalizeWebRtcStreamKey(streamId);
  if (!streamKey) {
    return 0;
  }
  return webRtcAttemptByStream.get(streamKey) ?? 0;
};

export const recordWebRtcAttemptForStream = (
  streamId: string | null | undefined,
  timestamp: number = Date.now()
): void => {
  const streamKey = normalizeWebRtcStreamKey(streamId);
  if (!streamKey) {
    return;
  }
  webRtcAttemptByStream.set(streamKey, timestamp);
};

export const clearWebRtcAttemptForStream = (streamId: string | null | undefined): void => {
  const streamKey = normalizeWebRtcStreamKey(streamId);
  if (!streamKey) {
    return;
  }
  webRtcAttemptByStream.delete(streamKey);
};

export const isWebRtcDisabledForStream = (streamId: string | null | undefined): boolean => {
  const streamKey = normalizeWebRtcStreamKey(streamId);
  if (!streamKey) {
    return false;
  }
  return webRtcDisabledByStream.has(streamKey);
};

export const disableWebRtcForStream = (streamId: string | null | undefined): void => {
  const streamKey = normalizeWebRtcStreamKey(streamId);
  if (!streamKey) {
    return;
  }
  webRtcDisabledByStream.add(streamKey);
};

export const enableWebRtcForStream = (streamId: string | null | undefined): void => {
  const streamKey = normalizeWebRtcStreamKey(streamId);
  if (!streamKey) {
    return;
  }
  webRtcDisabledByStream.delete(streamKey);
};

export const requestWebRtcRetryForStream = (streamId: string | null | undefined): void => {
  const streamKey = normalizeWebRtcStreamKey(streamId);
  if (!streamKey) {
    return;
  }
  enableWebRtcForStream(streamKey);
  webRtcAttemptByStream.delete(streamKey);
  if (typeof window === 'undefined') {
    return;
  }
  window.dispatchEvent(
    new CustomEvent(WEBRTC_RETRY_EVENT, {
      detail: { streamId: streamKey },
    })
  );
};

export const claimWebRtcViewerForStream = (
  streamId: string | null | undefined,
  ownerToken: symbol
): boolean => {
  const streamKey = normalizeWebRtcStreamKey(streamId);
  if (!streamKey) {
    return true;
  }
  const currentOwner = webRtcActiveViewerByStream.get(streamKey);
  if (currentOwner && currentOwner !== ownerToken) {
    return false;
  }
  webRtcActiveViewerByStream.set(streamKey, ownerToken);
  return true;
};

export const subscribeWebRtcViewerAvailability = (
  streamId: string | null | undefined,
  listener: () => void
): (() => void) => {
  const streamKey = normalizeWebRtcStreamKey(streamId);
  if (!streamKey) {
    return () => undefined;
  }
  const listeners = webRtcViewerAvailabilityListenersByStream.get(streamKey) ?? new Set();
  listeners.add(listener);
  webRtcViewerAvailabilityListenersByStream.set(streamKey, listeners);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      webRtcViewerAvailabilityListenersByStream.delete(streamKey);
    }
  };
};

export const releaseWebRtcViewerForStream = (
  streamId: string | null | undefined,
  ownerToken: symbol
): void => {
  const streamKey = normalizeWebRtcStreamKey(streamId);
  if (!streamKey) {
    return;
  }
  if (webRtcActiveViewerByStream.get(streamKey) === ownerToken) {
    webRtcActiveViewerByStream.delete(streamKey);
    const listeners = webRtcViewerAvailabilityListenersByStream.get(streamKey);
    for (const listener of listeners ? [...listeners] : []) {
      listener();
    }
  }
};
