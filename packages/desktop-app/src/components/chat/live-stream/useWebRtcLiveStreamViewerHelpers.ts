export type UseWebRtcLiveStreamViewerOptions = {
  agentId?: string | null;
  allowFrameFallback: boolean;
  appId?: string | null;
  appName?: string | null;
  browserInteractionWindowId?: string | null;
  browserTabId?: string | number | null;
  desktopDisplayId?: number | null;
  fallbackToFrames: boolean;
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
  webRtcClientActive: boolean;
  webRtcConnectTimeoutRef: React.MutableRefObject<number | null>;
  webRtcConnectedRef: React.MutableRefObject<boolean>;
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
  try {
    const parsed = new URL(path, 'http://localhost');
    if (!parsed.searchParams.has('agentId')) {
      parsed.searchParams.set('agentId', scopedAgentId);
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    const separator = path.includes('?') ? '&' : '?';
    return `${path}${separator}agentId=${encodeURIComponent(scopedAgentId)}`;
  }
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
    setWebRtcUnavailableMessage(
      'Live stream unavailable. The app, browser tab, or window is no longer active.'
    );
    return;
  }
  setFallbackToFrames(true);
  setWebRtcUnavailableMessage('Live connection unavailable. Showing the latest frame.');
};
