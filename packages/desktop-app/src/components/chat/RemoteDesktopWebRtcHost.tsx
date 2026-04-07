import { useCallback, useEffect, useRef } from 'react';

import apiClient from '../../api/api-client';
import { getRemoteUserAuthHeaders } from '../../config/api';
import { p1_browserTools, p1_desktopTools } from '../../generated/tool-client';
import {
  WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL,
  WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL,
  type WebRtcInputMessage,
  isWebRtcInputMessage,
} from './live-stream/webRtcLiveStreamShared';

type RemoteDesktopWebRtcRequest = {
  streamId: string;
  webrtcSessionId: string;
  chatSessionId?: string;
  streamType?: 'desktop' | 'app' | 'browser';
  appId?: string;
  appName?: string;
  windowId?: string;
  windowTitle?: string;
  displayId?: number | null;
};

type DesktopCaptureSourceResult = {
  success: boolean;
  sourceId?: string;
  sourceName?: string;
  targetType?: 'screen' | 'window';
  error?: string;
};

const BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS = 1000;
const BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_HIDDEN = 3000;
const ICE_GATHERING_TIMEOUT_MS = 4000;
const DISCONNECTED_GRACE_PERIOD_MS = 5000;

const canRunLocalWebRtcHost = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as any).electronAPI?.invoke);

const canUseLocalMediaCapture = (): boolean =>
  typeof navigator !== 'undefined' &&
  !!navigator.mediaDevices &&
  (typeof navigator.mediaDevices.getUserMedia === 'function' ||
    typeof navigator.mediaDevices.getDisplayMedia === 'function');

const buildDesktopCaptureConstraints = (sourceId: string): MediaStreamConstraints =>
  ({
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: sourceId,
        minFrameRate: 24,
        maxFrameRate: 60,
        minWidth: 1280,
        maxWidth: 2560,
        minHeight: 720,
        maxHeight: 1440,
      },
    },
  }) as MediaStreamConstraints;

const toNumericWindowId = (value: string | undefined): number | undefined => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return undefined;
  }
  const normalized = value.trim().replace(/^window:/, '');
  const parsed = Number.parseInt(normalized, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const resolveDesktopBrowserTarget = (target: WebRtcInputMessage['target']) => {
  const normalizedAppId =
    typeof target.appId === 'string' && target.appId.trim().length > 0 ? target.appId.trim() : '';
  const numericWindowId = toNumericWindowId(target.windowId);

  if (!normalizedAppId && numericWindowId === undefined) {
    return null;
  }

  return {
    appId: normalizedAppId || 'desktop',
    ...(numericWindowId !== undefined ? { windowId: numericWindowId } : {}),
    initiatedBy: 'user',
    source: 'user',
  };
};

const dispatchWebRtcInputMessage = async (
  message: WebRtcInputMessage,
  sessionId: string
): Promise<void> => {
  const target = message.target;
  const options = {
    sessionId,
    source: 'user' as const,
    userInitiated: true,
    userHidden: true,
    hiddenFromConversation: true,
  };

  if (message.type === 'focus') {
    return;
  }

  if (target.streamType === 'browser') {
    const resolvedWindowId =
      typeof target.windowId === 'string' && target.windowId.trim().length > 0
        ? target.windowId.trim()
        : typeof target.tabId === 'number'
          ? String(target.tabId)
          : undefined;
    const desktopBrowserTarget = resolveDesktopBrowserTarget(target);
    if (message.type === 'move' && desktopBrowserTarget) {
      await p1_desktopTools.desktop(
        {
          action: 'move_cursor',
          ...desktopBrowserTarget,
          x: message.x,
          y: message.y,
        } as any,
        'UI: WebRTC live-stream browser move cursor',
        options
      );
      return;
    }
    if (message.type === 'click') {
      await p1_browserTools.browser(
        {
          action: 'click',
          x: message.x,
          y: message.y,
          clickType: message.clickType,
          ...(resolvedWindowId ? { windowId: resolvedWindowId } : {}),
          ...(typeof target.tabId === 'number' ? { tabId: target.tabId } : {}),
        } as any,
        'UI: WebRTC live-stream click',
        options
      );
      return;
    }
    if (message.type === 'key' && desktopBrowserTarget) {
      await p1_desktopTools.desktop(
        {
          action: 'key',
          ...desktopBrowserTarget,
          key: message.key,
          ...(message.modifiers ? { modifiers: message.modifiers } : {}),
        } as any,
        'UI: WebRTC live-stream browser key press',
        options
      );
      return;
    }
    if (message.type === 'scroll') {
      await p1_browserTools.browser(
        {
          action: 'scroll',
          deltaX: message.deltaX,
          deltaY: message.deltaY,
          x: message.x,
          y: message.y,
          ...(resolvedWindowId ? { windowId: resolvedWindowId } : {}),
          ...(typeof target.tabId === 'number' ? { tabId: target.tabId } : {}),
        } as any,
        'UI: WebRTC live-stream scroll',
        options
      );
      return;
    }
    if (message.type === 'type') {
      await p1_browserTools.browser(
        {
          action: 'type_text',
          text: message.text,
          ...(resolvedWindowId ? { windowId: resolvedWindowId } : {}),
          ...(typeof target.tabId === 'number' ? { tabId: target.tabId } : {}),
        } as any,
        'UI: WebRTC live-stream type',
        options
      );
      return;
    }
    return;
  }

  const resolvedAppId = target.streamType === 'app' ? (target.appId ?? '') : 'desktop';
  const numericWindowId = toNumericWindowId(target.windowId);
  const desktopBaseArgs = {
    appId: resolvedAppId,
    ...(typeof target.displayId === 'number' ? { display: target.displayId } : {}),
    ...(target.streamType === 'app' && numericWindowId !== undefined
      ? { windowId: numericWindowId }
      : {}),
    initiatedBy: 'user',
    source: 'user',
  };

  if (message.type === 'move') {
    await p1_desktopTools.desktop(
      {
        action: 'move_cursor',
        ...desktopBaseArgs,
        x: message.x,
        y: message.y,
      } as any,
      'UI: WebRTC live-stream move cursor',
      options
    );
    return;
  }
  if (message.type === 'click') {
    await p1_desktopTools.desktop(
      {
        action: 'click',
        ...desktopBaseArgs,
        x: message.x,
        y: message.y,
        clickType: message.clickType,
        coordinateSystem: message.coordinateSystem,
      } as any,
      'UI: WebRTC live-stream click',
      options
    );
    return;
  }
  if (message.type === 'scroll') {
    const primaryDelta =
      typeof message.deltaY === 'number' && message.deltaY !== 0
        ? message.deltaY
        : typeof message.deltaX === 'number'
          ? message.deltaX
          : 0;
    const direction =
      typeof message.deltaY === 'number' && message.deltaY !== 0
        ? message.deltaY >= 0
          ? 'down'
          : 'up'
        : typeof message.deltaX === 'number' && message.deltaX !== 0
          ? message.deltaX >= 0
            ? 'right'
            : 'left'
          : undefined;
    if (!direction) {
      return;
    }
    await p1_desktopTools.desktop(
      {
        action: 'scroll',
        ...desktopBaseArgs,
        ...(typeof message.x === 'number' ? { x: message.x } : {}),
        ...(typeof message.y === 'number' ? { y: message.y } : {}),
        direction,
        amount: Math.min(Math.abs(primaryDelta), 1000),
      } as any,
      'UI: WebRTC live-stream scroll',
      options
    );
    return;
  }
  if (message.type === 'type') {
    await p1_desktopTools.desktop(
      {
        action: 'type',
        ...desktopBaseArgs,
        text: message.text,
      } as any,
      'UI: WebRTC live-stream type',
      options
    );
    return;
  }
  if (message.type === 'key') {
    await p1_desktopTools.desktop(
      {
        action: 'key',
        ...desktopBaseArgs,
        key: message.key,
        ...(message.modifiers ? { modifiers: message.modifiers } : {}),
      } as any,
      'UI: WebRTC live-stream key press',
      options
    );
  }
};

const getErrorSummary = (error: unknown): Record<string, unknown> => {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
    };
  }
  if (error && typeof error === 'object') {
    return { ...(error as Record<string, unknown>) };
  }
  return { value: error == null ? null : String(error) };
};

const isNotFoundOrGoneError = (error: unknown): boolean => {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : String(error ?? '');
  const normalized = message.toLowerCase();
  return normalized.includes('404') || normalized.includes('410');
};

const waitForIceGatheringComplete = async (
  peer: RTCPeerConnection,
  options?: {
    timeoutMs?: number;
    label?: string;
    streamId?: string;
    webrtcSessionId?: string;
  }
): Promise<void> => {
  if (peer.iceGatheringState === 'complete') {
    return;
  }

  const timeoutMs = options?.timeoutMs ?? ICE_GATHERING_TIMEOUT_MS;

  await new Promise<void>(resolve => {
    let settled = false;
    let timeoutId: number | null = null;

    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      peer.removeEventListener('icegatheringstatechange', handleStateChange);
      if (timeoutId != null) {
        window.clearTimeout(timeoutId);
      }
      resolve();
    };

    const handleStateChange = () => {
      if (peer.iceGatheringState === 'complete') {
        finish();
      }
    };

    peer.addEventListener('icegatheringstatechange', handleStateChange);
    timeoutId = window.setTimeout(() => {
      console.warn('[RemoteDesktopWebRtcHost] Timed out waiting for ICE gathering to complete', {
        label: options?.label,
        streamId: options?.streamId,
        webrtcSessionId: options?.webrtcSessionId,
        iceGatheringState: peer.iceGatheringState,
      });
      finish();
    }, timeoutMs);
  });
};

export function RemoteDesktopWebRtcHostProvider({
  sessionId,
  children,
}: {
  sessionId: string | null;
  children?: React.ReactNode;
}) {
  const sessionIdRef = useRef<string | null>(sessionId);
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const sinceRef = useRef(0);
  const discoverySinceRef = useRef(0);
  const lastHandledRequestRef = useRef<string | null>(null);
  const activeHostTokenRef = useRef(0);
  const pendingSessionPollTimerRef = useRef<number | null>(null);
  const seenPendingSessionIdsRef = useRef<Set<string>>(new Set());
  const emptyDiscoveryPollCountRef = useRef(0);

  const buildNoCacheHeaders = useCallback(
    (headers?: Record<string, string>): Record<string, string> => ({
      'Cache-Control': 'no-cache',
      Pragma: 'no-cache',
      ...(headers ?? {}),
    }),
    []
  );

  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  const cleanupPeer = useCallback(() => {
    if (pollTimerRef.current != null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    try {
      peerRef.current?.close();
    } catch {
      // ignore
    }
    peerRef.current = null;
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    sinceRef.current = 0;
  }, []);

  const stopPendingSessionPolling = useCallback(() => {
    if (pendingSessionPollTimerRef.current != null) {
      window.clearTimeout(pendingSessionPollTimerRef.current);
      pendingSessionPollTimerRef.current = null;
    }
  }, []);

  const getNextDiscoveryPollDelay = useCallback((): number => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
      return BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_HIDDEN;
    }
    return BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS;
  }, []);

  const startHostForRequest = useCallback(
    async (request: RemoteDesktopWebRtcRequest): Promise<boolean> => {
      if (!canRunLocalWebRtcHost()) {
        return false;
      }
      const mountedSessionId = sessionIdRef.current;
      if (mountedSessionId && request.chatSessionId && request.chatSessionId !== mountedSessionId) {
        return false;
      }
      const currentSessionId = request.chatSessionId ?? sessionIdRef.current;
      if (!currentSessionId) {
        return false;
      }
      if (!request?.webrtcSessionId || !request.streamId) {
        return false;
      }
      if (lastHandledRequestRef.current === request.webrtcSessionId) {
        return true;
      }
      if (!canUseLocalMediaCapture()) {
        console.warn(
          '[RemoteDesktopWebRtcHost] Media capture APIs not ready yet; deferring host start',
          {
            sessionId: currentSessionId,
            webrtcSessionId: request.webrtcSessionId,
            streamId: request.streamId,
          }
        );
        return false;
      }
      const hostToken = activeHostTokenRef.current + 1;
      activeHostTokenRef.current = hostToken;
      lastHandledRequestRef.current = request.webrtcSessionId;

      try {
        console.log('[RemoteDesktopWebRtcHost] Starting host for request', {
          sessionId: currentSessionId,
          webrtcSessionId: request.webrtcSessionId,
          streamId: request.streamId,
          streamType: request.streamType,
          appId: request.appId,
          windowId: request.windowId,
          displayId: request.displayId,
        });
        cleanupPeer();

        const sourceResult =
          typeof window !== 'undefined' && window.electronAPI?.invoke
            ? ((await window.electronAPI.invoke('desktop-capture:get-source-id-for-stream', {
                streamId: request.streamId,
                streamType: request.streamType,
                appId: request.appId,
                appName: request.appName,
                windowId: request.windowId,
                windowTitle: request.windowTitle,
                displayId: request.displayId,
              })) as DesktopCaptureSourceResult)
            : null;

        console.log('[RemoteDesktopWebRtcHost] Desktop capture source lookup result', {
          sessionId: currentSessionId,
          webrtcSessionId: request.webrtcSessionId,
          streamId: request.streamId,
          sourceResult,
        });

        if (!sourceResult?.success || typeof sourceResult.sourceId !== 'string') {
          throw new Error(
            sourceResult?.error || `No desktop capture source found for ${request.streamId}`
          );
        }

        const displayStream = await navigator.mediaDevices.getUserMedia(
          buildDesktopCaptureConstraints(sourceResult.sourceId)
        );
        mediaStreamRef.current = displayStream;
        for (const track of displayStream.getVideoTracks()) {
          track.contentHint = 'detail';
          track.addEventListener(
            'ended',
            () => {
              console.warn('[RemoteDesktopWebRtcHost] Capture track ended', {
                streamId: request.streamId,
                webrtcSessionId: request.webrtcSessionId,
              });
              lastHandledRequestRef.current = null;
              cleanupPeer();
            },
            { once: true }
          );
        }

        const peer = new RTCPeerConnection({
          iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
        });
        peerRef.current = peer;
        let disconnectedCleanupTimer: number | null = null;
        let hostCandidateCount = 0;
        const pendingViewerIceCandidates: RTCIceCandidateInit[] = [];
        const isCurrentHost = () =>
          activeHostTokenRef.current === hostToken &&
          lastHandledRequestRef.current === request.webrtcSessionId &&
          peerRef.current === peer;
        const stopHostForCurrentRequest = () => {
          if (disconnectedCleanupTimer != null) {
            window.clearTimeout(disconnectedCleanupTimer);
            disconnectedCleanupTimer = null;
          }
          if (!isCurrentHost()) {
            return;
          }
          activeHostTokenRef.current += 1;
          lastHandledRequestRef.current = null;
          cleanupPeer();
        };
        const flushPendingViewerIceCandidates = async (): Promise<void> => {
          if (!isCurrentHost() || !peer.currentRemoteDescription) {
            return;
          }
          while (pendingViewerIceCandidates.length > 0) {
            const candidate = pendingViewerIceCandidates.shift();
            if (!candidate) {
              continue;
            }
            await peer.addIceCandidate(candidate).catch(error => {
              console.warn(
                '[RemoteDesktopWebRtcHost] Failed to apply queued viewer ICE candidate:',
                error
              );
            });
          }
        };

        peer.onicegatheringstatechange = () => {
          console.log('[RemoteDesktopWebRtcHost] ICE gathering state changed', {
            streamId: request.streamId,
            webrtcSessionId: request.webrtcSessionId,
            iceGatheringState: peer.iceGatheringState,
          });
        };

        peer.oniceconnectionstatechange = () => {
          console.log('[RemoteDesktopWebRtcHost] ICE connection state changed', {
            streamId: request.streamId,
            webrtcSessionId: request.webrtcSessionId,
            iceConnectionState: peer.iceConnectionState,
          });
        };

        peer.onconnectionstatechange = () => {
          console.log('[RemoteDesktopWebRtcHost] Peer connection state changed', {
            streamId: request.streamId,
            webrtcSessionId: request.webrtcSessionId,
            connectionState: peer.connectionState,
          });
          if (peer.connectionState === 'connected') {
            if (disconnectedCleanupTimer != null) {
              window.clearTimeout(disconnectedCleanupTimer);
              disconnectedCleanupTimer = null;
            }
            return;
          }
          if (peer.connectionState === 'disconnected') {
            if (disconnectedCleanupTimer == null) {
              disconnectedCleanupTimer = window.setTimeout(() => {
                disconnectedCleanupTimer = null;
                if (peer.connectionState === 'disconnected') {
                  stopHostForCurrentRequest();
                }
              }, DISCONNECTED_GRACE_PERIOD_MS);
            }
            return;
          }
          if (peer.connectionState === 'closed' || peer.connectionState === 'failed') {
            stopHostForCurrentRequest();
          }
        };

        peer.ondatachannel = event => {
          const channel = event.channel;
          if (
            channel.label !== WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL &&
            channel.label !== WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL
          ) {
            return;
          }
          channel.onmessage = nextEvent => {
            if (!isCurrentHost()) {
              return;
            }
            let parsed: unknown;
            try {
              parsed = JSON.parse(String(nextEvent.data ?? 'null'));
            } catch (error) {
              console.warn('[RemoteDesktopWebRtcHost] Failed to parse input data channel message', {
                error,
                label: channel.label,
              });
              return;
            }
            if (!isWebRtcInputMessage(parsed)) {
              return;
            }
            void dispatchWebRtcInputMessage(parsed, currentSessionId).catch(error => {
              console.warn('[RemoteDesktopWebRtcHost] Failed to dispatch input message', {
                label: channel.label,
                type: parsed.type,
                error,
              });
            });
          };
        };

        for (const track of displayStream.getTracks()) {
          peer.addTrack(track, displayStream);
        }

        const sharedHeaders: Record<string, string> = getRemoteUserAuthHeaders();

        peer.onicecandidate = event => {
          if (!event.candidate) {
            console.log('[RemoteDesktopWebRtcHost] Finished emitting host ICE candidates', {
              streamId: request.streamId,
              webrtcSessionId: request.webrtcSessionId,
              hostCandidateCount,
            });
            return;
          }
          hostCandidateCount += 1;
          void apiClient
            .call({
              method: 'POST',
              path: `/chats/${encodeURIComponent(
                currentSessionId
              )}/remote-desktop/webrtc/sessions/${encodeURIComponent(request.webrtcSessionId)}/ice`,
              headers: sharedHeaders,
              body: {
                from: 'host',
                candidate: event.candidate.toJSON(),
              },
            })
            .catch(error => {
              console.warn('[RemoteDesktopWebRtcHost] Failed to submit host ICE candidate:', error);
            });
        };

        sinceRef.current = 0;
        const pollEvents = async () => {
          if (!isCurrentHost()) {
            return;
          }
          try {
            const payload = await apiClient.call<{ events?: Array<any> }>({
              method: 'GET',
              path: `/chats/${encodeURIComponent(
                currentSessionId
              )}/remote-desktop/webrtc/sessions/${encodeURIComponent(
                request.webrtcSessionId
              )}/events?role=host&since=${sinceRef.current}`,
              headers: buildNoCacheHeaders(getRemoteUserAuthHeaders()),
              skipCache: true,
            });
            const events = Array.isArray(payload?.events) ? payload.events : [];
            for (const event of events) {
              if (!isCurrentHost()) {
                return;
              }
              const ts = typeof event?.timestamp === 'number' ? event.timestamp : sinceRef.current;
              sinceRef.current = Math.max(sinceRef.current, ts);
              if (
                event?.type === 'offer' &&
                event?.payload?.sdp &&
                !peer.currentRemoteDescription
              ) {
                await peer.setRemoteDescription({
                  type: 'offer',
                  sdp: String(event.payload.sdp),
                });
                await flushPendingViewerIceCandidates();
                const answer = await peer.createAnswer();
                await peer.setLocalDescription(answer);
                await waitForIceGatheringComplete(peer, {
                  label: 'host-answer',
                  streamId: request.streamId,
                  webrtcSessionId: request.webrtcSessionId,
                });
                const localAnswer = peer.localDescription;
                await apiClient.call({
                  method: 'POST',
                  path: `/chats/${encodeURIComponent(
                    currentSessionId
                  )}/remote-desktop/webrtc/sessions/${encodeURIComponent(
                    request.webrtcSessionId
                  )}/answer`,
                  headers: sharedHeaders,
                  body: {
                    from: 'host',
                    sdp: localAnswer?.sdp ?? answer.sdp,
                  },
                });
              } else if (event?.type === 'ice' && event?.payload?.candidate) {
                const candidate = event.payload.candidate as RTCIceCandidateInit;
                if (!peer.currentRemoteDescription) {
                  pendingViewerIceCandidates.push(candidate);
                } else {
                  await peer.addIceCandidate(candidate).catch(error => {
                    console.warn(
                      '[RemoteDesktopWebRtcHost] Failed to apply viewer ICE candidate:',
                      error
                    );
                  });
                }
              }
            }
          } catch (error) {
            if (isNotFoundOrGoneError(error)) {
              console.log('[RemoteDesktopWebRtcHost] Stopping host poller for closed session', {
                streamId: request.streamId,
                webrtcSessionId: request.webrtcSessionId,
                error: getErrorSummary(error),
              });
              stopHostForCurrentRequest();
            } else {
              console.warn('[RemoteDesktopWebRtcHost] Failed polling host events:', error);
            }
          } finally {
            if (isCurrentHost()) {
              pollTimerRef.current = window.setTimeout(() => {
                void pollEvents();
              }, 160);
            }
          }
        };
        void pollEvents();
        return true;
      } catch (error) {
        if (activeHostTokenRef.current === hostToken) {
          activeHostTokenRef.current += 1;
          if (lastHandledRequestRef.current === request.webrtcSessionId) {
            lastHandledRequestRef.current = null;
          }
          cleanupPeer();
        }
        console.error('[RemoteDesktopWebRtcHost] Failed to start host for request:', {
          sessionId: currentSessionId,
          webrtcSessionId: request.webrtcSessionId,
          streamId: request.streamId,
          error: getErrorSummary(error),
        });
        return false;
      }
    },
    [cleanupPeer]
  );

  const pollPendingSessions = useCallback(async () => {
    if (!canRunLocalWebRtcHost()) {
      stopPendingSessionPolling();
      return;
    }

    try {
      const payload = await apiClient.call<{
        sessions?: Array<{
          sessionId?: string;
          chatSessionId?: string;
          streamId?: string;
          createdAt?: number;
          target?: {
            streamType?: 'desktop' | 'app' | 'browser';
            appId?: string;
            windowId?: string;
            displayId?: number | null;
          };
        }>;
      }>({
        method: 'GET',
        path: `/chats/remote-desktop/webrtc/sessions?since=${discoverySinceRef.current}`,
        headers: buildNoCacheHeaders(getRemoteUserAuthHeaders()),
        skipCache: true,
      });
      if (payload) {
        const sessions = Array.isArray(payload?.sessions) ? payload.sessions : [];
        if (sessions.length === 0) {
          emptyDiscoveryPollCountRef.current += 1;
        } else {
          emptyDiscoveryPollCountRef.current = 0;
        }
        for (const sessionRecord of sessions) {
          const createdAt =
            typeof sessionRecord?.createdAt === 'number' ? sessionRecord.createdAt : 0;
          discoverySinceRef.current = Math.max(discoverySinceRef.current, createdAt);
          const sessionKey = String(sessionRecord?.sessionId ?? '');
          if (!sessionKey || seenPendingSessionIdsRef.current.has(sessionKey)) {
            continue;
          }
          const request: RemoteDesktopWebRtcRequest = {
            streamId: String(sessionRecord?.streamId ?? ''),
            webrtcSessionId: sessionKey,
            chatSessionId: String(sessionRecord?.chatSessionId ?? ''),
            streamType:
              sessionRecord?.target?.streamType === 'desktop' ||
              sessionRecord?.target?.streamType === 'app' ||
              sessionRecord?.target?.streamType === 'browser'
                ? sessionRecord.target.streamType
                : undefined,
            appId:
              typeof sessionRecord?.target?.appId === 'string'
                ? sessionRecord.target.appId
                : undefined,
            appName:
              typeof (sessionRecord?.target as any)?.appName === 'string'
                ? (sessionRecord?.target as any).appName
                : undefined,
            windowId:
              typeof sessionRecord?.target?.windowId === 'string'
                ? sessionRecord.target.windowId
                : undefined,
            windowTitle:
              typeof (sessionRecord?.target as any)?.windowTitle === 'string'
                ? (sessionRecord?.target as any).windowTitle
                : undefined,
            displayId:
              typeof sessionRecord?.target?.displayId === 'number'
                ? sessionRecord.target.displayId
                : null,
          };
          const mountedSessionId = sessionIdRef.current;
          if (
            mountedSessionId &&
            request.chatSessionId &&
            request.chatSessionId !== mountedSessionId
          ) {
            continue;
          }
          if (request.streamId && request.webrtcSessionId) {
            const handled = await startHostForRequest(request);
            if (handled) {
              seenPendingSessionIdsRef.current.add(sessionKey);
            }
          }
        }
      }
    } catch (error) {
      console.warn('[RemoteDesktopWebRtcHost] Failed polling pending sessions:', error);
    } finally {
      pendingSessionPollTimerRef.current = null;
      if (canRunLocalWebRtcHost()) {
        const nextDelay = getNextDiscoveryPollDelay();
        pendingSessionPollTimerRef.current = window.setTimeout(() => {
          void pollPendingSessions();
        }, nextDelay);
      }
    }
  }, [
    buildNoCacheHeaders,
    getNextDiscoveryPollDelay,
    startHostForRequest,
    stopPendingSessionPolling,
  ]);

  const requestPendingSessionPolling = useCallback(() => {
    if (!canRunLocalWebRtcHost()) {
      return;
    }
    if (pendingSessionPollTimerRef.current == null) {
      void pollPendingSessions();
    }
  }, [pollPendingSessions]);

  useEffect(() => {
    if (!canRunLocalWebRtcHost()) {
      return;
    }
    // Public remote viewers do not dispatch local bridge events in this window,
    // so ensure host-side session discovery starts proactively.
    requestPendingSessionPolling();
    return () => {
      stopPendingSessionPolling();
    };
  }, [requestPendingSessionPolling, stopPendingSessionPolling]);

  useEffect(() => {
    const handleSessionEvent = (event: CustomEvent<{ type: string; data?: unknown }>) => {
      if (event.detail?.type !== 'remote_desktop_webrtc_request') {
        return;
      }
      const data = event.detail?.data as RemoteDesktopWebRtcRequest | undefined;
      if (!data?.webrtcSessionId || !data?.streamId) {
        return;
      }
      emptyDiscoveryPollCountRef.current = 0;
      requestPendingSessionPolling();
      void startHostForRequest(data).then(handled => {
        if (handled) {
          seenPendingSessionIdsRef.current.add(data.webrtcSessionId);
        }
      });
    };

    let sessionEventName: string | null = null;
    if (sessionId) {
      sessionEventName = `aglit-session-event-${sessionId}`;
      window.addEventListener(sessionEventName as any, handleSessionEvent as any);
    }

    return () => {
      if (sessionEventName) {
        window.removeEventListener(sessionEventName as any, handleSessionEvent as any);
      }
    };
  }, [requestPendingSessionPolling, sessionId, startHostForRequest]);

  useEffect(() => {
    const handleGlobal = (
      event: CustomEvent<{ type: string; data?: unknown; sessionId?: string }>
    ) => {
      if (event.detail?.type !== 'remote_desktop_webrtc_request') {
        return;
      }
      const targetSessionId =
        typeof event.detail?.sessionId === 'string' ? event.detail.sessionId : null;
      const currentSessionId = sessionIdRef.current;
      if (targetSessionId && currentSessionId && targetSessionId !== currentSessionId) {
        return;
      }
      const data = event.detail?.data as RemoteDesktopWebRtcRequest | undefined;
      if (!data?.webrtcSessionId || !data?.streamId) {
        return;
      }
      emptyDiscoveryPollCountRef.current = 0;
      requestPendingSessionPolling();
      void startHostForRequest(data).then(handled => {
        if (handled) {
          seenPendingSessionIdsRef.current.add(data.webrtcSessionId);
        }
      });
    };

    window.addEventListener('aglit-remote-desktop-webrtc-request' as any, handleGlobal as any);
    return () => {
      window.removeEventListener('aglit-remote-desktop-webrtc-request' as any, handleGlobal as any);
    };
  }, [requestPendingSessionPolling, startHostForRequest]);

  useEffect(() => {
    return () => {
      cleanupPeer();
      stopPendingSessionPolling();
    };
  }, [cleanupPeer, stopPendingSessionPolling]);

  return <>{children}</>;
}
