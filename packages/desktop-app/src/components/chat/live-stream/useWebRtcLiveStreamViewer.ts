import { useCallback, useEffect } from 'react';

import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

import { apiClient } from '../../../api/api-client';
import { getChatAPI } from '../../../api/chat-api';
import { getPublicChatSessionOwnerToken, isRemoteUserChat } from '../../../config/api';
import { p1_browserTools, p1_desktopTools } from '../../../generated/tool-client';
import { extractNumericId } from './visualStreamIdentity';
import {
  WEBRTC_HANDSHAKE_TIMEOUT_MS,
  WEBRTC_POLL_FAILURE_LIMIT,
  WEBRTC_STREAM_ATTEMPT_COOLDOWN_MS,
  clearWebRtcAttemptForStream,
  disableWebRtcForStream,
  enableWebRtcForStream,
  getWebRtcLastAttemptForStream,
  isWebRtcDisabledForStream,
  recordWebRtcAttemptForStream,
} from './webRtcLiveStreamState';
import {
  getWebRtcErrorMessage,
  isHardWebRtcPollingFailure,
  isPublicRemoteChat,
  isStaleWebRtcSessionFailure,
  isTransientWebRtcFailure,
  isUsablePeerConnection,
  waitForIceGatheringComplete,
  WEBRTC_SOFT_RETRY_DELAY_MS,
  WEBRTC_SOFT_RETRY_LIMIT,
} from './webRtcLiveStreamShared';

type UseWebRtcLiveStreamViewerOptions = {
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
  windowId?: string | null;
  windowName?: string | null;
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
  webRtcClientActive,
  webRtcConnectTimeoutRef,
  webRtcConnectedRef,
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
  windowId,
  windowName,
}: UseWebRtcLiveStreamViewerOptions): void => {
  const appendScopedAgentId = useCallback(
    (path: string): string => {
      if (!isPublicRemoteChat()) {
        return path;
      }
      const scopedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
      if (!scopedAgentId) {
        return path;
      }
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
    },
    [agentId]
  );

  const stopWebRtcViewer = useCallback(() => {
    const nextSessionId = webRtcSessionIdRef.current;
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
    webRtcSessionIdRef.current = null;
    webRtcSinceRef.current = 0;
    if (sessionId && nextSessionId) {
      void apiClient
        .call({
          method: 'DELETE',
          path: appendScopedAgentId(
            `/chats/${encodeURIComponent(sessionId)}/remote-desktop/webrtc/sessions/${encodeURIComponent(nextSessionId)}`
          ),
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
  }, [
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
  ]);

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
      webRtcRestartTimerRef,
      webRtcSoftRetryCountRef,
      webRtcStateKey,
    ]
  );

  const startFrameFallbackForCurrentStream = useCallback(async () => {
    if (!allowFrameFallback) {
      setWebRtcUnavailableMessage(
        'Live stream unavailable. The app, browser tab, or window is no longer active.'
      );
      return;
    }
    setFallbackToFrames(true);
    disableWebRtcForStream(webRtcStateKey);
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
          {
            agentId,
            sessionId,
            source: 'user',
            userInitiated: true,
          }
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
          {
            agentId,
            sessionId,
            source: 'user',
            userInitiated: true,
          }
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
          {
            agentId,
            sessionId,
            source: 'user',
            userInitiated: true,
          }
        );
      }
    } catch (error) {
      console.warn(
        '[WebRTCLiveStreamWindow] Failed to restart frame stream after WebRTC failure:',
        error
      );
    }
  }, [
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
  ]);

  const startWebRtcViewer = useCallback(async () => {
    if (
      !shouldUseDedicatedWebRtc ||
      fallbackToFrames ||
      !sessionId ||
      !streamId ||
      !webRtcRemoteCryptoReady
    ) {
      return;
    }
    if (webRtcStartingRef.current || webRtcPeerRef.current || webRtcSessionIdRef.current) {
      return;
    }
    const now = Date.now();
    const lastAttempt = getWebRtcLastAttemptForStream(webRtcStateKey);
    if (now - lastAttempt < WEBRTC_STREAM_ATTEMPT_COOLDOWN_MS) {
      return;
    }
    recordWebRtcAttemptForStream(webRtcStateKey, now);

    stopWebRtcViewer();
    const instanceToken = webRtcInstanceTokenRef.current;
    webRtcStartingRef.current = true;
    setWebRtcBootstrapping(true);
    setWebRtcUnavailableMessage(null);
    const sessionPathBase = `/chats/${encodeURIComponent(sessionId)}/remote-desktop/webrtc/sessions`;

    try {
      if (isPublicRemoteChat()) {
        try {
          await getChatAPI().checkAuth(sessionId);
        } catch (ownerTokenError) {
          if (!getPublicChatSessionOwnerToken(sessionId)) {
            console.warn(
              '[WebRTCLiveStreamWindow] Failed to refresh session owner token before WebRTC create:',
              ownerTokenError
            );
          }
        }
      }

      const createBody = await apiClient.call<{ sessionId?: string }>({
        method: 'POST',
        path: appendScopedAgentId(sessionPathBase),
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
        return;
      }
      webRtcSessionIdRef.current = webrtcSessionId;
      if (typeof window !== 'undefined' && !isRemoteUserChat() && !isPublicRemoteChat()) {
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
      let viewerCandidateCount = 0;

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
        const [stream] = event.streams;
        if (!stream) {
          return;
        }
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
        return;
      }
      await peer.setLocalDescription(offer);
      if (!isCurrentWebRtcInstance(instanceToken, peer)) {
        return;
      }
      await waitForIceGatheringComplete(peer, {
        sessionId,
        streamId,
        webrtcSessionId,
      });
      if (!isCurrentWebRtcInstance(instanceToken, peer)) {
        return;
      }
      const localOffer = peer.localDescription;

      await apiClient.call({
        method: 'POST',
        path: appendScopedAgentId(
          `${sessionPathBase}/${encodeURIComponent(webrtcSessionId)}/offer`
        ),
        body: {
          from: 'viewer',
          sdp: localOffer?.sdp ?? offer.sdp,
        },
      });
      if (!isCurrentWebRtcInstance(instanceToken, peer)) {
        return;
      }

      webRtcConnectTimeoutRef.current = window.setTimeout(() => {
        if (instanceToken !== webRtcInstanceTokenRef.current) {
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
      let connectedIdlePolls = 0;
      const pollEvents = async (): Promise<void> => {
        if (
          !isCurrentWebRtcInstance(instanceToken, peer) ||
          !webRtcSessionIdRef.current ||
          !webRtcPeerRef.current
        ) {
          return;
        }
        let shouldScheduleNextPoll = true;
        try {
          const payload = await apiClient.call<{ events?: unknown[] }>({
            method: 'GET',
            path: appendScopedAgentId(
              `${sessionPathBase}/${encodeURIComponent(webRtcSessionIdRef.current)}/events?role=viewer&since=${webRtcSinceRef.current}`
            ),
            skipCache: true,
          });
          consecutivePollFailures = 0;
          const events = Array.isArray(payload?.events) ? payload.events : [];
          if (events.length > 0) {
            connectedIdlePolls = 0;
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
              await peer.setRemoteDescription({
                type: 'answer',
                sdp: String((signalEvent as any).payload.sdp),
              });
            } else if (
              (signalEvent as any)?.type === 'ice' &&
              (signalEvent as any)?.payload?.candidate &&
              isCurrentWebRtcInstance(instanceToken, peer)
            ) {
              await peer.addIceCandidate((signalEvent as any).payload.candidate).catch(() => {
                // ignore race while remote description is being set
              });
            }
          }

          const connectionEstablished =
            peer.connectionState === 'connected' ||
            peer.iceConnectionState === 'connected' ||
            peer.iceConnectionState === 'completed';
          if (connectionEstablished && events.length === 0) {
            connectedIdlePolls += 1;
            if (connectedIdlePolls >= 12) {
              shouldScheduleNextPoll = false;
              console.log(
                '[WebRTCLiveStreamWindow] Stopping signaling poll after WebRTC connection stabilized',
                {
                  sessionId,
                  streamId,
                  webrtcSessionId: webRtcSessionIdRef.current,
                  connectionState: peer.connectionState,
                  iceConnectionState: peer.iceConnectionState,
                  idlePolls: connectedIdlePolls,
                }
              );
            }
          }
        } catch (error) {
          consecutivePollFailures += 1;
          const staleSessionFailure = isStaleWebRtcSessionFailure(error);
          const hardFailure = isHardWebRtcPollingFailure(error);
          const exceededFailureLimit = consecutivePollFailures >= WEBRTC_POLL_FAILURE_LIMIT;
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
            }, 160);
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
    startFrameFallbackForCurrentStream,
    stopWebRtcViewer,
    streamId,
    streamType,
    appendScopedAgentId,
    webRtcConnectTimeoutRef,
    webRtcConnectedRef,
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
    if (fallbackToFrames && !allowFrameFallback) {
      enableWebRtcForStream(webRtcStateKey);
      setFallbackToFrames(false);
      setRestartNonce(version => version + 1);
      return;
    }
    if (!webRtcClientActive || !shouldUseDedicatedWebRtc || fallbackToFrames) {
      stopWebRtcViewer();
      return;
    }
    if (isRemoteUserChat() && !webRtcRemoteCryptoReady) {
      setWebRtcUnavailableMessage(null);
      setWebRtcBootstrapping(true);
      return;
    }
    setWebRtcUnavailableMessage(null);
    void startWebRtcViewer();
    return () => {
      stopWebRtcViewer();
    };
  }, [
    fallbackToFrames,
    setWebRtcBootstrapping,
    setWebRtcUnavailableMessage,
    shouldUseDedicatedWebRtc,
    startWebRtcViewer,
    stopWebRtcViewer,
    webRtcClientActive,
    webRtcRemoteCryptoReady,
  ]);
};
