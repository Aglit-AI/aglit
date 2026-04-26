import {
  getPublicChatAuthSessionId,
  getPublicRuntimeApiKey,
  getRemoteWorkspaceIdFromLocation,
} from '../../../config/api';

export const WEBRTC_IDLE_STOP_GRACE_MS = 90_000;

export type UseWebRtcLiveStreamViewerOptions = {
  agentId?: string | null;
  allowFrameFallback: boolean;
  appId?: string | null;
  appName?: string | null;
  browserInteractionWindowId?: string | null;
  browserTabId?: string | number | null;
  desktopDisplayId?: number | null;
  fallbackToFrames: boolean;
  hasVisualFrames?: boolean;
  restartNonce: number;
  sessionId?: string | null;
  setFallbackToFrames: React.Dispatch<React.SetStateAction<boolean>>;
  setRestartNonce: React.Dispatch<React.SetStateAction<number>>;
  setWebRtcBootstrapping: React.Dispatch<React.SetStateAction<boolean>>;
  setWebRtcConnected: React.Dispatch<React.SetStateAction<boolean>>;
  setWebRtcRemoteStream: React.Dispatch<React.SetStateAction<MediaStream | null>>;
  setWebRtcUnavailableMessage: React.Dispatch<React.SetStateAction<string | null>>;
  shouldUseDedicatedWebRtc: boolean;
  streamId?: string | null;
  streamType: string;
  webRtcConnectTimeoutRef: React.MutableRefObject<number | null>;
  webRtcConnectedRef: React.MutableRefObject<boolean>;
  webRtcInputReliableChannelRef: React.MutableRefObject<RTCDataChannel | null>;
  webRtcInputVolatileChannelRef: React.MutableRefObject<RTCDataChannel | null>;
  webRtcInstanceTokenRef: React.MutableRefObject<number>;
  webRtcPeerRef: React.MutableRefObject<RTCPeerConnection | null>;
  webRtcPollTimerRef: React.MutableRefObject<number | null>;
  webRtcRemoteCryptoReady: boolean;
  webRtcRestartTimerRef: React.MutableRefObject<number | null>;
  webRtcSessionIdRef: React.MutableRefObject<string | null>;
  webRtcSinceRef: React.MutableRefObject<number>;
  webRtcSoftRetryCountRef: React.MutableRefObject<number>;
  webRtcStartingRef: React.MutableRefObject<boolean>;
  webRtcStateKey: string | null;
  webRtcUnavailableMessage: string | null;
  windowId?: string | null;
  windowName?: string | null;
};

export const appendScopedAgentIdToPath = (path: string, scopedAgentId: string): string => {
  // Workspace/public remote routes resolve the agent server-side from the
  // authenticated session scope. Adding an explicit agentId query parameter
  // disables workspace bypass logic and causes 403s on stream/WebRTC routes.
  void scopedAgentId;
  return path;
};

export const getWorkspaceScopedPublicAuthHeaders = (): Record<string, string> | undefined => {
  const apiKey = getPublicRuntimeApiKey();
  if (!apiKey) {
    return undefined;
  }

  const publicChatSessionId =
    getPublicChatAuthSessionId() ??
    (() => {
      const workspaceId = getRemoteWorkspaceIdFromLocation();
      return workspaceId ? `workspace:${workspaceId}` : null;
    })();

  if (!publicChatSessionId) {
    return undefined;
  }

  return {
    'x-api-key': apiKey,
    'x-aglit-public-chat-session': publicChatSessionId,
  };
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
  desktopDisplayId,
  sessionId,
  shouldUseDedicatedWebRtc,
  streamId,
  streamType,
  windowId,
}: {
  browserInteractionWindowId?: string | null;
  browserTabId?: string | number | null;
  desktopDisplayId?: number | null;
  sessionId?: string | null;
  shouldUseDedicatedWebRtc: boolean;
  streamId?: string | null;
  streamType: string;
  windowId?: string | null;
}): string | null => {
  if (!shouldUseDedicatedWebRtc || !sessionId || !streamId) {
    return null;
  }

  return [
    sessionId,
    streamId,
    streamType,
    windowId ?? '',
    browserInteractionWindowId ?? '',
    browserTabId != null ? String(browserTabId) : '',
    desktopDisplayId != null ? String(desktopDisplayId) : '',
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
  streamType: string;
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
