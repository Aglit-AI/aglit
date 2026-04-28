/* eslint-disable max-lines */
import { useCallback, useEffect, useRef } from 'react';

import { apiClient } from '../../../api/api-client';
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
  appendScopedAgentIdToPath,
  buildWebRtcViewerTargetKey,
  getWorkspaceScopedPublicAuthHeaders,
  startFrameFallbackForStream,
  type UseWebRtcLiveStreamViewerOptions,
} from './useWebRtcLiveStreamViewerHelpers';
import {
  getWebRtcErrorMessage,
  isHardWebRtcPollingFailure,
  isScopedRemoteChat,
  isStaleWebRtcSessionFailure,
  isTransientWebRtcFailure,
  isUsablePeerConnection,
  isWorkspaceRemoteChat,
  WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL,
  WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL,
  WEBRTC_SOFT_RETRY_DELAY_MS,
  WEBRTC_SOFT_RETRY_LIMIT,
} from './webRtcLiveStreamShared';

const ACTIVE_RECONNECT_INTERVAL_MS = 1_500;
const WEBRTC_SIGNALING_POLL_MS = 80;
const WEBRTC_HEARTBEAT_POLL_MS = 5_000;
const WEBRTC_CONNECTED_POLL_FAILURE_BACKOFF_MS = 750;
const WEBRTC_CONNECTED_POLL_MAX_DELAY_MS = 5_000;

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
  windowId,
  windowName,
}: UseWebRtcLiveStreamViewerOptions): void => {
  const stopWebRtcViewerRef = useRef<
    ((options?: { terminateRemoteSession?: boolean; reason?: string }) => void) | null
  >(null);
  const viewerTargetKeyRef = useRef<string | null>(null);
  const preferStableFrameFallback = allowFrameFallback && hasVisualFrames;
  const appendScopedAgentId = useCallback(
    (path: string): string => {
      if (!isScopedRemoteChat()) {
        return path;
      }
      const scopedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
      if (!scopedAgentId) {
        return path;
      }
      return appendScopedAgentIdToPath(path, scopedAgentId);
    },
    [agentId]
  );
  const getWorkspaceScopedPublicAuthHeadersForRequest = useCallback(
    () => getWorkspaceScopedPublicAuthHeaders(),
    []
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
    if (isWorkspaceRemoteChat()) {
      return;
    }
    const streamState = await getRuntimeAPI().getLiveStreamState(
      sessionId,
      typeof agentId === 'string' ? agentId : undefined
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
    if (status === 'ended' || status === 'error') {
      throw new Error(`WebRTC stream not ready: stream ${streamId} is ${status}`);
    }
  }, [agentId, getLiveStreamStateEntry, sessionId, streamId, webRtcRemoteCryptoReady]);

  const stopWebRtcViewer = useCallback(
    (options?: { terminateRemoteSession?: boolean; reason?: string }) => {
      const nextSessionId = webRtcSessionIdRef.current;
      const shouldTerminateRemoteSession = options?.terminateRemoteSession === true;
      const stopReason = options?.reason ?? 'unspecified';
      if (nextSessionId || webRtcPeerRef.current || webRtcStartingRef.current) {
        console.log('[WebRTCLiveStreamWindow] Stopping WebRTC viewer', {
          sessionId,
          streamId,
          webrtcSessionId: nextSessionId,
          stopReason,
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
      // The browser/web path can rerender or reconnect without the underlying host
      // actually disappearing. Only delete the server-side signaling session when
      // explicitly requested; otherwise let TTL/heartbeat cleanup own session lifetime.
      if (shouldTerminateRemoteSession && sessionId && nextSessionId) {
        void apiClient
          .call({
            method: 'DELETE',
            path: appendScopedAgentId(
              `/chats/${encodeURIComponent(sessionId)}/remote-desktop/webrtc/sessions/${encodeURIComponent(nextSessionId)}`
            ),
            ...(() => {
              const workspaceScopedPublicAuthHeadersForRequest =
                getWorkspaceScopedPublicAuthHeadersForRequest();
              return workspaceScopedPublicAuthHeadersForRequest
                ? { headers: workspaceScopedPublicAuthHeadersForRequest }
                : {};
            })(),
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
      appendScopedAgentId,
      getWorkspaceScopedPublicAuthHeadersForRequest,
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
      stopWebRtcViewer();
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
  ]);

  const startWebRtcViewer = useCallback(async () => {
    if (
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
    stopWebRtcViewer();
    const instanceToken = webRtcInstanceTokenRef.current;
    webRtcStartingRef.current = true;
    setWebRtcBootstrapping(true);
    setWebRtcUnavailableMessage(null);
    const sessionPathBase = `/chats/${encodeURIComponent(sessionId)}/remote-desktop/webrtc/sessions`;
    const clearStaleStartupLock = (): void => {
      if (instanceToken !== webRtcInstanceTokenRef.current) {
        if (!webRtcPeerRef.current && !webRtcSessionIdRef.current) {
          webRtcStartingRef.current = false;
          setWebRtcBootstrapping(false);
        }
      }
    };

    try {
      if (isScopedRemoteChat()) {
        try {
          console.log('[WebRTCLiveStreamWindow] Refreshing scoped auth before WebRTC create', {
            sessionId,
            streamId,
          });
          await getRuntimeAPI().checkAuth(sessionId);
          console.log(
            '[WebRTCLiveStreamWindow] Scoped auth refresh completed before WebRTC create',
            {
              sessionId,
              streamId,
            }
          );
        } catch (ownerTokenError) {
          if (!isWorkspaceRemoteChat() && !getPublicChatSessionOwnerToken(sessionId)) {
            console.warn(
              '[WebRTCLiveStreamWindow] Failed to refresh session owner token before WebRTC create:',
              ownerTokenError
            );
          }
        }
      }
      console.log('[WebRTCLiveStreamWindow] Verifying live stream readiness before WebRTC create', {
        sessionId,
        streamId,
      });
      await assertLiveStreamReadyForWebRtc();
      console.log('[WebRTCLiveStreamWindow] Live stream readiness confirmed before WebRTC create', {
        sessionId,
        streamId,
      });

      const createBody = await apiClient.call<{ sessionId?: string }>({
        method: 'POST',
        path: appendScopedAgentId(sessionPathBase),
        ...(() => {
          const workspaceScopedPublicAuthHeadersForRequest =
            getWorkspaceScopedPublicAuthHeadersForRequest();
          return workspaceScopedPublicAuthHeadersForRequest
            ? { headers: workspaceScopedPublicAuthHeadersForRequest }
            : {};
        })(),
        body: {
          streamId,
          streamType,
          ...(appId ? { appId } : {}),
          ...(appName ? { appName } : {}),
          ...(typeof windowName === 'string' && windowName.trim().length > 0
            ? { windowTitle: windowName.trim() }
            : {}),
          ...(typeof windowId === 'string' && windowId.trim().length > 0 ? { windowId } : {}),
          ...(desktopDisplayId != null ? { displayId: desktopDisplayId } : {}),
        },
      });
      const webrtcSessionId =
        typeof createBody?.sessionId === 'string' ? createBody.sessionId : null;
      if (!webrtcSessionId) {
        throw new Error('viewer session id missing');
      }
      if (instanceToken !== webRtcInstanceTokenRef.current) {
        console.log(
          '[WebRTCLiveStreamWindow] Aborting WebRTC viewer after session create because instance changed',
          {
            sessionId,
            streamId,
            webrtcSessionId,
          }
        );
        clearStaleStartupLock();
        return;
      }
      console.log('[WebRTCLiveStreamWindow] Created WebRTC viewer session', {
        sessionId,
        streamId,
        webrtcSessionId,
      });
      webRtcSessionIdRef.current = webrtcSessionId;
      if (typeof window !== 'undefined' && !isRemoteUserChat() && !isScopedRemoteChat()) {
        const eventDetail = {
          type: 'remote_desktop_webrtc_request',
          data: {
            streamId,
            webrtcSessionId,
            chatSessionId: sessionId,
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

      const peer = new RTCPeerConnection({
        iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
      });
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

      const installInputChannelDiagnostics = (
        label: string,
        channel: RTCDataChannel,
        kind: 'reliable' | 'volatile'
      ) => {
        channel.onopen = () => {
          if (!isCurrentWebRtcInstance(instanceToken, peer)) {
            return;
          }
          if (peer.connectionState === 'connected' || peer.iceConnectionState === 'connected') {
            markInteractiveConnectionReady();
          }
          console.log('[WebRTCLiveStreamWindow] Input data channel opened', {
            label,
            kind,
            sessionId,
            streamId,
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

      peer.addTransceiver('video', { direction: 'recvonly' });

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

      peer.oniceconnectionstatechange = () => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        if (
          peer.iceConnectionState === 'disconnected' ||
          peer.iceConnectionState === 'failed' ||
          peer.iceConnectionState === 'closed'
        ) {
          webRtcConnectedRef.current = false;
        }
        console.log('[WebRTCLiveStreamWindow] ICE connection state changed', {
          sessionId,
          streamId,
          webrtcSessionId,
          iceConnectionState: peer.iceConnectionState,
        });
      };

      peer.onconnectionstatechange = () => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        if (peer.connectionState === 'connected') {
          if (hasEstablishedRemoteVideo()) {
            if (hasOpenInputChannel()) {
              markInteractiveConnectionReady();
            } else {
              webRtcConnectedRef.current = true;
            }
          }
        } else if (
          peer.connectionState === 'disconnected' ||
          peer.connectionState === 'failed' ||
          peer.connectionState === 'closed'
        ) {
          webRtcConnectedRef.current = false;
        }
        console.log('[WebRTCLiveStreamWindow] Peer connection state changed', {
          sessionId,
          streamId,
          webrtcSessionId,
          connectionState: peer.connectionState,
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
          void startFrameFallbackForCurrentStream();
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
        if (webRtcConnectTimeoutRef.current != null) {
          window.clearTimeout(webRtcConnectTimeoutRef.current);
          webRtcConnectTimeoutRef.current = null;
        }
        webRtcStartingRef.current = false;
        webRtcConnectedRef.current = true;
        webRtcSoftRetryCountRef.current = 0;
        setWebRtcUnavailableMessage(null);
        setWebRtcRemoteStream(stream);
        setWebRtcConnected(true);
        setWebRtcBootstrapping(false);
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
        void apiClient
          .call({
            method: 'POST',
            path: appendScopedAgentId(
              `${sessionPathBase}/${encodeURIComponent(webRtcSessionIdRef.current)}/ice`
            ),
            ...(() => {
              const headers = getWorkspaceScopedPublicAuthHeadersForRequest();
              return headers ? { headers } : {};
            })(),
            body: {
              from: 'viewer',
              candidate: event.candidate.toJSON(),
            },
          })
          .catch(error => {
            if (!isCurrentWebRtcInstance(instanceToken, peer)) {
              return;
            }
            console.warn('[WebRTCLiveStreamWindow] Failed to submit viewer ICE candidate:', error);
          });
      };

      const offer = await peer.createOffer();
      if (!isCurrentWebRtcInstance(instanceToken, peer)) {
        console.log(
          '[WebRTCLiveStreamWindow] Aborting WebRTC viewer before setLocalDescription because instance changed',
          {
            sessionId,
            streamId,
            webrtcSessionId,
          }
        );
        clearStaleStartupLock();
        return;
      }
      console.log('[WebRTCLiveStreamWindow] Setting local WebRTC offer', {
        sessionId,
        streamId,
        webrtcSessionId,
      });
      await peer.setLocalDescription(offer);
      if (!isCurrentWebRtcInstance(instanceToken, peer)) {
        console.log(
          '[WebRTCLiveStreamWindow] Aborting WebRTC viewer after setLocalDescription because instance changed',
          {
            sessionId,
            streamId,
            webrtcSessionId,
          }
        );
        clearStaleStartupLock();
        return;
      }
      const localOffer = peer.localDescription;

      console.log('[WebRTCLiveStreamWindow] Submitting local WebRTC offer', {
        sessionId,
        streamId,
        webrtcSessionId,
        hasLocalDescription: Boolean(localOffer?.sdp ?? offer.sdp),
      });
      await apiClient.call({
        method: 'POST',
        path: appendScopedAgentId(
          `${sessionPathBase}/${encodeURIComponent(webrtcSessionId)}/offer`
        ),
        ...(() => {
          const headers = getWorkspaceScopedPublicAuthHeadersForRequest();
          return headers ? { headers } : {};
        })(),
        body: {
          from: 'viewer',
          sdp: localOffer?.sdp ?? offer.sdp,
        },
      });
      if (!isCurrentWebRtcInstance(instanceToken, peer)) {
        console.log(
          '[WebRTCLiveStreamWindow] Aborting WebRTC viewer after offer submit because instance changed',
          {
            sessionId,
            streamId,
            webrtcSessionId,
          }
        );
        clearStaleStartupLock();
        return;
      }
      console.log('[WebRTCLiveStreamWindow] Starting WebRTC answer poll loop', {
        sessionId,
        streamId,
        webrtcSessionId,
      });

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
            }
          );
          if (scheduleWebRtcRestart(timeoutError, 'startup')) {
            return;
          }
          if (!allowFrameFallback) {
            setWebRtcUnavailableMessage(
              'Live stream unavailable. The app, browser tab, or window is no longer active.'
            );
            stopWebRtcViewer();
            return;
          }
          void startFrameFallbackForCurrentStream();
        }
      }, WEBRTC_HANDSHAKE_TIMEOUT_MS);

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
        let shouldScheduleNextPoll = true;
        let nextPollDelayMs = WEBRTC_SIGNALING_POLL_MS;
        try {
          const payload = await apiClient.call<{ events?: unknown[] }>({
            method: 'GET',
            path: appendScopedAgentId(
              `${sessionPathBase}/${encodeURIComponent(webRtcSessionIdRef.current)}/events?role=viewer&since=${webRtcSinceRef.current}`
            ),
            ...(() => {
              const headers = getWorkspaceScopedPublicAuthHeadersForRequest();
              return headers ? { headers } : {};
            })(),
            skipCache: true,
          });
          consecutivePollFailures = 0;
          const events = Array.isArray(payload?.events) ? payload.events : [];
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
              await peer.setRemoteDescription({
                type: 'answer',
                sdp: String((signalEvent as any).payload.sdp),
              });
              await flushPendingRemoteIceCandidates();
            } else if (
              (signalEvent as any)?.type === 'ice' &&
              (signalEvent as any)?.payload?.candidate &&
              isCurrentWebRtcInstance(instanceToken, peer)
            ) {
              const candidate = (signalEvent as any).payload.candidate as RTCIceCandidateInit;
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
              setWebRtcUnavailableMessage(message);
              if (allowFrameFallback) {
                setFallbackToFrames(true);
              }
              stopWebRtcViewer();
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
          const connectionEstablished =
            webRtcConnectedRef.current ||
            peer.connectionState === 'connected' ||
            peer.iceConnectionState === 'connected' ||
            peer.iceConnectionState === 'completed';
          const staleSessionFailure = isStaleWebRtcSessionFailure(error);
          const hardFailure = isHardWebRtcPollingFailure(error);
          const exceededFailureLimit = consecutivePollFailures >= WEBRTC_POLL_FAILURE_LIMIT;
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
              stopWebRtcViewer();
              return;
            }
            void startFrameFallbackForCurrentStream();
          } else {
            console.warn('[WebRTCLiveStreamWindow] WebRTC event polling failed:', error);
          }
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
        stopWebRtcViewer();
        return;
      }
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
    appendScopedAgentId,
    webRtcConnectTimeoutRef,
    webRtcConnectedRef,
    webRtcInputReliableChannelRef,
    webRtcInputVolatileChannelRef,
    webRtcInstanceTokenRef,
    webRtcPeerRef,
    webRtcPollTimerRef,
    webRtcRemoteCryptoReady,
    webRtcSessionIdRef,
    webRtcSinceRef,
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
      stopWebRtcViewer({ reason: 'viewer-target-cleared' });
      return;
    }
    if (previousTargetKey === nextTargetKey) {
      return;
    }
    viewerTargetKeyRef.current = nextTargetKey;
    stopWebRtcViewer({ reason: 'viewer-target-changed' });
  }, [
    browserInteractionWindowId,
    browserTabId,
    desktopDisplayId,
    sessionId,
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
    console.log('[WebRTCLiveStreamWindow] Requesting WebRTC viewer start from effect', {
      shouldUseDedicatedWebRtc,
      fallbackToFrames,
      sessionId,
      streamId,
      webRtcRemoteCryptoReady,
      allowFrameFallback,
    });
    void startWebRtcViewer();
  }, [
    fallbackToFrames,
    setWebRtcBootstrapping,
    setWebRtcUnavailableMessage,
    shouldUseDedicatedWebRtc,
    startWebRtcViewer,
    stopWebRtcViewer,
    webRtcRemoteCryptoReady,
  ]);

  useEffect(() => {
    return () => {
      stopWebRtcViewerRef.current?.({ reason: 'viewer-unmount' });
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    if (!shouldUseDedicatedWebRtc || !webRtcStateKey || !webRtcRemoteCryptoReady) {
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
      requestWebRtcRetryForStream(webRtcStateKey);
    }, ACTIVE_RECONNECT_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
    };
  }, [
    fallbackToFrames,
    preferStableFrameFallback,
    shouldUseDedicatedWebRtc,
    webRtcConnectTimeoutRef,
    webRtcConnectedRef,
    webRtcRemoteCryptoReady,
    webRtcRestartTimerRef,
    webRtcStartingRef,
    webRtcStateKey,
    webRtcUnavailableMessage,
  ]);
};
