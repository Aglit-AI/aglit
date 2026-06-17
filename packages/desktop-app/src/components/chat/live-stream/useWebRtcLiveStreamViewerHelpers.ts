import type { VisualStreamType } from './useVisualStreamInteraction';

export const WEBRTC_IDLE_STOP_GRACE_MS = 90_000;

export type UseWebRtcLiveStreamViewerOptions = {
  agentId?: string | null;
  allowFrameFallback: boolean;
  appId?: string | null;
  appName?: string | null;
  browserInteractionWindowId?: string | null;
  browserTabId?: string | number | null;
  deviceId?: string | null;
  desktopDisplayId?: number | null;
  fallbackToFrames: boolean;
  speakerAudioEnabled?: boolean;
  viewerMicrophoneEnabled?: boolean;
  restartNonce: number;
  remoteRuntimeAuthReady: boolean;
  sessionId?: string | null;
  setFallbackToFrames: React.Dispatch<React.SetStateAction<boolean>>;
  setRestartNonce: React.Dispatch<React.SetStateAction<number>>;
  setWebRtcBootstrapping: React.Dispatch<React.SetStateAction<boolean>>;
  setWebRtcConnected: React.Dispatch<React.SetStateAction<boolean>>;
  setWebRtcRemoteStream: React.Dispatch<React.SetStateAction<MediaStream | null>>;
  setWebRtcUnavailableMessage: React.Dispatch<React.SetStateAction<string | null>>;
  shouldUseDedicatedWebRtc: boolean;
  streamId?: string | null;
  streamType: VisualStreamType;
  webRtcConnectTimeoutRef: React.MutableRefObject<number | null>;
  webRtcClientActive: boolean;
  webRtcConnected: boolean;
  webRtcConnectedRef: React.MutableRefObject<boolean>;
  webRtcInputReliableChannelRef: React.MutableRefObject<RTCDataChannel | null>;
  webRtcInputVolatileChannelRef: React.MutableRefObject<RTCDataChannel | null>;
  webRtcInstanceTokenRef: React.MutableRefObject<number>;
  webRtcPeerRef: React.MutableRefObject<RTCPeerConnection | null>;
  webRtcPollTimerRef: React.MutableRefObject<number | null>;
  webRtcRestartTimerRef: React.MutableRefObject<number | null>;
  webRtcSessionIdRef: React.MutableRefObject<string | null>;
  webRtcSinceRef: React.MutableRefObject<number>;
  webRtcSoftRetryCountRef: React.MutableRefObject<number>;
  webRtcStartingRef: React.MutableRefObject<boolean>;
  webRtcStateKey: string | null;
  webRtcUnavailableMessage: string | null;
  webRtcVideoRef: React.RefObject<HTMLVideoElement | null>;
  workspaceId?: string | null;
  windowId?: string | null;
  windowName?: string | null;
};

export const appendScopedAgentIdToPath = (path: string, scopedAgentId: string): string => {
  if (typeof window === 'undefined') {
    return path;
  }

  const normalizedAgentId = scopedAgentId.trim();
  if (!normalizedAgentId) {
    return path;
  }

  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  if (!pathname.startsWith('/devices/')) {
    // Legacy workspace/public remote routes still resolve the backing agent
    // from authenticated scope on the server side.
    return path;
  }

  try {
    const url = new URL(path, 'http://localhost');
    if (!url.searchParams.has('agentId')) {
      url.searchParams.set('agentId', normalizedAgentId);
    }
    return `${url.pathname}${url.search}`;
  } catch {
    return path;
  }
};

export const getWebRtcViewerStopDelay = (reason: string): number => {
  switch (reason) {
    case 'viewer-disabled':
    case 'viewer-target-cleared':
      return WEBRTC_IDLE_STOP_GRACE_MS;
    default:
      return 0;
  }
};

export const buildWebRtcViewerTargetKey = ({
  browserInteractionWindowId,
  browserTabId,
  deviceId,
  desktopDisplayId,
  speakerAudioEnabled,
  viewerMicrophoneEnabled,
  sessionId,
  shouldUseDedicatedWebRtc,
  streamId,
  streamType,
  windowId,
}: {
  browserInteractionWindowId?: string | null;
  browserTabId?: string | number | null;
  deviceId?: string | null;
  desktopDisplayId?: number | null;
  speakerAudioEnabled?: boolean;
  viewerMicrophoneEnabled?: boolean;
  sessionId?: string | null;
  shouldUseDedicatedWebRtc: boolean;
  streamId?: string | null;
  streamType: VisualStreamType;
  windowId?: string | null;
}): string | null => {
  if (!shouldUseDedicatedWebRtc || !sessionId || !streamId) {
    return null;
  }

  // Key the viewer to the actual remote stream identity only.
  // Browser/window metadata can settle later during bootstrap and must not
  // tear down an in-flight viewer for the same stream.
  void browserInteractionWindowId;
  void browserTabId;
  void windowId;
  return [
    deviceId ?? '',
    sessionId,
    streamId,
    streamType,
    desktopDisplayId != null ? String(desktopDisplayId) : '',
    speakerAudioEnabled ? 'speaker:on' : 'speaker:off',
    viewerMicrophoneEnabled ? 'viewer-mic:on' : 'viewer-mic:off',
  ].join('::');
};

type StartFrameFallbackOptions = {
  agentId?: string | null;
  allowFrameFallback: boolean;
  appId?: string | null;
  browserInteractionWindowId?: string | null;
  browserTabId?: string | number | null;
  desktopDisplayId?: number | null;
  sessionId?: string | null;
  setFallbackToFrames: React.Dispatch<React.SetStateAction<boolean>>;
  setWebRtcUnavailableMessage: React.Dispatch<React.SetStateAction<string | null>>;
  streamType: VisualStreamType;
  windowId?: string | null;
  windowName?: string | null;
};

export const startFrameFallbackForStream = async ({
  allowFrameFallback,
  setFallbackToFrames,
  setWebRtcUnavailableMessage,
}: StartFrameFallbackOptions): Promise<void> => {
  if (!allowFrameFallback) {
    setFallbackToFrames(false);
    setWebRtcUnavailableMessage(
      'Live stream unavailable. The app, browser tab, or window is no longer active.'
    );
    return;
  }

  setFallbackToFrames(true);
  setWebRtcUnavailableMessage(
    'Live connection interrupted. Showing the latest captured frame while reconnecting.'
  );
};
