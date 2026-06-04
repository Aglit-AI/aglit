/* eslint-disable max-lines */
import { useCallback, useEffect, useRef } from 'react';

import { RuntimeApiEndpoint } from '@aglit-ai/types';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { getPublicChatSessionOwnerToken, isRemoteUserChat } from '../../../config/api';
import {
  WEBRTC_HANDSHAKE_TIMEOUT_MS,
  WEBRTC_POLL_FAILURE_LIMIT,
  clearWebRtcAttemptForStream,
  disableWebRtcForStream,
  enableWebRtcForStream,
  isWebRtcDisabledForStream,
  requestWebRtcRetryForStream,
} from './webRtcLiveStreamState';
import {
  buildWebRtcViewerTargetKey,
  startFrameFallbackForStream,
  type UseWebRtcLiveStreamViewerOptions,
} from './useWebRtcLiveStreamViewerHelpers';
import {
  isMobileWebRtcClient,
  shouldTerminateWebRtcSessionOnStop,
} from './webRtcLiveStreamViewerStopPolicy';
import {
  getWebRtcVideoProgressSample,
  hasWebRtcVideoProgressAdvanced,
  type WebRtcVideoProgressSample,
} from './webRtcMediaProgress';
import {
  createWebRtcPeerConnectionConfiguration,
  getWebRtcErrorMessage,
  getWebRtcIceServerUrls,
  formatWebRtcDebugPayload,
  hasWebRtcTurnIceServer,
  isHardWebRtcPollingFailure,
  isScopedRemoteChat,
  isStaleWebRtcSessionFailure,
  isTransientWebRtcFailure,
  isUsablePeerConnection,
  isWebRtcTurnIceServerUrl,
  isWorkspaceRemoteChat,
  normalizeWebRtcIceServers,
  summarizeWebRtcIceCandidate,
  summarizeWebRtcIceServers,
  summarizeWebRtcSelectedCandidatePairs,
  waitForIceGatheringComplete,
  WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL,
  WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL,
  WEBRTC_SOFT_RETRY_DELAY_MS,
  WEBRTC_SOFT_RETRY_LIMIT,
} from './webRtcLiveStreamShared';

const ACTIVE_RECONNECT_INTERVAL_MS = 1_500;
const WEBRTC_CREATE_SESSION_TIMEOUT_MS = 20_000;
const WEBRTC_SIGNALING_REQUEST_TIMEOUT_MS = 20_000;
const WEBRTC_SIGNALING_POLL_MS = 80;
const WEBRTC_HEARTBEAT_POLL_MS = 5_000;
const WEBRTC_CONNECTED_POLL_FAILURE_BACKOFF_MS = 750;
const WEBRTC_CONNECTED_POLL_MAX_DELAY_MS = 5_000;
const WEBRTC_DISCONNECTED_RESTART_GRACE_MS = 10_000;
const WEBRTC_MEDIA_PROGRESS_GRACE_MS = 7_000;
const WEBRTC_MEDIA_PROGRESS_POLL_MS = 1_500;
const WEBRTC_MEDIA_STALLED_SAMPLE_LIMIT = 3;
const WEBRTC_VIEWER_ICE_GATHERING_TIMEOUT_MS = 4_000;
const MOBILE_WEBRTC_HANDSHAKE_TIMEOUT_MS = 65_000;
const MOBILE_WEBRTC_SIGNALING_POLL_MS = 250;
const sanitizeRemoteAnswerSdp = (sdp: string): string =>
  sdp.replace(/^a=max-message-size:.*(?:\r?\n)?/gm, '');

const getWebRtcHandshakeTimeoutMs = (): number => {
  if (isMobileWebRtcClient()) {
    return MOBILE_WEBRTC_HANDSHAKE_TIMEOUT_MS;
  }
  return WEBRTC_HANDSHAKE_TIMEOUT_MS;
};

const getWebRtcSignalingPollMs = (): number =>
  isMobileWebRtcClient() ? MOBILE_WEBRTC_SIGNALING_POLL_MS : WEBRTC_SIGNALING_POLL_MS;

const preferMobileRenderableVideoCodecs = (transceiver: RTCRtpTransceiver): void => {
  if (!isMobileWebRtcClient()) {
    return;
  }
  const capabilities =
    typeof RTCRtpReceiver !== 'undefined' && typeof RTCRtpReceiver.getCapabilities === 'function'
      ? RTCRtpReceiver.getCapabilities('video')
      : null;
  const codecs = capabilities?.codecs ?? [];
  if (!Array.isArray(codecs) || codecs.length === 0) {
    return;
  }

  const h264Codecs = codecs.filter(codec => /^video\/h264$/i.test(codec.mimeType));
  if (h264Codecs.length === 0 || typeof transceiver.setCodecPreferences !== 'function') {
    return;
  }

  type BrowserCodecCapability = RTCRtpCodec & { preferredPayloadType?: number };
  const h264PayloadTypes = new Set(
    h264Codecs
      .map(codec => (codec as BrowserCodecCapability).preferredPayloadType)
      .filter((payloadType): payloadType is number => typeof payloadType === 'number')
  );
  const h264RtxCodecs = codecs.filter(
    codec =>
      /^video\/rtx$/i.test(codec.mimeType) &&
      h264PayloadTypes.size > 0 &&
      codec.sdpFmtpLine
        ?.split(';')
        .map(part => part.trim())
        .some(part => {
          const [key, value] = part.split('=').map(token => token.trim());
          return key === 'apt' && h264PayloadTypes.has(Number(value));
        })
  );
  const remainingCodecs = codecs.filter(
    codec => !h264Codecs.includes(codec) && !h264RtxCodecs.includes(codec)
  );
  try {
    transceiver.setCodecPreferences([...h264Codecs, ...h264RtxCodecs, ...remainingCodecs]);
    console.log('[WebRTCLiveStreamWindow] Preferred H264 codecs for mobile viewer', {
      h264CodecCount: h264Codecs.length,
      h264RtxCodecCount: h264RtxCodecs.length,
      totalCodecCount: codecs.length,
    });
  } catch (error) {
    console.warn('[WebRTCLiveStreamWindow] Failed to set mobile video codec preference', error);
  }
};

const cloneIceServerWithUrl = (server: RTCIceServer, url: string): RTCIceServer => ({
  urls: url,
  ...(server.username ? { username: server.username } : {}),
  ...(server.credential ? { credential: server.credential } : {}),
  ...((server as RTCIceServer & { credentialType?: 'oauth' | 'password' }).credentialType
    ? {
        credentialType: (server as RTCIceServer & { credentialType?: 'oauth' | 'password' })
          .credentialType,
      }
    : {}),
});

const selectPreferredIceServerUrl = (
  iceServers: RTCIceServer[],
  predicate: (url: string) => boolean
): { server: RTCIceServer; url: string } | null => {
  for (const server of iceServers) {
    const url = getWebRtcIceServerUrls(server).find(predicate);
    if (url) {
      return { server, url };
    }
  }
  return null;
};

const compactMobileWebRtcIceServers = (iceServers: RTCIceServer[]): RTCIceServer[] => {
  if (!isMobileWebRtcClient()) {
    return iceServers;
  }

  const preferredUdpTurn =
    selectPreferredIceServerUrl(
      iceServers,
      url => isWebRtcTurnIceServerUrl(url) && /transport=udp/i.test(url) && /:3478\b/i.test(url)
    ) ??
    selectPreferredIceServerUrl(
      iceServers,
      url => isWebRtcTurnIceServerUrl(url) && /transport=udp/i.test(url)
    ) ??
    selectPreferredIceServerUrl(
      iceServers,
      url => isWebRtcTurnIceServerUrl(url) && !/transport=tcp/i.test(url)
    );

  const preferredTcpTurn =
    selectPreferredIceServerUrl(
      iceServers,
      url => isWebRtcTurnIceServerUrl(url) && /transport=tcp/i.test(url) && /:5349\b/i.test(url)
    ) ??
    selectPreferredIceServerUrl(
      iceServers,
      url => isWebRtcTurnIceServerUrl(url) && /transport=tcp/i.test(url) && /:443\b/i.test(url)
    ) ??
    selectPreferredIceServerUrl(
      iceServers,
      url => isWebRtcTurnIceServerUrl(url) && /transport=tcp/i.test(url)
    );

  const compactedTurnServers = [preferredUdpTurn, preferredTcpTurn]
    .filter((entry): entry is { server: RTCIceServer; url: string } => Boolean(entry))
    .filter(
      (entry, index, entries) =>
        entries.findIndex(candidate => candidate.url === entry.url) === index
    )
    .map(entry => cloneIceServerWithUrl(entry.server, entry.url));

  if (compactedTurnServers.length === 0) {
    return iceServers;
  }

  const firstStunServer = iceServers.find(server =>
    getWebRtcIceServerUrls(server).some(url => /^stuns?:/i.test(url))
  );
  return [...(firstStunServer ? [{ ...firstStunServer }] : []), ...compactedTurnServers];
};

const withWebRtcTimeout = async <T>(
  request: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number
): Promise<T> => {
  const controller = new AbortController();
  let timeoutId: number | null = null;
  try {
    return await Promise.race([
      request(controller.signal),
      new Promise<T>((_, reject) => {
        timeoutId = window.setTimeout(() => {
          controller.abort();
          reject(new Error(`WebRTC request timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId != null) {
      window.clearTimeout(timeoutId);
    }
  }
};
export const useWebRtcLiveStreamViewer = ({
  agentId,
  allowFrameFallback,
  appId,
  appName,
  browserInteractionWindowId,
  browserTabId,
  desktopDisplayId,
  fallbackToFrames,
  hasVisualFrames = false,
  restartNonce,
  sessionId,
  deviceId,
  setFallbackToFrames,
  setRestartNonce,
  setWebRtcBootstrapping,
  setWebRtcConnected,
  setWebRtcRemoteStream,
  setWebRtcUnavailableMessage,
  shouldUseDedicatedWebRtc,
  streamId,
  streamType,
  webRtcConnectTimeoutRef,
  webRtcClientActive,
  webRtcConnected,
  webRtcConnectedRef,
  webRtcInputReliableChannelRef,
  webRtcInputVolatileChannelRef,
  webRtcInstanceTokenRef,
  webRtcPeerRef,
  webRtcPollTimerRef,
  webRtcRemoteCryptoReady,
  webRtcRestartTimerRef,
  webRtcSessionIdRef,
  webRtcSinceRef,
  webRtcSoftRetryCountRef,
  webRtcStartingRef,
  webRtcStateKey,
  webRtcUnavailableMessage,
  webRtcVideoRef,
  workspaceId,
  windowId,
  windowName,
}: UseWebRtcLiveStreamViewerOptions): void => {
  const stopWebRtcViewerRef = useRef<
    ((options?: { terminateRemoteSession?: boolean; reason?: string }) => void) | null
  >(null);
  const webRtcStartTimerRef = useRef<number | null>(null);
  const viewerTargetKeyRef = useRef<string | null>(null);
  const viewerStartAttemptKeyRef = useRef<string | null>(null);
  const viewerAuthPrimedSessionRef = useRef<string | null>(null);
  const preferStableFrameFallback = false;
  const recordViewerDebugStep = useCallback(
    (step: string, extra?: Record<string, unknown>) => {
      if (typeof window === 'undefined') {
        return;
      }
      const nextEntry = {
        ts: Date.now(),
        step,
        sessionId: sessionId ?? null,
        streamId: streamId ?? null,
        peerConnectionState: webRtcPeerRef.current?.connectionState ?? null,
        peerIceConnectionState: webRtcPeerRef.current?.iceConnectionState ?? null,
        peerIceGatheringState: webRtcPeerRef.current?.iceGatheringState ?? null,
        peerSignalingState: webRtcPeerRef.current?.signalingState ?? null,
        ...(extra ?? {}),
      };
      const current = ((window as any).__aglitRemoteDesktopWebRtcDebugState ?? {}) as Record<
        string,
        unknown
      >;
      const previousSteps = Array.isArray(current.viewerSteps)
        ? (current.viewerSteps as unknown[]).slice(-19)
        : [];
      const viewerSteps = [...previousSteps, nextEntry];
      const nextDebugState = {
        ...current,
        viewerSteps,
      };
      (window as any).__aglitRemoteDesktopWebRtcDebugState = nextDebugState;
      (window as any).__AGLIT_REMOTE_DESKTOP_WEBRTC_DEBUG__ = nextDebugState;
      const nodeId = 'aglit-remote-desktop-viewer-steps';
      let node = document.getElementById(nodeId) as HTMLScriptElement | null;
      if (!node) {
        node = document.createElement('script');
        node.id = nodeId;
        node.type = 'application/json';
        document.body.appendChild(node);
      }
      node.textContent = JSON.stringify(viewerSteps);
    },
    [sessionId, streamId]
  );
  const getLiveStreamStateEntry = useCallback(
    (streamState: Record<string, any>): Record<string, unknown> | null => {
      if (!streamId) {
        return null;
      }
      const trimmedStreamId = streamId.trim();
      const directEntry =
        streamState[streamId] ??
        (trimmedStreamId !== streamId ? streamState[trimmedStreamId] : undefined);
      if (directEntry && typeof directEntry === 'object') {
        return directEntry as Record<string, unknown>;
      }

      const normalizedWindowId =
        typeof windowId === 'string' && windowId.trim().length > 0 ? windowId.trim() : null;
      const normalizedBrowserTabId =
        typeof browserTabId === 'number'
          ? String(browserTabId)
          : typeof browserTabId === 'string'
            ? browserTabId.trim()
            : null;

      for (const entry of Object.values(streamState)) {
        if (!entry || typeof entry !== 'object') {
          continue;
        }
        const entryRecord = entry as Record<string, unknown>;
        const entryStreamId =
          typeof entryRecord.streamId === 'string' ? entryRecord.streamId.trim() : null;
        if (entryStreamId && entryStreamId === trimmedStreamId) {
          return entryRecord;
        }
        const entryWindowId =
          typeof entryRecord.windowId === 'string' ? entryRecord.windowId.trim() : null;
        const entryTabId = typeof entryRecord.tabId === 'string' ? entryRecord.tabId.trim() : null;
        if (
          (normalizedWindowId &&
            (entryWindowId === normalizedWindowId || entryTabId === normalizedWindowId)) ||
          (normalizedBrowserTabId && entryTabId === normalizedBrowserTabId)
        ) {
          return entryRecord;
        }
      }
      return null;
    },
    [browserTabId, streamId, windowId]
  );

  const assertLiveStreamReadyForWebRtc = useCallback(async () => {
    if (!sessionId || !streamId || !webRtcRemoteCryptoReady) {
      return;
    }
    if (isScopedRemoteChat() && streamType === 'desktop') {
      return;
    }
    const targetSessionId = sessionId;
    if (isWorkspaceRemoteChat()) {
      return;
    }
    const targetAgentId =
      typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : null;
    if (!targetAgentId) {
      throw new Error('Agent ID is required before attaching desktop stream.');
    }
    const streamState = await getRuntimeAPI().getLiveStreamState(
      targetSessionId,
      targetAgentId,
      workspaceId ?? undefined
    );
    if (!streamState || typeof streamState !== 'object') {
      throw new Error(
        'Live stream metadata unavailable: stream state endpoint returned no stream entries'
      );
    }

    const normalizedState =
      typeof (streamState as Record<string, any>).snapshots === 'object' &&
      (streamState as Record<string, any>).snapshots != null
        ? (streamState as Record<string, any>).snapshots
        : (streamState as Record<string, any>);
    const streamRecord = getLiveStreamStateEntry(normalizedState);
    if (!streamRecord) {
      throw new Error(`WebRTC stream not ready: stream ${streamId} not found in live-stream state`);
    }

    const status =
      typeof streamRecord.status === 'string' ? streamRecord.status.trim().toLowerCase() : '';
    const recordFrames = Array.isArray((streamRecord as { frames?: unknown[] }).frames)
      ? ((streamRecord as { frames: unknown[] }).frames ?? [])
      : [];
    const hasRecordFrames = recordFrames.length > 0;
    const isVisualStreamType =
      streamType === 'desktop' || streamType === 'app' || streamType === 'browser';
    if (status === 'error') {
      throw new Error(`WebRTC stream not ready: stream ${streamId} is ${status}`);
    }
    if (status === 'ended' && !(isVisualStreamType && hasRecordFrames)) {
      throw new Error(`WebRTC stream not ready: stream ${streamId} is ${status}`);
    }
  }, [
    agentId,
    getLiveStreamStateEntry,
    sessionId,
    streamId,
    streamType,
    workspaceId,
    webRtcRemoteCryptoReady,
  ]);

  const stopWebRtcViewer = useCallback(
    (options?: { terminateRemoteSession?: boolean; reason?: string }) => {
      const nextSessionId = webRtcSessionIdRef.current;
      const stopReason = options?.reason ?? 'unspecified';
      const shouldTerminateRemoteSession = shouldTerminateWebRtcSessionOnStop(
        stopReason,
        options?.terminateRemoteSession
      );
      if (nextSessionId || webRtcPeerRef.current || webRtcStartingRef.current) {
        console.log('[WebRTCLiveStreamWindow] Stopping WebRTC viewer', {
          sessionId,
          streamId,
          webrtcSessionId: nextSessionId,
          stopReason,
          terminateRemoteSession: shouldTerminateRemoteSession,
        });
        recordViewerDebugStep('stop-viewer', {
          webrtcSessionId: nextSessionId,
          stopReason,
          terminateRemoteSession: shouldTerminateRemoteSession,
        });
      }
      webRtcInstanceTokenRef.current += 1;
      webRtcStartingRef.current = false;
      if (webRtcPollTimerRef.current != null) {
        window.clearTimeout(webRtcPollTimerRef.current);
        webRtcPollTimerRef.current = null;
      }
      if (webRtcConnectTimeoutRef.current != null) {
        window.clearTimeout(webRtcConnectTimeoutRef.current);
        webRtcConnectTimeoutRef.current = null;
      }
      if (webRtcRestartTimerRef.current != null) {
        window.clearTimeout(webRtcRestartTimerRef.current);
        webRtcRestartTimerRef.current = null;
      }
      if (webRtcStartTimerRef.current != null) {
        window.clearTimeout(webRtcStartTimerRef.current);
        webRtcStartTimerRef.current = null;
      }
      try {
        webRtcInputReliableChannelRef.current?.close();
      } catch {
        // ignore
      }
      try {
        webRtcInputVolatileChannelRef.current?.close();
      } catch {
        // ignore
      }
      webRtcInputReliableChannelRef.current = null;
      webRtcInputVolatileChannelRef.current = null;
      webRtcSessionIdRef.current = null;
      webRtcSinceRef.current = 0;
      viewerStartAttemptKeyRef.current = null;
      // Browser viewers can rerender during healthy reconnects, so soft retries keep
      // their signaling session. Hard stops delete it so the desktop host can stop capture.
      const cleanupAgentId =
        typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : null;
      if (shouldTerminateRemoteSession && sessionId && nextSessionId && cleanupAgentId) {
        void getRuntimeAPI()
          .requestEndpoint(RuntimeApiEndpoint.DELETE_REMOTE_DESKTOP_WEB_RTC_SESSION, {
            input: {
              sessionId,
              webrtcSessionId: nextSessionId,
              agentId: cleanupAgentId,
            },
            query: {
              agentId: cleanupAgentId,
              ...(workspaceId ? { workspaceId } : {}),
            },
          })
          .catch(error => {
            console.warn(
              '[WebRTCLiveStreamWindow] Failed to terminate WebRTC session during cleanup:',
              error
            );
          });
      }
      try {
        webRtcPeerRef.current?.close();
      } catch {
        // ignore
      }
      webRtcPeerRef.current = null;
      webRtcConnectedRef.current = false;
      setWebRtcBootstrapping(false);
      setWebRtcConnected(false);
      setWebRtcRemoteStream(null);
    },
    [
      setWebRtcBootstrapping,
      setWebRtcConnected,
      setWebRtcRemoteStream,
      webRtcConnectTimeoutRef,
      webRtcConnectedRef,
      webRtcInstanceTokenRef,
      webRtcPeerRef,
      webRtcPollTimerRef,
      webRtcRestartTimerRef,
      webRtcSessionIdRef,
      webRtcSinceRef,
      webRtcStartingRef,
      sessionId,
      agentId,
      recordViewerDebugStep,
      streamType,
      workspaceId,
    ]
  );

  const isCurrentWebRtcInstance = useCallback(
    (instanceToken: number, peer?: RTCPeerConnection | null): boolean => {
      if (instanceToken !== webRtcInstanceTokenRef.current) {
        return false;
      }
      if (peer && peer !== webRtcPeerRef.current) {
        return false;
      }
      return isUsablePeerConnection(peer ?? webRtcPeerRef.current);
    },
    [webRtcInstanceTokenRef, webRtcPeerRef]
  );

  const scheduleWebRtcRestart = useCallback(
    (error: unknown, source: 'startup' | 'poll'): boolean => {
      if (preferStableFrameFallback) {
        return false;
      }
      if (!shouldUseDedicatedWebRtc || fallbackToFrames || !isTransientWebRtcFailure(error)) {
        return false;
      }
      if (webRtcSoftRetryCountRef.current >= WEBRTC_SOFT_RETRY_LIMIT) {
        return false;
      }

      webRtcSoftRetryCountRef.current += 1;
      const attemptNumber = webRtcSoftRetryCountRef.current;
      stopWebRtcViewer({ reason: `soft-retry-${source}` });
      setWebRtcUnavailableMessage(null);
      setWebRtcBootstrapping(true);
      webRtcRestartTimerRef.current = window.setTimeout(() => {
        webRtcRestartTimerRef.current = null;
        clearWebRtcAttemptForStream(webRtcStateKey);
        if (!isWebRtcDisabledForStream(webRtcStateKey)) {
          setRestartNonce(value => value + 1);
          return;
        }
        enableWebRtcForStream(webRtcStateKey);
        setFallbackToFrames(false);
        setRestartNonce(value => value + 1);
      }, WEBRTC_SOFT_RETRY_DELAY_MS * attemptNumber);
      console.warn(
        `[WebRTCLiveStreamWindow] Retrying WebRTC viewer after ${source} failure (attempt ${attemptNumber}/${WEBRTC_SOFT_RETRY_LIMIT}):`,
        getWebRtcErrorMessage(error) || error
      );
      return true;
    },
    [
      fallbackToFrames,
      setFallbackToFrames,
      setWebRtcBootstrapping,
      setWebRtcUnavailableMessage,
      setRestartNonce,
      shouldUseDedicatedWebRtc,
      stopWebRtcViewer,
      preferStableFrameFallback,
      webRtcRestartTimerRef,
      webRtcSoftRetryCountRef,
      webRtcStateKey,
    ]
  );

  const startFrameFallbackForCurrentStream = useCallback(async () => {
    if (preferStableFrameFallback) {
      disableWebRtcForStream(webRtcStateKey);
      clearWebRtcAttemptForStream(webRtcStateKey);
    }
    await startFrameFallbackForStream({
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
      windowId,
      windowName,
    });
  }, [
    agentId,
    allowFrameFallback,
    appId,
    browserInteractionWindowId,
    browserTabId,
    desktopDisplayId,
    preferStableFrameFallback,
    sessionId,
    setFallbackToFrames,
    setWebRtcUnavailableMessage,
    streamType,
    webRtcStateKey,
    windowId,
    windowName,
    webRtcStartTimerRef,
  ]);

  const startWebRtcViewer = useCallback(async () => {
    if (
      !webRtcClientActive ||
      !shouldUseDedicatedWebRtc ||
      fallbackToFrames ||
      !sessionId ||
      !streamId ||
      !webRtcRemoteCryptoReady
    ) {
      console.log(
        '[WebRTCLiveStreamWindow] Skipping WebRTC viewer start because prerequisites are not met',
        {
          shouldUseDedicatedWebRtc,
          fallbackToFrames,
          webRtcClientActive,
          sessionId,
          streamId,
          webRtcRemoteCryptoReady,
          hasPeer: Boolean(webRtcPeerRef.current),
          hasWebRtcSessionId: Boolean(webRtcSessionIdRef.current),
          isStarting: webRtcStartingRef.current,
        }
      );
      return;
    }
    if (webRtcStartingRef.current || webRtcPeerRef.current || webRtcSessionIdRef.current) {
      console.log(
        '[WebRTCLiveStreamWindow] Skipping WebRTC viewer start because a viewer is already active',
        {
          sessionId,
          streamId,
          webRtcSessionId: webRtcSessionIdRef.current,
          hasPeer: Boolean(webRtcPeerRef.current),
          isStarting: webRtcStartingRef.current,
        }
      );
      return;
    }
    recordViewerDebugStep('start-requested', {
      fallbackToFrames,
      shouldUseDedicatedWebRtc,
      webRtcRemoteCryptoReady,
    });
    stopWebRtcViewer();
    const instanceToken = webRtcInstanceTokenRef.current;
    webRtcStartingRef.current = true;
    setWebRtcBootstrapping(true);
    setWebRtcUnavailableMessage(null);
    const sessionPathBase = `/chats/${encodeURIComponent(sessionId)}/remote-desktop/webrtc/sessions`;
    const targetAgentId =
      typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : null;
    if (!targetAgentId) {
      webRtcStartingRef.current = false;
      setWebRtcBootstrapping(false);
      setWebRtcUnavailableMessage('Agent ID is required to start the live stream.');
      return;
    }
    const scopedQuery = {
      ...(workspaceId ? { workspaceId } : {}),
      agentId: targetAgentId,
    };
    const clearStaleStartupLock = (): void => {
      if (instanceToken !== webRtcInstanceTokenRef.current) {
        if (!webRtcPeerRef.current && !webRtcSessionIdRef.current) {
          webRtcStartingRef.current = false;
          setWebRtcBootstrapping(false);
        }
      }
    };

    try {
      const hasScopedOwnerToken = Boolean(getPublicChatSessionOwnerToken(sessionId));
      if (
        isScopedRemoteChat() &&
        !isWorkspaceRemoteChat() &&
        viewerAuthPrimedSessionRef.current !== sessionId &&
        !hasScopedOwnerToken
      ) {
        try {
          await getRuntimeAPI().checkAuth(sessionId, workspaceId ?? undefined);
          viewerAuthPrimedSessionRef.current = sessionId;
        } catch (error) {
          if (!getPublicChatSessionOwnerToken(sessionId)) {
            console.warn(
              '[WebRTCLiveStreamWindow] Failed to prime scoped auth before WebRTC create:',
              error
            );
          }
        }
      } else if (hasScopedOwnerToken) {
        viewerAuthPrimedSessionRef.current = sessionId;
      }
      if (hasVisualFrames) {
        console.log(
          '[WebRTCLiveStreamWindow] Skipping live stream readiness check because frames already exist',
          {
            sessionId,
            streamId,
          }
        );
        recordViewerDebugStep('skip-readiness-check-existing-frames');
      } else {
        console.log(
          '[WebRTCLiveStreamWindow] Verifying live stream readiness before WebRTC create',
          {
            sessionId,
            streamId,
          }
        );
        recordViewerDebugStep('before-readiness-check');
        await assertLiveStreamReadyForWebRtc();
        console.log(
          '[WebRTCLiveStreamWindow] Live stream readiness confirmed before WebRTC create',
          {
            sessionId,
            streamId,
          }
        );
        recordViewerDebugStep('after-readiness-check');
      }

      const createPath = sessionPathBase;
      console.log('[WebRTCLiveStreamWindow] Creating WebRTC viewer session', {
        sessionId,
        streamId,
        createPath,
        streamType,
        appId: appId ?? null,
        appName: appName ?? null,
        windowId: windowId ?? null,
        windowName: windowName ?? null,
        desktopDisplayId: desktopDisplayId ?? null,
      });
      recordViewerDebugStep('before-create-session', {
        createPath,
      });
      const createBody = await withWebRtcTimeout(
        signal =>
          getRuntimeAPI().requestEndpoint(
            RuntimeApiEndpoint.CREATE_REMOTE_DESKTOP_WEB_RTC_SESSION,
            {
              input: {
                sessionId,
                streamId,
                streamType,
                ...(appId ? { appId } : {}),
                ...(appName ? { appName } : {}),
                ...(typeof windowName === 'string' && windowName.trim().length > 0
                  ? { windowTitle: windowName.trim() }
                  : {}),
                ...(typeof windowId === 'string' && windowId.trim().length > 0 ? { windowId } : {}),
                ...(desktopDisplayId != null ? { displayId: desktopDisplayId } : {}),
                agentId: targetAgentId,
              },
              query: scopedQuery,
              signal,
            }
          ),
        WEBRTC_CREATE_SESSION_TIMEOUT_MS
      );
      const webrtcSessionId =
        typeof createBody?.sessionId === 'string' ? createBody.sessionId : null;
      if (!webrtcSessionId) {
        throw new Error('viewer session id missing');
      }
      const rawIceServers = normalizeWebRtcIceServers((createBody as any)?.iceServers);
      const iceServers = compactMobileWebRtcIceServers(rawIceServers);
      console.log('[WebRTCLiveStreamWindow] Created WebRTC viewer session', {
        sessionId,
        streamId,
        webrtcSessionId,
        iceServers: summarizeWebRtcIceServers(iceServers),
        compactedMobileIceServers:
          isMobileWebRtcClient() && hasWebRtcTurnIceServer(rawIceServers)
            ? summarizeWebRtcIceServers(rawIceServers).length !==
              summarizeWebRtcIceServers(iceServers).length
            : false,
      });
      recordViewerDebugStep('after-session-create', { webrtcSessionId });
      webRtcSessionIdRef.current = webrtcSessionId;
      if (typeof window !== 'undefined' && !isRemoteUserChat() && !isScopedRemoteChat()) {
        const eventDetail = {
          type: 'remote_desktop_webrtc_request',
          data: {
            streamId,
            webrtcSessionId,
            chatSessionId: sessionId,
            agentId: targetAgentId,
            iceServers,
            streamType,
            ...(appId ? { appId } : {}),
            ...(appName ? { appName } : {}),
            ...(typeof windowName === 'string' && windowName.trim().length > 0
              ? { windowTitle: windowName.trim() }
              : {}),
            ...(typeof windowId === 'string' && windowId.trim().length > 0 ? { windowId } : {}),
            ...(desktopDisplayId != null ? { displayId: desktopDisplayId } : {}),
          },
          sessionId,
        };
        window.dispatchEvent(
          new CustomEvent(`aglit-session-event-${sessionId}`, {
            detail: {
              type: 'remote_desktop_webrtc_request',
              data: eventDetail.data,
            },
          })
        );
        window.dispatchEvent(
          new CustomEvent('aglit-remote-desktop-webrtc-request', {
            detail: eventDetail,
          })
        );
      }

      console.log('[WebRTCLiveStreamWindow] Creating viewer peer connection', {
        sessionId,
        streamId,
        webrtcSessionId,
        iceServers: summarizeWebRtcIceServers(iceServers),
      });
      const peer = new RTCPeerConnection(createWebRtcPeerConnectionConfiguration(iceServers));
      webRtcPeerRef.current = peer;
      const reliableInputChannel = peer.createDataChannel(WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL, {
        ordered: true,
      });
      const volatileInputChannel = peer.createDataChannel(WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL, {
        ordered: false,
        maxRetransmits: 0,
      });
      webRtcInputReliableChannelRef.current = reliableInputChannel;
      webRtcInputVolatileChannelRef.current = volatileInputChannel;

      let hasRemoteVideoTrack = false;

      const hasOpenInputChannel = (): boolean =>
        webRtcInputReliableChannelRef.current?.readyState === 'open' ||
        webRtcInputVolatileChannelRef.current?.readyState === 'open';

      const hasEstablishedRemoteVideo = (): boolean => {
        if (hasRemoteVideoTrack) {
          return true;
        }
        return peer
          .getReceivers()
          .some(
            receiver => receiver.track?.kind === 'video' && receiver.track.readyState !== 'ended'
          );
      };

      const markInteractiveConnectionReady = (): void => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        if (!hasEstablishedRemoteVideo()) {
          return;
        }
        if (webRtcConnectTimeoutRef.current != null) {
          window.clearTimeout(webRtcConnectTimeoutRef.current);
          webRtcConnectTimeoutRef.current = null;
        }
        webRtcStartingRef.current = false;
        webRtcConnectedRef.current = true;
        setWebRtcConnected(true);
        setWebRtcBootstrapping(false);
        setWebRtcUnavailableMessage(null);
      };

      const markMediaConnectionReady = (): void => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        if (!hasEstablishedRemoteVideo()) {
          return;
        }
        if (webRtcConnectTimeoutRef.current != null) {
          window.clearTimeout(webRtcConnectTimeoutRef.current);
          webRtcConnectTimeoutRef.current = null;
        }
        webRtcStartingRef.current = false;
        webRtcConnectedRef.current = true;
        setWebRtcConnected(true);
        setWebRtcBootstrapping(false);
        setWebRtcUnavailableMessage(null);
      };

      const restartDisconnectedPeer = (reason: string): void => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        const reconnectError = new Error(reason);
        if (scheduleWebRtcRestart(reconnectError, 'poll')) {
          return;
        }
        webRtcStartingRef.current = false;
        setWebRtcBootstrapping(false);
        stopWebRtcViewer({ reason: 'peer-connection-failed' });
        void startFrameFallbackForCurrentStream();
      };

      const installInputChannelDiagnostics = (
        label: string,
        channel: RTCDataChannel,
        kind: 'reliable' | 'volatile'
      ) => {
        channel.onopen = () => {
          if (!isCurrentWebRtcInstance(instanceToken, peer)) {
            return;
          }
          if (
            peer.connectionState === 'connected' ||
            peer.iceConnectionState === 'connected' ||
            peer.iceConnectionState === 'completed'
          ) {
            markInteractiveConnectionReady();
          }
          console.log('[WebRTCLiveStreamWindow] Input data channel opened', {
            label,
            kind,
            sessionId,
            streamId,
            webrtcSessionId,
          });
          recordViewerDebugStep('input-channel-open', {
            label,
            kind,
            webrtcSessionId,
          });
        };
        channel.onclose = () => {
          if (
            (kind === 'reliable' ? webRtcInputReliableChannelRef : webRtcInputVolatileChannelRef)
              .current === channel
          ) {
            (kind === 'reliable'
              ? webRtcInputReliableChannelRef
              : webRtcInputVolatileChannelRef
            ).current = null;
          }
        };
        channel.onerror = error => {
          console.warn('[WebRTCLiveStreamWindow] Input data channel error', {
            label,
            kind,
            sessionId,
            streamId,
            webrtcSessionId,
            error,
          });
        };
      };
      installInputChannelDiagnostics(
        WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL,
        reliableInputChannel,
        'reliable'
      );
      installInputChannelDiagnostics(
        WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL,
        volatileInputChannel,
        'volatile'
      );
      let viewerCandidateCount = 0;
      let remoteCandidateCount = 0;
      const pendingRemoteIceCandidates: RTCIceCandidateInit[] = [];

      const flushPendingRemoteIceCandidates = async (): Promise<void> => {
        if (!isCurrentWebRtcInstance(instanceToken, peer) || !peer.currentRemoteDescription) {
          return;
        }
        while (pendingRemoteIceCandidates.length > 0) {
          const candidate = pendingRemoteIceCandidates.shift();
          if (!candidate) {
            continue;
          }
          await peer.addIceCandidate(candidate).catch(error => {
            console.warn(
              '[WebRTCLiveStreamWindow] Failed to apply queued remote ICE candidate:',
              error
            );
          });
        }
      };

      const videoTransceiver = peer.addTransceiver('video', { direction: 'recvonly' });
      preferMobileRenderableVideoCodecs(videoTransceiver);

      peer.onicegatheringstatechange = () => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        console.log('[WebRTCLiveStreamWindow] ICE gathering state changed', {
          sessionId,
          streamId,
          webrtcSessionId,
          iceGatheringState: peer.iceGatheringState,
        });
      };

      peer.onicecandidateerror = event => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        console.warn(
          '[WebRTCLiveStreamWindow] ICE candidate error',
          formatWebRtcDebugPayload({
            sessionId,
            streamId,
            webrtcSessionId,
            address: event.address ?? null,
            port: event.port ?? null,
            url: event.url ?? null,
            errorCode: event.errorCode,
            errorText: event.errorText,
            iceConnectionState: peer.iceConnectionState,
            connectionState: peer.connectionState,
          })
        );
        recordViewerDebugStep('ice-candidate-error', {
          webrtcSessionId,
          url: event.url ?? null,
          errorCode: event.errorCode,
          errorText: event.errorText,
        });
      };

      peer.oniceconnectionstatechange = () => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        if (
          (peer.iceConnectionState === 'connected' || peer.iceConnectionState === 'completed') &&
          hasEstablishedRemoteVideo()
        ) {
          markMediaConnectionReady();
          if (hasOpenInputChannel()) {
            markInteractiveConnectionReady();
          }
        }
        if (peer.iceConnectionState === 'failed' || peer.iceConnectionState === 'closed') {
          webRtcConnectedRef.current = false;
          setWebRtcConnected(false);
          restartDisconnectedPeer(`ice connection ${peer.iceConnectionState}`);
        }
        console.log('[WebRTCLiveStreamWindow] ICE connection state changed', {
          sessionId,
          streamId,
          webrtcSessionId,
          iceConnectionState: peer.iceConnectionState,
        });
        recordViewerDebugStep('ice-state-change', {
          webrtcSessionId,
          iceConnectionState: peer.iceConnectionState,
          connectionState: peer.connectionState,
        });
        if (peer.iceConnectionState === 'failed' || peer.iceConnectionState === 'disconnected') {
          void summarizeWebRtcSelectedCandidatePairs(peer)
            .then(selectedCandidatePairs => {
              console.warn(
                '[WebRTCLiveStreamWindow] ICE candidate pair diagnostics',
                formatWebRtcDebugPayload({
                  sessionId,
                  streamId,
                  webrtcSessionId,
                  iceConnectionState: peer.iceConnectionState,
                  connectionState: peer.connectionState,
                  viewerCandidateCount,
                  remoteCandidateCount,
                  pendingRemoteCandidateCount: pendingRemoteIceCandidates.length,
                  selectedCandidatePairs,
                })
              );
            })
            .catch(error => {
              console.warn('[WebRTCLiveStreamWindow] Failed to collect ICE stats', {
                sessionId,
                streamId,
                webrtcSessionId,
                error,
              });
            });
        }
      };

      peer.onconnectionstatechange = () => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        if (peer.connectionState === 'connected') {
          if (hasEstablishedRemoteVideo()) {
            markMediaConnectionReady();
            if (hasOpenInputChannel()) {
              markInteractiveConnectionReady();
            }
          }
        } else if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
          webRtcConnectedRef.current = false;
          setWebRtcConnected(false);
        }
        console.log('[WebRTCLiveStreamWindow] Peer connection state changed', {
          sessionId,
          streamId,
          webrtcSessionId,
          connectionState: peer.connectionState,
        });
        recordViewerDebugStep('peer-state-change', {
          webrtcSessionId,
          connectionState: peer.connectionState,
          iceConnectionState: peer.iceConnectionState,
        });
        if (
          peer.connectionState === 'failed' ||
          peer.connectionState === 'closed' ||
          peer.iceConnectionState === 'failed'
        ) {
          webRtcStartingRef.current = false;
          setWebRtcBootstrapping(false);
          if (
            scheduleWebRtcRestart(new Error(`peer connection ${peer.connectionState}`), 'startup')
          ) {
            return;
          }
          stopWebRtcViewer({ reason: 'peer-connection-failed' });
          void startFrameFallbackForCurrentStream();
        } else if (peer.connectionState === 'disconnected') {
          window.setTimeout(() => {
            if (
              isCurrentWebRtcInstance(instanceToken, peer) &&
              peer.connectionState === 'disconnected'
            ) {
              restartDisconnectedPeer('peer connection disconnected');
            }
          }, WEBRTC_DISCONNECTED_RESTART_GRACE_MS);
        }
      };

      peer.ontrack = event => {
        if (instanceToken !== webRtcInstanceTokenRef.current) {
          return;
        }
        const [remoteStream] = event.streams;
        const stream = remoteStream || new MediaStream(event.track ? [event.track] : []);
        if (!stream || (stream.getTracks?.().length ?? 0) === 0) {
          console.warn(
            '[WebRTCLiveStreamWindow] Ignoring track event without remote media stream',
            {
              sessionId,
              streamId,
              webrtcSessionId,
              trackKind: event.track?.kind ?? null,
              streamCount: Array.isArray(event.streams) ? event.streams.length : 0,
            }
          );
          return;
        }
        if (event.track.kind === 'video') {
          hasRemoteVideoTrack = true;
        }
        console.log('[WebRTCLiveStreamWindow] Received remote media track', {
          sessionId,
          streamId,
          webrtcSessionId,
          trackKind: event.track?.kind ?? null,
          streamCount: Array.isArray(event.streams) ? event.streams.length : 0,
          streamTrackCount: stream.getTracks?.().length ?? 0,
        });
        recordViewerDebugStep('remote-track', {
          webrtcSessionId,
          trackKind: event.track?.kind ?? null,
          streamCount: Array.isArray(event.streams) ? event.streams.length : 0,
          streamTrackCount: stream.getTracks?.().length ?? 0,
        });
        webRtcSoftRetryCountRef.current = 0;
        enableWebRtcForStream(webRtcStateKey);
        clearWebRtcAttemptForStream(webRtcStateKey);
        setWebRtcUnavailableMessage(null);
        setWebRtcRemoteStream(stream);
        if (
          peer.connectionState === 'connected' ||
          peer.iceConnectionState === 'connected' ||
          peer.iceConnectionState === 'completed'
        ) {
          markMediaConnectionReady();
          if (hasOpenInputChannel()) {
            markInteractiveConnectionReady();
          }
        }
      };

      peer.onicecandidate = event => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        if (!event.candidate || !webRtcSessionIdRef.current) {
          if (!event.candidate) {
            console.log('[WebRTCLiveStreamWindow] Finished emitting viewer ICE candidates', {
              sessionId,
              streamId,
              webrtcSessionId: webRtcSessionIdRef.current,
              viewerCandidateCount,
            });
          }
          return;
        }
        viewerCandidateCount += 1;
        console.log('[WebRTCLiveStreamWindow] Emitting viewer ICE candidate', {
          sessionId,
          streamId,
          webrtcSessionId: webRtcSessionIdRef.current,
          viewerCandidateCount,
          candidate: summarizeWebRtcIceCandidate(event.candidate),
        });
        void getRuntimeAPI()
          .requestEndpoint(RuntimeApiEndpoint.ADD_REMOTE_DESKTOP_WEB_RTC_ICE_CANDIDATE, {
            input: {
              sessionId,
              webrtcSessionId: webRtcSessionIdRef.current,
              agentId: targetAgentId,
              from: 'viewer',
              candidate: event.candidate.toJSON(),
            },
            query: scopedQuery,
          })
          .catch(error => {
            if (!isCurrentWebRtcInstance(instanceToken, peer)) {
              return;
            }
            console.warn('[WebRTCLiveStreamWindow] Failed to submit viewer ICE candidate:', error);
          });
      };

      const offer = await peer.createOffer();
      recordViewerDebugStep('after-create-offer', {
        webrtcSessionId,
        hasOfferSdp: Boolean(offer?.sdp),
      });
      if (!isUsablePeerConnection(peer)) {
        clearStaleStartupLock();
        return;
      }
      console.log('[WebRTCLiveStreamWindow] Setting local WebRTC offer', {
        sessionId,
        streamId,
        webrtcSessionId,
      });
      recordViewerDebugStep('before-set-local-description', { webrtcSessionId });
      await peer.setLocalDescription(offer);
      recordViewerDebugStep('after-set-local-description', {
        webrtcSessionId,
        hasLocalDescription: Boolean(peer.localDescription?.sdp),
      });
      await waitForIceGatheringComplete(peer, {
        timeoutMs: WEBRTC_VIEWER_ICE_GATHERING_TIMEOUT_MS,
        sessionId,
        streamId,
        webrtcSessionId,
      });
      if (!isUsablePeerConnection(peer)) {
        clearStaleStartupLock();
        return;
      }
      recordViewerDebugStep('after-local-description-ready-for-offer', {
        webrtcSessionId,
        iceGatheringState: peer.iceGatheringState,
        hasLocalDescription: Boolean(peer.localDescription?.sdp),
      });
      if (!isUsablePeerConnection(peer)) {
        clearStaleStartupLock();
        return;
      }
      const localOffer = peer.localDescription;
      const offerSdp = localOffer?.sdp ?? offer.sdp;
      if (!offerSdp) {
        throw new Error('Failed to create WebRTC offer SDP');
      }

      console.log('[WebRTCLiveStreamWindow] Submitting local WebRTC offer', {
        sessionId,
        streamId,
        webrtcSessionId,
        hasLocalDescription: Boolean(offerSdp),
      });
      recordViewerDebugStep('before-offer-submit', {
        webrtcSessionId,
        hasLocalDescription: Boolean(offerSdp),
      });
      await withWebRtcTimeout(
        signal =>
          getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.SET_REMOTE_DESKTOP_WEB_RTC_OFFER, {
            input: {
              sessionId,
              webrtcSessionId,
              agentId: targetAgentId,
              from: 'viewer',
              sdp: offerSdp,
            },
            query: scopedQuery,
            signal,
          }),
        WEBRTC_SIGNALING_REQUEST_TIMEOUT_MS
      );
      recordViewerDebugStep('after-offer-submit', { webrtcSessionId });
      if (!isUsablePeerConnection(peer)) {
        clearStaleStartupLock();
        return;
      }
      console.log('[WebRTCLiveStreamWindow] Starting WebRTC answer poll loop', {
        sessionId,
        streamId,
        webrtcSessionId,
      });

      const handshakeTimeoutMs = getWebRtcHandshakeTimeoutMs();
      webRtcConnectTimeoutRef.current = window.setTimeout(() => {
        if (instanceToken !== webRtcInstanceTokenRef.current) {
          return;
        }
        if (hasEstablishedRemoteVideo()) {
          markInteractiveConnectionReady();
          return;
        }
        if (!webRtcConnectedRef.current) {
          webRtcStartingRef.current = false;
          setWebRtcBootstrapping(false);
          const timeoutError = new Error('WebRTC handshake timed out waiting for remote track');
          console.warn(
            '[WebRTCLiveStreamWindow] WebRTC handshake timed out waiting for remote track',
            {
              sessionId,
              streamId,
              webrtcSessionId: webRtcSessionIdRef.current,
              signalingState: peer.signalingState,
              iceGatheringState: peer.iceGatheringState,
              iceConnectionState: peer.iceConnectionState,
              connectionState: peer.connectionState,
              handshakeTimeoutMs,
            }
          );
          recordViewerDebugStep('handshake-timeout', {
            webrtcSessionId: webRtcSessionIdRef.current,
            signalingState: peer.signalingState,
            iceGatheringState: peer.iceGatheringState,
            iceConnectionState: peer.iceConnectionState,
            connectionState: peer.connectionState,
            handshakeTimeoutMs,
          });
          if (scheduleWebRtcRestart(timeoutError, 'startup')) {
            return;
          }
          if (!allowFrameFallback) {
            setWebRtcUnavailableMessage(
              'Live stream unavailable. The app, browser tab, or window is no longer active.'
            );
            stopWebRtcViewer({ reason: 'handshake-timeout' });
            return;
          }
          stopWebRtcViewer({ reason: 'handshake-timeout' });
          void startFrameFallbackForCurrentStream();
        }
      }, handshakeTimeoutMs);

      webRtcSinceRef.current = 0;
      let consecutivePollFailures = 0;
      const pollEvents = async (): Promise<void> => {
        if (
          !isCurrentWebRtcInstance(instanceToken, peer) ||
          !webRtcSessionIdRef.current ||
          !webRtcPeerRef.current
        ) {
          return;
        }
        const activeWebRtcSessionId = webRtcSessionIdRef.current;
        let shouldScheduleNextPoll = true;
        let nextPollDelayMs = getWebRtcSignalingPollMs();
        try {
          const payload = await withWebRtcTimeout(
            signal =>
              getRuntimeAPI().requestEndpoint(
                RuntimeApiEndpoint.GET_REMOTE_DESKTOP_WEB_RTC_EVENTS,
                {
                  input: {
                    sessionId,
                    webrtcSessionId: activeWebRtcSessionId,
                    agentId: targetAgentId,
                    role: 'viewer',
                    since: webRtcSinceRef.current,
                  },
                  query: scopedQuery,
                  cache: 'no-store',
                  signal,
                }
              ),
            WEBRTC_SIGNALING_REQUEST_TIMEOUT_MS
          );
          consecutivePollFailures = 0;
          const events = Array.isArray(payload?.events) ? payload.events : [];
          if (events.length > 0) {
            recordViewerDebugStep('signaling-events', {
              webrtcSessionId: activeWebRtcSessionId,
              eventCount: events.length,
              eventTypes: events.map(event =>
                typeof (event as any)?.type === 'string' ? (event as any).type : 'unknown'
              ),
              hostErrors: events
                .filter(event => (event as any)?.type === 'error')
                .map(event => {
                  const payload = (event as any)?.payload;
                  if (!payload || typeof payload !== 'object') {
                    return { message: null, code: null, recoverable: null };
                  }
                  return {
                    message:
                      typeof (payload as any).message === 'string'
                        ? (payload as any).message
                        : null,
                    code: typeof (payload as any).code === 'string' ? (payload as any).code : null,
                    recoverable:
                      typeof (payload as any).recoverable === 'boolean'
                        ? (payload as any).recoverable
                        : null,
                  };
                }),
            });
          }
          for (const signalEvent of events) {
            const ts =
              typeof (signalEvent as any)?.timestamp === 'number'
                ? (signalEvent as any).timestamp
                : webRtcSinceRef.current;
            webRtcSinceRef.current = Math.max(webRtcSinceRef.current, ts);

            if (
              (signalEvent as any)?.type === 'answer' &&
              (signalEvent as any)?.payload?.sdp &&
              !peer.currentRemoteDescription &&
              isCurrentWebRtcInstance(instanceToken, peer)
            ) {
              const rawSdp = String((signalEvent as any).payload.sdp);
              console.log(
                '[WebRTCLiveStreamWindow] Applying remote WebRTC answer',
                formatWebRtcDebugPayload({
                  sessionId,
                  streamId,
                  webrtcSessionId,
                  pendingRemoteCandidateCount: pendingRemoteIceCandidates.length,
                  remoteCandidateCount,
                  signalingState: peer.signalingState,
                  iceConnectionState: peer.iceConnectionState,
                  connectionState: peer.connectionState,
                })
              );
              await peer.setRemoteDescription({
                type: 'answer',
                sdp: sanitizeRemoteAnswerSdp(rawSdp),
              });
              recordViewerDebugStep('answer-applied', {
                webrtcSessionId,
                signalingState: peer.signalingState,
                iceConnectionState: peer.iceConnectionState,
                connectionState: peer.connectionState,
              });
              console.log(
                '[WebRTCLiveStreamWindow] Applied remote WebRTC answer',
                formatWebRtcDebugPayload({
                  sessionId,
                  streamId,
                  webrtcSessionId,
                  pendingRemoteCandidateCount: pendingRemoteIceCandidates.length,
                  remoteCandidateCount,
                  signalingState: peer.signalingState,
                  iceConnectionState: peer.iceConnectionState,
                  connectionState: peer.connectionState,
                })
              );
              await flushPendingRemoteIceCandidates();
            } else if (
              (signalEvent as any)?.type === 'ice' &&
              (signalEvent as any)?.payload?.candidate &&
              isCurrentWebRtcInstance(instanceToken, peer)
            ) {
              const candidate = (signalEvent as any).payload.candidate as RTCIceCandidateInit;
              remoteCandidateCount += 1;
              console.log('[WebRTCLiveStreamWindow] Applying remote ICE candidate', {
                sessionId,
                streamId,
                webrtcSessionId,
                remoteCandidateCount,
                candidate: summarizeWebRtcIceCandidate(candidate),
                queued: !peer.currentRemoteDescription,
              });
              if (!peer.currentRemoteDescription) {
                pendingRemoteIceCandidates.push(candidate);
              } else {
                await peer.addIceCandidate(candidate).catch(error => {
                  console.warn(
                    '[WebRTCLiveStreamWindow] Failed to apply remote ICE candidate:',
                    error
                  );
                });
              }
              recordViewerDebugStep('remote-ice-candidate', {
                webrtcSessionId,
                remoteCandidateCount,
                queued: !peer.currentRemoteDescription,
              });
            } else if (
              (signalEvent as any)?.type === 'error' &&
              isCurrentWebRtcInstance(instanceToken, peer)
            ) {
              const payload =
                (signalEvent as any)?.payload && typeof (signalEvent as any).payload === 'object'
                  ? ((signalEvent as any).payload as {
                      message?: string;
                      recoverable?: boolean;
                    })
                  : null;
              const message =
                typeof payload?.message === 'string' && payload.message.trim().length > 0
                  ? payload.message.trim()
                  : 'Live stream unavailable.';
              console.warn('[WebRTCLiveStreamWindow] Received host WebRTC error event', {
                sessionId,
                streamId,
                webrtcSessionId: webRtcSessionIdRef.current,
                payload,
              });
              shouldScheduleNextPoll = false;
              webRtcStartingRef.current = false;
              setWebRtcBootstrapping(false);
              if (payload?.recoverable === true) {
                const hostError = new Error(message);
                if (scheduleWebRtcRestart(hostError, 'poll')) {
                  return;
                }
              }
              setWebRtcUnavailableMessage(message);
              stopWebRtcViewer({ reason: 'host-error' });
              if (allowFrameFallback) {
                setFallbackToFrames(true);
              }
              return;
            }
          }

          const connectionEstablished =
            peer.connectionState === 'connected' ||
            peer.iceConnectionState === 'connected' ||
            peer.iceConnectionState === 'completed';
          if (connectionEstablished && events.length === 0) {
            nextPollDelayMs = WEBRTC_HEARTBEAT_POLL_MS;
          }
        } catch (error) {
          consecutivePollFailures += 1;
          const staleSessionFailure = isStaleWebRtcSessionFailure(error);
          const hardFailure = isHardWebRtcPollingFailure(error);
          const exceededFailureLimit = consecutivePollFailures >= WEBRTC_POLL_FAILURE_LIMIT;
          const connectionEstablished =
            webRtcConnectedRef.current ||
            peer.connectionState === 'connected' ||
            peer.iceConnectionState === 'connected' ||
            peer.iceConnectionState === 'completed';
          if (staleSessionFailure || hardFailure || exceededFailureLimit) {
            shouldScheduleNextPoll = false;
            webRtcStartingRef.current = false;
            setWebRtcBootstrapping(false);
            if (!hardFailure && scheduleWebRtcRestart(error, 'poll')) {
              return;
            }
            console.warn(
              '[WebRTCLiveStreamWindow] Stopping WebRTC viewer after polling failure:',
              getWebRtcErrorMessage(error) || error
            );
            if (!allowFrameFallback) {
              setWebRtcUnavailableMessage(
                getWebRtcErrorMessage(error) ||
                  'Live stream unavailable. The app, browser tab, or window is no longer active.'
              );
              stopWebRtcViewer({ reason: 'poll-failure' });
              return;
            }
            recordViewerDebugStep('poll-failure', {
              webrtcSessionId: webRtcSessionIdRef.current,
              staleSessionFailure,
              hardFailure,
              exceededFailureLimit,
              consecutivePollFailures,
            });
            stopWebRtcViewer({ reason: 'poll-failure' });
            void startFrameFallbackForCurrentStream();
            return;
          }
          if (connectionEstablished) {
            const retryDelayMs = Math.min(
              WEBRTC_CONNECTED_POLL_MAX_DELAY_MS,
              WEBRTC_HEARTBEAT_POLL_MS +
                WEBRTC_CONNECTED_POLL_FAILURE_BACKOFF_MS * consecutivePollFailures
            );
            nextPollDelayMs = retryDelayMs;
            console.warn(
              '[WebRTCLiveStreamWindow] WebRTC signaling poll failed after connection; keeping peer alive and retrying:',
              {
                error: getWebRtcErrorMessage(error) || error,
                sessionId,
                streamId,
                webrtcSessionId: webRtcSessionIdRef.current,
                consecutivePollFailures,
                retryDelayMs,
                connectionState: peer.connectionState,
                iceConnectionState: peer.iceConnectionState,
              }
            );
            return;
          }
          console.warn('[WebRTCLiveStreamWindow] WebRTC event polling failed:', error);
        } finally {
          if (
            shouldScheduleNextPoll &&
            instanceToken === webRtcInstanceTokenRef.current &&
            webRtcPeerRef.current &&
            webRtcSessionIdRef.current
          ) {
            webRtcPollTimerRef.current = window.setTimeout(() => {
              void pollEvents();
            }, nextPollDelayMs);
          }
        }
      };
      void pollEvents();
    } catch (error) {
      if (instanceToken !== webRtcInstanceTokenRef.current) {
        return;
      }
      recordViewerDebugStep('startup-error', {
        error:
          error instanceof Error
            ? { name: error.name, message: error.message }
            : { message: String(error) },
      });
      webRtcStartingRef.current = false;
      console.warn('[WebRTCLiveStreamWindow] Failed to start WebRTC viewer:', error);
      setWebRtcBootstrapping(false);
      if (scheduleWebRtcRestart(error, 'startup')) {
        return;
      }
      if (!allowFrameFallback) {
        setWebRtcUnavailableMessage(
          getWebRtcErrorMessage(error) ||
            'Live stream unavailable. The app, browser tab, or window is no longer active.'
        );
        stopWebRtcViewer({ reason: 'startup-error' });
        return;
      }
      stopWebRtcViewer({ reason: 'startup-error' });
      void startFrameFallbackForCurrentStream();
    }
  }, [
    agentId,
    allowFrameFallback,
    appId,
    appName,
    browserInteractionWindowId,
    browserTabId,
    desktopDisplayId,
    fallbackToFrames,
    hasVisualFrames,
    isCurrentWebRtcInstance,
    restartNonce,
    scheduleWebRtcRestart,
    sessionId,
    setFallbackToFrames,
    setRestartNonce,
    setWebRtcBootstrapping,
    setWebRtcConnected,
    setWebRtcRemoteStream,
    setWebRtcUnavailableMessage,
    shouldUseDedicatedWebRtc,
    assertLiveStreamReadyForWebRtc,
    startFrameFallbackForCurrentStream,
    stopWebRtcViewer,
    streamId,
    streamType,
    webRtcConnectTimeoutRef,
    webRtcClientActive,
    webRtcConnectedRef,
    webRtcInputReliableChannelRef,
    webRtcInputVolatileChannelRef,
    webRtcInstanceTokenRef,
    webRtcPeerRef,
    webRtcPollTimerRef,
    webRtcRemoteCryptoReady,
    webRtcSessionIdRef,
    webRtcSinceRef,
    recordViewerDebugStep,
    webRtcSoftRetryCountRef,
    webRtcStartingRef,
    webRtcStateKey,
    windowId,
    windowName,
  ]);

  useEffect(() => {
    stopWebRtcViewerRef.current = stopWebRtcViewer;
  }, [stopWebRtcViewer]);

  useEffect(() => {
    const nextTargetKey = buildWebRtcViewerTargetKey({
      browserInteractionWindowId,
      browserTabId,
      desktopDisplayId,
      sessionId,
      deviceId,
      shouldUseDedicatedWebRtc,
      streamId,
      streamType,
      windowId,
    });
    const previousTargetKey = viewerTargetKeyRef.current;
    if (!previousTargetKey) {
      viewerTargetKeyRef.current = nextTargetKey;
      return;
    }
    if (!nextTargetKey) {
      viewerTargetKeyRef.current = null;
      viewerStartAttemptKeyRef.current = null;
      stopWebRtcViewer({ reason: 'viewer-target-cleared' });
      return;
    }
    if (previousTargetKey === nextTargetKey) {
      return;
    }
    viewerTargetKeyRef.current = nextTargetKey;
    viewerStartAttemptKeyRef.current = null;
    stopWebRtcViewer({ reason: 'viewer-target-changed' });
  }, [
    browserInteractionWindowId,
    browserTabId,
    desktopDisplayId,
    sessionId,
    deviceId,
    shouldUseDedicatedWebRtc,
    stopWebRtcViewer,
    streamId,
    streamType,
    windowId,
  ]);

  useEffect(() => {
    if (fallbackToFrames && !allowFrameFallback) {
      enableWebRtcForStream(webRtcStateKey);
      setFallbackToFrames(false);
      setRestartNonce(version => version + 1);
      return;
    }
    if (!webRtcClientActive) {
      setWebRtcBootstrapping(false);
      stopWebRtcViewer({ reason: 'viewer-inactive' });
      return;
    }
    if (!shouldUseDedicatedWebRtc || fallbackToFrames) {
      stopWebRtcViewer({
        reason: !shouldUseDedicatedWebRtc ? 'viewer-disabled' : 'frame-fallback-enabled',
      });
      return;
    }
    if (isRemoteUserChat() && !webRtcRemoteCryptoReady) {
      setWebRtcUnavailableMessage(null);
      setWebRtcBootstrapping(true);
      return;
    }
    setWebRtcUnavailableMessage(null);
    const attemptTargetKey = buildWebRtcViewerTargetKey({
      browserInteractionWindowId,
      browserTabId,
      desktopDisplayId,
      sessionId,
      deviceId,
      shouldUseDedicatedWebRtc,
      streamId,
      streamType,
      windowId,
    });
    const attemptKey = attemptTargetKey ? `${attemptTargetKey}::${restartNonce}` : null;
    if (attemptKey && viewerStartAttemptKeyRef.current === attemptKey) {
      return;
    }
    viewerStartAttemptKeyRef.current = attemptKey;
    console.log('[WebRTCLiveStreamWindow] Requesting WebRTC viewer start from effect', {
      shouldUseDedicatedWebRtc,
      fallbackToFrames,
      sessionId,
      streamId,
      webRtcRemoteCryptoReady,
      allowFrameFallback,
    });
    if (webRtcStartTimerRef.current != null) {
      window.clearTimeout(webRtcStartTimerRef.current);
      webRtcStartTimerRef.current = null;
    }
    webRtcStartTimerRef.current = window.setTimeout(() => {
      webRtcStartTimerRef.current = null;
      void startWebRtcViewer();
    }, 0);
    return () => {
      if (webRtcStartTimerRef.current != null) {
        window.clearTimeout(webRtcStartTimerRef.current);
        webRtcStartTimerRef.current = null;
      }
    };
  }, [
    fallbackToFrames,
    webRtcClientActive,
    browserInteractionWindowId,
    browserTabId,
    desktopDisplayId,
    deviceId,
    setWebRtcBootstrapping,
    setWebRtcUnavailableMessage,
    restartNonce,
    shouldUseDedicatedWebRtc,
    startWebRtcViewer,
    stopWebRtcViewer,
    streamId,
    streamType,
    webRtcRemoteCryptoReady,
    windowId,
    webRtcStartTimerRef,
  ]);

  useEffect(() => {
    return () => {
      stopWebRtcViewerRef.current?.({ reason: 'viewer-unmount' });
    };
  }, []);

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      !webRtcConnected ||
      !webRtcClientActive ||
      !shouldUseDedicatedWebRtc ||
      fallbackToFrames ||
      !webRtcRemoteCryptoReady
    ) {
      return;
    }

    let progressTimer: number | null = null;
    let progressInterval: number | null = null;
    let baselineSample: WebRtcVideoProgressSample | null = null;
    let lastProgressSample: WebRtcVideoProgressSample | null = null;
    let stalledSampleCount = 0;
    let stalledReported = false;

    const clearProgressTimers = () => {
      if (progressTimer != null) {
        window.clearTimeout(progressTimer);
        progressTimer = null;
      }
      if (progressInterval != null) {
        window.clearInterval(progressInterval);
        progressInterval = null;
      }
    };

    const reportStalledMedia = (sample: WebRtcVideoProgressSample) => {
      if (stalledReported) {
        return;
      }
      stalledReported = true;
      recordViewerDebugStep('media-progress-stalled', {
        currentTime: sample.currentTime,
        decodedFrames: sample.decodedFrames,
        readyState: sample.readyState,
        videoWidth: sample.videoWidth,
        videoHeight: sample.videoHeight,
      });
      setWebRtcBootstrapping(false);
      setWebRtcUnavailableMessage('WebRTC video stalled; reconnecting.');
      webRtcConnectedRef.current = false;
      setWebRtcConnected(false);
      stopWebRtcViewer({
        reason: 'media-progress-stalled',
        terminateRemoteSession: false,
      });
    };

    const checkMediaProgress = () => {
      if (!webRtcConnectedRef.current || !isUsablePeerConnection(webRtcPeerRef.current)) {
        return;
      }

      const sample = getWebRtcVideoProgressSample(webRtcVideoRef.current);
      if (!sample) {
        stalledSampleCount = 0;
        return;
      }

      const isMeasurable =
        sample.hasAttachedStream && sample.videoWidth > 0 && sample.videoHeight > 0;
      if (!isMeasurable) {
        if (sample.hasAttachedStream) {
          stalledSampleCount += 1;
          recordViewerDebugStep('media-progress-unmeasurable', {
            stalledSampleCount,
            currentTime: sample.currentTime,
            decodedFrames: sample.decodedFrames,
            readyState: sample.readyState,
            videoWidth: sample.videoWidth,
            videoHeight: sample.videoHeight,
          });
          if (stalledSampleCount >= WEBRTC_MEDIA_STALLED_SAMPLE_LIMIT) {
            reportStalledMedia(sample);
          }
          return;
        }
        stalledSampleCount = 0;
        return;
      }

      if (!baselineSample || !lastProgressSample) {
        baselineSample = sample;
        lastProgressSample = sample;
        recordViewerDebugStep('media-progress-baseline', {
          currentTime: sample.currentTime,
          decodedFrames: sample.decodedFrames,
          readyState: sample.readyState,
          videoWidth: sample.videoWidth,
          videoHeight: sample.videoHeight,
        });
        return;
      }

      if (
        hasWebRtcVideoProgressAdvanced(lastProgressSample, sample) ||
        hasWebRtcVideoProgressAdvanced(baselineSample, sample)
      ) {
        if (stalledReported) {
          stalledReported = false;
          setWebRtcUnavailableMessage(null);
          recordViewerDebugStep('media-progress-recovered', {
            currentTime: sample.currentTime,
            decodedFrames: sample.decodedFrames,
            readyState: sample.readyState,
            videoWidth: sample.videoWidth,
            videoHeight: sample.videoHeight,
          });
        }
        baselineSample = sample;
        lastProgressSample = sample;
        stalledSampleCount = 0;
        return;
      }

      stalledSampleCount += 1;
      recordViewerDebugStep('media-progress-flat', {
        stalledSampleCount,
        currentTime: sample.currentTime,
        decodedFrames: sample.decodedFrames,
        readyState: sample.readyState,
        videoWidth: sample.videoWidth,
        videoHeight: sample.videoHeight,
      });

      if (stalledSampleCount >= WEBRTC_MEDIA_STALLED_SAMPLE_LIMIT) {
        reportStalledMedia(sample);
      }
    };

    progressTimer = window.setTimeout(() => {
      checkMediaProgress();
      progressInterval = window.setInterval(checkMediaProgress, WEBRTC_MEDIA_PROGRESS_POLL_MS);
    }, WEBRTC_MEDIA_PROGRESS_GRACE_MS);

    return clearProgressTimers;
  }, [
    fallbackToFrames,
    recordViewerDebugStep,
    setWebRtcConnected,
    setWebRtcBootstrapping,
    setWebRtcUnavailableMessage,
    shouldUseDedicatedWebRtc,
    stopWebRtcViewer,
    webRtcClientActive,
    webRtcConnected,
    webRtcConnectedRef,
    webRtcPeerRef,
    webRtcRemoteCryptoReady,
    webRtcVideoRef,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    if (
      !webRtcClientActive ||
      !shouldUseDedicatedWebRtc ||
      !webRtcStateKey ||
      !webRtcRemoteCryptoReady
    ) {
      return;
    }
    if (preferStableFrameFallback) {
      return;
    }
    if (!fallbackToFrames && !webRtcUnavailableMessage) {
      return;
    }

    const timer = window.setInterval(() => {
      if (
        webRtcConnectedRef.current ||
        webRtcStartingRef.current ||
        webRtcRestartTimerRef.current != null ||
        webRtcConnectTimeoutRef.current != null
      ) {
        return;
      }
      setWebRtcUnavailableMessage(null);
      setWebRtcBootstrapping(true);
      requestWebRtcRetryForStream(webRtcStateKey);
    }, ACTIVE_RECONNECT_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
    };
  }, [
    fallbackToFrames,
    preferStableFrameFallback,
    setWebRtcBootstrapping,
    setWebRtcUnavailableMessage,
    shouldUseDedicatedWebRtc,
    webRtcClientActive,
    webRtcConnectTimeoutRef,
    webRtcConnectedRef,
    webRtcRemoteCryptoReady,
    webRtcRestartTimerRef,
    webRtcStartingRef,
    webRtcStateKey,
    webRtcUnavailableMessage,
  ]);

  useEffect(() => {
    if (
      !webRtcClientActive ||
      !shouldUseDedicatedWebRtc ||
      !webRtcStateKey ||
      !webRtcRemoteCryptoReady
    ) {
      return;
    }
    if (preferStableFrameFallback) {
      return;
    }

    if (fallbackToFrames || webRtcUnavailableMessage) {
      if (!webRtcConnectedRef.current && !webRtcStartingRef.current) {
        setWebRtcUnavailableMessage(null);
        setWebRtcBootstrapping(true);
      }
      requestWebRtcRetryForStream(webRtcStateKey);
      return;
    }

    if (
      !webRtcConnectedRef.current &&
      !webRtcStartingRef.current &&
      !webRtcPeerRef.current &&
      !webRtcSessionIdRef.current &&
      webRtcStartTimerRef.current == null &&
      webRtcRestartTimerRef.current == null &&
      webRtcConnectTimeoutRef.current == null
    ) {
      viewerStartAttemptKeyRef.current = null;
      setRestartNonce(version => version + 1);
    }
  }, [
    fallbackToFrames,
    preferStableFrameFallback,
    setWebRtcBootstrapping,
    setWebRtcUnavailableMessage,
    setRestartNonce,
    shouldUseDedicatedWebRtc,
    webRtcClientActive,
    webRtcConnectTimeoutRef,
    webRtcConnectedRef,
    webRtcPeerRef,
    webRtcRemoteCryptoReady,
    webRtcRestartTimerRef,
    webRtcSessionIdRef,
    webRtcStartTimerRef,
    webRtcStartingRef,
    webRtcStateKey,
    webRtcUnavailableMessage,
  ]);
};
