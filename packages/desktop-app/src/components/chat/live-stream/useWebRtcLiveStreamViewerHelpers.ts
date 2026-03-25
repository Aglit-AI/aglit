import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

import { p1_browserTools, p1_desktopTools } from '../../../generated/tool-client';
import { extractNumericId } from './visualStreamIdentity';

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
  webRtcStateKey: string | null;
  windowId?: string | null;
  windowName?: string | null;
};

export const startFrameFallbackForStream = async ({
  agentId,
  allowFrameFallback,
  appId,
  browserInteractionWindowId,
  browserTabId,
  desktopDisplayId,
  sessionId,
  setFallbackToFrames,
  setWebRtcUnavailableMessage,
  streamType,
  webRtcStateKey,
  windowId,
  windowName,
}: StartFrameFallbackOptions): Promise<void> => {
  if (!allowFrameFallback) {
    setWebRtcUnavailableMessage(
      'Live stream unavailable. The app, browser tab, or window is no longer active.'
    );
    return;
  }
  setFallbackToFrames(true);
  if (webRtcStateKey) {
    const { disableWebRtcForStream } = await import('./webRtcLiveStreamState');
    disableWebRtcForStream(webRtcStateKey);
  }
  if (!sessionId || !agentId) {
    return;
  }

  try {
    if (streamType === 'desktop' || appId === WELL_KNOWN_APP_IDS.DESKTOP) {
      await p1_desktopTools.desktop(
        {
          action: 'view',
          appId: 'desktop',
          ...(desktopDisplayId != null ? { display: desktopDisplayId } : { display: 1 }),
          visionMode: 'skip',
          fast: true,
          streamTransport: 'frames',
        } as any,
        'UI: Restart desktop stream in frame mode after WebRTC failure',
        { agentId, sessionId, source: 'user', userInitiated: true }
      );
      return;
    }

    if (streamType === 'app' && appId) {
      const numericWindowId = extractNumericId(windowId, { prefix: 'window' });
      await p1_desktopTools.desktop(
        {
          action: 'view',
          appId,
          ...(numericWindowId != null ? { windowId: numericWindowId } : {}),
          windowTitle: windowName || undefined,
          visionMode: 'skip',
          fast: true,
          streamTransport: 'frames',
        } as any,
        'UI: Restart app stream in frame mode after WebRTC failure',
        { agentId, sessionId, source: 'user', userInitiated: true }
      );
      return;
    }

    if (streamType === 'browser') {
      const browserViewArgs: Record<string, unknown> = { action: 'view' };
      if (browserInteractionWindowId) {
        browserViewArgs.windowId = browserInteractionWindowId;
      }
      if (browserTabId != null) {
        browserViewArgs.tabId = browserTabId;
      }
      await p1_browserTools.browser(
        browserViewArgs as any,
        'UI: Restart browser stream in frame mode after WebRTC failure',
        { agentId, sessionId, source: 'user', userInitiated: true }
      );
    }
  } catch (error) {
    console.warn(
      '[WebRTCLiveStreamWindow] Failed to restart frame stream after WebRTC failure:',
      error
    );
  }
};
