import { useCallback, useEffect, useRef } from 'react';

import apiClient from '../../api/api-client';
import { getApiUrl, getRemoteUserAuthHeaders, isRemoteUserChat } from '../../config/api';

type RemoteDesktopWebRtcRequest = {
  streamId: string;
  webrtcSessionId: string;
  chatSessionId?: string;
};

type DesktopCaptureSourceResult = {
  success: boolean;
  sourceId?: string;
  sourceName?: string;
  targetType?: 'screen' | 'window';
  error?: string;
};

const BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS = 1000;
const ICE_GATHERING_TIMEOUT_MS = 4000;

const isPublicRemoteChat = (): boolean =>
  typeof window !== 'undefined' && (window as any).__CHAT_MODE__ === 'public';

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
  const pendingSessionPollTimerRef = useRef<number | null>(null);
  const seenPendingSessionIdsRef = useRef<Set<string>>(new Set());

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

  const startHostForRequest = useCallback(
    async (request: RemoteDesktopWebRtcRequest) => {
      if (isRemoteUserChat() || isPublicRemoteChat()) {
        return;
      }
      const currentSessionId = request.chatSessionId ?? sessionIdRef.current;
      if (!currentSessionId) {
        return;
      }
      if (!request?.webrtcSessionId || !request.streamId) {
        return;
      }
      if (lastHandledRequestRef.current === request.webrtcSessionId) {
        return;
      }
      lastHandledRequestRef.current = request.webrtcSessionId;

      try {
        cleanupPeer();

        const sourceResult =
          typeof window !== 'undefined' && window.electronAPI?.invoke
            ? ((await window.electronAPI.invoke('desktop-capture:get-source-id-for-stream', {
                streamId: request.streamId,
              })) as DesktopCaptureSourceResult)
            : null;

        const displayStream =
          sourceResult?.success && typeof sourceResult.sourceId === 'string'
            ? await navigator.mediaDevices.getUserMedia(
                buildDesktopCaptureConstraints(sourceResult.sourceId)
              )
            : await navigator.mediaDevices.getDisplayMedia({
                video: {
                  frameRate: { ideal: 60, max: 60 },
                  width: { ideal: 1920, max: 2560 },
                  height: { ideal: 1080, max: 1440 },
                },
                audio: false,
              });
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
        let hostCandidateCount = 0;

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
        };

        for (const track of displayStream.getTracks()) {
          peer.addTrack(track, displayStream);
        }

        const sharedHeaders: Record<string, string> = {
          'Content-Type': 'application/json',
          ...getRemoteUserAuthHeaders(),
        };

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
          void fetch(
            getApiUrl(
              `/chats/${encodeURIComponent(
                currentSessionId
              )}/remote-desktop/webrtc/sessions/${encodeURIComponent(request.webrtcSessionId)}/ice`
            ),
            {
              method: 'POST',
              headers: sharedHeaders,
              body: JSON.stringify({
                from: 'host',
                candidate: event.candidate.toJSON(),
              }),
            }
          ).catch(error => {
            console.warn('[RemoteDesktopWebRtcHost] Failed to submit host ICE candidate:', error);
          });
        };

        sinceRef.current = 0;
        const pollEvents = async () => {
          if (!peerRef.current) {
            return;
          }
          try {
            const response = await fetch(
              getApiUrl(
                `/chats/${encodeURIComponent(
                  currentSessionId
                )}/remote-desktop/webrtc/sessions/${encodeURIComponent(
                  request.webrtcSessionId
                )}/events?role=host&since=${sinceRef.current}`
              ),
              {
                method: 'GET',
                headers: buildNoCacheHeaders(getRemoteUserAuthHeaders()),
                cache: 'no-store',
              }
            );
            if (response.ok) {
              const payload = await response.json();
              const events = Array.isArray(payload?.events) ? payload.events : [];
              for (const event of events) {
                const ts =
                  typeof event?.timestamp === 'number' ? event.timestamp : sinceRef.current;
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
                  const answer = await peer.createAnswer();
                  await peer.setLocalDescription(answer);
                  await waitForIceGatheringComplete(peer, {
                    label: 'host-answer',
                    streamId: request.streamId,
                    webrtcSessionId: request.webrtcSessionId,
                  });
                  const localAnswer = peer.localDescription;
                  await fetch(
                    getApiUrl(
                      `/chats/${encodeURIComponent(
                        currentSessionId
                      )}/remote-desktop/webrtc/sessions/${encodeURIComponent(
                        request.webrtcSessionId
                      )}/answer`
                    ),
                    {
                      method: 'POST',
                      headers: sharedHeaders,
                      body: JSON.stringify({
                        from: 'host',
                        sdp: localAnswer?.sdp ?? answer.sdp,
                      }),
                    }
                  );
                } else if (event?.type === 'ice' && event?.payload?.candidate) {
                  await peer.addIceCandidate(event.payload.candidate).catch(() => {
                    // ignore race when remote description isn't set yet
                  });
                }
              }
            }
          } catch (error) {
            console.warn('[RemoteDesktopWebRtcHost] Failed polling host events:', error);
          } finally {
            if (peerRef.current) {
              pollTimerRef.current = window.setTimeout(() => {
                void pollEvents();
              }, 160);
            }
          }
        };
        void pollEvents();
      } catch (error) {
        lastHandledRequestRef.current = null;
        cleanupPeer();
        console.error('[RemoteDesktopWebRtcHost] Failed to start host for request:', {
          sessionId: currentSessionId,
          webrtcSessionId: request.webrtcSessionId,
          streamId: request.streamId,
          error,
        });
      }
    },
    [cleanupPeer]
  );

  const pollPendingSessions = useCallback(async () => {
    if (isRemoteUserChat() || isPublicRemoteChat()) {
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
        }>;
      }>({
        method: 'GET',
        path: `/chats/remote-desktop/webrtc/sessions?since=${discoverySinceRef.current}`,
        headers: buildNoCacheHeaders(getRemoteUserAuthHeaders()),
        skipCache: true,
      });
      if (payload) {
        const sessions = Array.isArray(payload?.sessions) ? payload.sessions : [];
        for (const sessionRecord of sessions) {
          const createdAt =
            typeof sessionRecord?.createdAt === 'number' ? sessionRecord.createdAt : 0;
          discoverySinceRef.current = Math.max(discoverySinceRef.current, createdAt);
          const sessionKey = String(sessionRecord?.sessionId ?? '');
          if (!sessionKey || seenPendingSessionIdsRef.current.has(sessionKey)) {
            continue;
          }
          seenPendingSessionIdsRef.current.add(sessionKey);
          const request: RemoteDesktopWebRtcRequest = {
            streamId: String(sessionRecord?.streamId ?? ''),
            webrtcSessionId: sessionKey,
            chatSessionId: String(sessionRecord?.chatSessionId ?? ''),
          };
          if (request.streamId && request.webrtcSessionId) {
            void startHostForRequest(request);
          }
        }
      }
    } catch (error) {
      console.warn('[RemoteDesktopWebRtcHost] Failed polling pending sessions:', error);
    } finally {
      pendingSessionPollTimerRef.current = null;
      if (!isRemoteUserChat() && !isPublicRemoteChat()) {
        pendingSessionPollTimerRef.current = window.setTimeout(() => {
          void pollPendingSessions();
        }, BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS);
      }
    }
  }, [buildNoCacheHeaders, startHostForRequest, stopPendingSessionPolling]);

  const requestPendingSessionPolling = useCallback(() => {
    if (isRemoteUserChat() || isPublicRemoteChat()) {
      return;
    }
    if (pendingSessionPollTimerRef.current == null) {
      void pollPendingSessions();
    }
  }, [pollPendingSessions]);

  useEffect(() => {
    if (isRemoteUserChat() || isPublicRemoteChat()) {
      return;
    }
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
      requestPendingSessionPolling();
      void startHostForRequest(data);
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
      requestPendingSessionPolling();
      void startHostForRequest(data);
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
