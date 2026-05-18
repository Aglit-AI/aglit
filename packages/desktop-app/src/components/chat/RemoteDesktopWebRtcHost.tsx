import { useCallback, useEffect, useRef } from 'react';

import { RuntimeApiEndpoint } from '@aglit-ai/types';

import { getRuntimeAPI } from '../../api/runtime-api';
import { getRemoteDeviceId, getRemoteWorkspaceIdFromLocation } from '../../config/api';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { buildLoopbackHostWebRtcPath } from './live-stream/remoteDesktopWebRtcHostPath';
import {
  WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL,
  WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL,
  type WebRtcInputMessage,
  formatWebRtcDebugPayload,
  isWebRtcInputMessage,
  normalizeWebRtcIceServers,
  summarizeWebRtcIceCandidate,
  summarizeWebRtcIceServers,
  summarizeWebRtcSelectedCandidatePairs,
} from './live-stream/webRtcLiveStreamShared';

type RemoteDesktopWebRtcRequest = {
  streamId: string;
  webrtcSessionId: string;
  chatSessionId?: string;
  agentId?: string;
  iceServers?: RTCIceServer[];
  createdAt?: number;
  updatedAt?: number;
  discoveryUpdatedAt?: number;
  streamType?: 'desktop' | 'app' | 'browser';
  appId?: string;
  appName?: string;
  windowId?: string;
  windowTitle?: string;
  displayId?: number | null;
};

type LocalWebRtcPendingSessionsResult = {
  success?: boolean;
  sessions?: Array<{
    sessionId?: string;
    chatSessionId?: string;
    agentId?: string;
    streamId?: string;
    createdAt?: number;
    updatedAt?: number;
    discoveryUpdatedAt?: number;
    iceServers?: RTCIceServer[];
    target?: {
      streamType?: 'desktop' | 'app' | 'browser';
      appId?: string;
      appName?: string;
      windowId?: string;
      windowTitle?: string;
      displayId?: number | null;
    };
  }>;
  error?: string;
};

type LocalWebRtcCapturedFrameResult = {
  success?: boolean;
  mimeType?: string;
  dataBase64?: string;
  error?: string;
};

type DesktopCaptureSourceResult = {
  success: boolean;
  sourceId?: string;
  sourceName?: string;
  targetType?: 'screen' | 'window';
  error?: string;
};

type LocalWebRtcEventsResult = {
  success?: boolean;
  events?: Array<any>;
  error?: string;
};

type HostWebRtcErrorPayload = {
  message: string;
  code?: string;
  recoverable?: boolean;
  permission?: 'screen-recording';
};

type ActiveWebRtcHostConnection = {
  request: RemoteDesktopWebRtcRequest;
  peer: RTCPeerConnection;
  mediaStream: MediaStream;
  mediaCleanup: (() => void) | null;
  pollTimer: number | null;
  since: number;
  token: number;
  agentId: string;
  lastHostEventAt: number;
  pendingMoveMessage: { message: WebRtcInputMessage; sessionId: string } | null;
  moveDispatchTimer: number | null;
  moveDispatchInFlight: boolean;
  reliableInputQueue: Promise<void>;
};

const BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS = 100;
const BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_ACTIVE = 500;
const BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_WARM_IDLE = 300;
const BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_COLD_IDLE = 1000;
const BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_HIDDEN = 1000;
const DISCONNECTED_GRACE_PERIOD_MS = 5000;
const HOST_SESSION_NOT_FOUND_RETRY_LIMIT = 8;
const HOST_SESSION_NOT_FOUND_RETRY_DELAY_MS = 100;
const HOST_CAPTURE_FAILURE_ABORT_THRESHOLD = 3;
const DESKTOP_WEBRTC_TARGET_FPS = 24;
const DESKTOP_WEBRTC_MAX_FPS = 30;
const DESKTOP_WEBRTC_CAPTURE_WIDTH = 3840;
const DESKTOP_WEBRTC_CAPTURE_HEIGHT = 2400;
const DESKTOP_WEBRTC_MIN_CAPTURE_WIDTH = 1920;
const DESKTOP_WEBRTC_MIN_CAPTURE_HEIGHT = 1200;
const DESKTOP_WEBRTC_MAX_BITRATE_BPS = 18_000_000;
const DESKTOP_WEBRTC_NATIVE_SOURCE_LOOKUP_TIMEOUT_MS = 2_500;

const canRunLocalWebRtcHost = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as any).electronAPI?.invoke);

const canUseFrameBackedWebRtcCapture = (): boolean =>
  typeof window !== 'undefined' &&
  typeof HTMLCanvasElement !== 'undefined' &&
  typeof HTMLCanvasElement.prototype.captureStream === 'function';

const canUseLocalMediaCapture = (): boolean =>
  typeof navigator !== 'undefined' &&
  !!navigator.mediaDevices &&
  (typeof navigator.mediaDevices.getUserMedia === 'function' ||
    typeof navigator.mediaDevices.getDisplayMedia === 'function');

const canUseElectronWebRtcSignalingBridge = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as any).electronAPI?.invoke);

const buildDesktopCaptureConstraints = (sourceId: string): MediaStreamConstraints =>
  ({
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: sourceId,
        minFrameRate: DESKTOP_WEBRTC_TARGET_FPS,
        maxFrameRate: DESKTOP_WEBRTC_MAX_FPS,
        minWidth: DESKTOP_WEBRTC_MIN_CAPTURE_WIDTH,
        minHeight: DESKTOP_WEBRTC_MIN_CAPTURE_HEIGHT,
        maxWidth: DESKTOP_WEBRTC_CAPTURE_WIDTH,
        maxHeight: DESKTOP_WEBRTC_CAPTURE_HEIGHT,
      },
    },
  }) as MediaStreamConstraints;

const applyDesktopVideoSenderQualityProfile = (peer: RTCPeerConnection): void => {
  for (const sender of peer.getSenders()) {
    if (sender.track?.kind !== 'video') {
      continue;
    }

    const parameters = sender.getParameters();
    const nextEncodings =
      Array.isArray(parameters.encodings) && parameters.encodings.length > 0
        ? parameters.encodings.map(encoding => ({
            ...encoding,
            maxBitrate: Math.max(encoding.maxBitrate ?? 0, DESKTOP_WEBRTC_MAX_BITRATE_BPS),
            maxFramerate: Math.max(encoding.maxFramerate ?? 0, DESKTOP_WEBRTC_TARGET_FPS),
            scaleResolutionDownBy: 1,
          }))
        : [
            {
              maxBitrate: DESKTOP_WEBRTC_MAX_BITRATE_BPS,
              maxFramerate: DESKTOP_WEBRTC_TARGET_FPS,
              scaleResolutionDownBy: 1,
            },
          ];

    void sender
      .setParameters({
        ...parameters,
        degradationPreference: 'maintain-resolution',
        encodings: nextEncodings,
      })
      .catch(error => {
        console.warn('[RemoteDesktopWebRtcHost] Failed to raise video sender quality profile', {
          error,
        });
      });
  }
};

const dispatchWebRtcInputMessage = async (
  message: WebRtcInputMessage,
  sessionId: string,
  agentId?: string | null
): Promise<void> => {
  const electronInvoke =
    typeof window !== 'undefined' &&
    window.electronAPI &&
    typeof window.electronAPI.invoke === 'function'
      ? window.electronAPI.invoke.bind(window.electronAPI)
      : null;

  if (electronInvoke) {
    const result = (await electronInvoke('remote-desktop:dispatch-webrtc-input', {
      sessionId,
      ...(typeof agentId === 'string' && agentId.trim().length > 0
        ? { agentId: agentId.trim() }
        : {}),
      message,
    })) as { success?: boolean; error?: string } | null;
    if (!result?.success) {
      throw new Error(result?.error || 'Failed to dispatch WebRTC input over IPC');
    }
    return;
  }

  await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.SUBMIT_REMOTE_DESKTOP_WEB_RTC_INPUT, {
    input: {
      sessionId,
      body:
        typeof agentId === 'string' && agentId.trim().length > 0
          ? { ...message, agentId: agentId.trim() }
          : message,
    },
  });
};

const getElectronInvoke = (): ((channel: string, ...args: any[]) => Promise<unknown>) | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const electronInvoke = (window as any).electronAPI?.invoke;
  if (typeof electronInvoke !== 'function') {
    return null;
  }

  return electronInvoke.bind((window as any).electronAPI) as (
    channel: string,
    ...args: any[]
  ) => Promise<unknown>;
};

const buildBrowserFrameCaptureUrl = (sessionId: string, streamId: string): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const prefix = getRemoteRuntime().apiBasePath;
  if (!prefix) {
    return null;
  }

  const url = new URL(
    `${prefix}/session-assets/${encodeURIComponent(sessionId)}/live-streams/frame/${encodeURIComponent(streamId)}`,
    window.location.origin
  );
  const locationParams = new URLSearchParams(window.location.search);
  const workspaceId = getRemoteWorkspaceIdFromLocation();
  const deviceId = getRemoteDeviceId();
  const surface = locationParams.get('surface')?.trim();
  const mode = locationParams.get('mode')?.trim();

  if (workspaceId && !url.searchParams.has('workspaceId')) {
    url.searchParams.set('workspaceId', workspaceId);
  }
  if (deviceId && !url.searchParams.has('deviceId')) {
    url.searchParams.set('deviceId', deviceId);
  }
  if (sessionId && !url.searchParams.has('sessionId')) {
    url.searchParams.set('sessionId', sessionId);
  }
  if (surface && !url.searchParams.has('surface')) {
    url.searchParams.set('surface', surface);
  }
  if (mode && !url.searchParams.has('mode')) {
    url.searchParams.set('mode', mode);
  }

  return buildHostWebRtcPath(`${url.pathname}${url.search}`);
};

const captureFrameOverHttp = async (
  sessionId: string,
  streamId: string
): Promise<LocalWebRtcCapturedFrameResult | null> => {
  const targetUrl = buildBrowserFrameCaptureUrl(sessionId, streamId);
  if (!targetUrl) {
    return null;
  }

  const response = await getRuntimeAPI().fetchRaw('GET', targetUrl, undefined, {
    cache: 'no-store',
  });

  if (!response.ok) {
    let message = `Frame capture HTTP ${response.status}`;
    try {
      const contentType = response.headers.get('content-type') ?? '';
      if (contentType.includes('application/json')) {
        const payload = (await response.json()) as { error?: string };
        if (typeof payload?.error === 'string' && payload.error.trim().length > 0) {
          message = payload.error.trim();
        }
      }
    } catch {
      // Ignore response parsing failures and preserve the status-based message.
    }
    throw new Error(message);
  }

  const blob = await response.blob();
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const binary = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
  return {
    success: true,
    mimeType: blob.type || 'image/png',
    dataBase64: btoa(binary),
  };
};

const buildHostWebRtcPath = (path: string): string => {
  if (typeof window === 'undefined') {
    return path;
  }

  const workspaceId = getRemoteWorkspaceIdFromLocation();
  const deviceId = getRemoteDeviceId();

  if (!workspaceId && !deviceId) {
    return path;
  }

  return buildLoopbackHostWebRtcPath({
    path,
    pageSearch: window.location.search,
    workspaceId,
    deviceId,
  });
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

const getRemoteDesktopHostFailurePayload = (error: unknown): HostWebRtcErrorPayload | null => {
  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : String(error);
  const normalized = message.toLowerCase();

  if (
    normalized.includes('screen recording permission') ||
    normalized.includes('screen capture permission') ||
    normalized.includes('privacy & security > screen recording') ||
    normalized.includes('declined tccs') ||
    normalized.includes('screen capture helper was denied')
  ) {
    return {
      message,
      code: 'screen-recording-permission-required',
      recoverable: false,
      permission: 'screen-recording',
    };
  }

  if (
    normalized.includes('capture timed out') ||
    normalized.includes('failed to capture') ||
    normalized.includes('thumbnail is empty')
  ) {
    return {
      message,
      code: 'host-capture-failed',
      recoverable: false,
    };
  }

  return null;
};

const decodeCapturedFrameSource = async (
  bytes: Uint8Array,
  mimeType: string
): Promise<CanvasImageSource> => {
  const arrayBuffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(new Blob([arrayBuffer], { type: mimeType }));
  }

  const objectUrl = URL.createObjectURL(new Blob([arrayBuffer], { type: mimeType }));
  try {
    const image = new Image();
    image.decoding = 'async';
    image.src = objectUrl;
    if (typeof image.decode === 'function') {
      await image.decode();
    } else {
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error('Failed to decode captured frame image'));
      });
    }
    return image;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
};

export function RemoteDesktopWebRtcHostProvider({
  sessionId,
  children,
}: {
  sessionId: string | null;
  children?: React.ReactNode;
}) {
  const sessionIdRef = useRef<string | null>(sessionId);
  const activeHostsRef = useRef<Map<string, ActiveWebRtcHostConnection>>(new Map());
  const hostTokenRef = useRef(0);
  const discoverySinceRef = useRef(0);
  const pendingSessionPollTimerRef = useRef<number | null>(null);
  const pendingSessionPollInFlightRef = useRef(false);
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

  const cleanupHostConnection = useCallback((webrtcSessionId: string) => {
    const connection = activeHostsRef.current.get(webrtcSessionId);
    if (!connection) {
      return;
    }
    activeHostsRef.current.delete(webrtcSessionId);
    if (connection.pollTimer != null) {
      window.clearTimeout(connection.pollTimer);
      connection.pollTimer = null;
    }
    if (connection.moveDispatchTimer != null) {
      window.clearTimeout(connection.moveDispatchTimer);
      connection.moveDispatchTimer = null;
    }
    try {
      connection.mediaCleanup?.();
    } catch {
      // ignore cleanup races
    }
    try {
      connection.peer.close();
    } catch {
      // ignore cleanup races
    }
    for (const track of connection.mediaStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore cleanup races
      }
    }
  }, []);

  const cleanupPeer = useCallback(() => {
    for (const webrtcSessionId of Array.from(activeHostsRef.current.keys())) {
      cleanupHostConnection(webrtcSessionId);
    }
  }, [cleanupHostConnection]);

  const enqueueReliableInput = useCallback(
    (
      connection: ActiveWebRtcHostConnection,
      message: WebRtcInputMessage,
      currentSessionId: string
    ) => {
      connection.reliableInputQueue = connection.reliableInputQueue
        .catch(() => {
          // Keep the queue alive after a prior failure.
        })
        .then(async () => {
          await dispatchWebRtcInputMessage(message, currentSessionId, connection.agentId);
        });
      return connection.reliableInputQueue;
    },
    []
  );

  const scheduleMoveDispatch = useCallback((connection: ActiveWebRtcHostConnection) => {
    if (connection.moveDispatchTimer != null || connection.moveDispatchInFlight) {
      return;
    }
    connection.moveDispatchTimer = window.setTimeout(() => {
      connection.moveDispatchTimer = null;
      if (connection.moveDispatchInFlight) {
        return;
      }
      const pending = connection.pendingMoveMessage;
      connection.pendingMoveMessage = null;
      if (!pending) {
        return;
      }
      connection.moveDispatchInFlight = true;
      void dispatchWebRtcInputMessage(pending.message, pending.sessionId, connection.agentId)
        .then(() => {
          console.log('[RemoteDesktopWebRtcHost] Dispatched coalesced move input', {
            type: pending.message.type,
            target: pending.message.target,
            sessionId: pending.sessionId,
            webrtcSessionId: connection.request.webrtcSessionId,
          });
        })
        .catch(error => {
          console.warn('[RemoteDesktopWebRtcHost] Failed to dispatch coalesced move input', {
            type: pending.message.type,
            target: pending.message.target,
            webrtcSessionId: connection.request.webrtcSessionId,
            error,
          });
        })
        .finally(() => {
          connection.moveDispatchInFlight = false;
          if (connection.pendingMoveMessage) {
            scheduleMoveDispatch(connection);
          }
        });
    }, 16);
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
    if (activeHostsRef.current.size > 0) {
      return BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_ACTIVE;
    }
    if (emptyDiscoveryPollCountRef.current >= 12) {
      return BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_COLD_IDLE;
    }
    if (emptyDiscoveryPollCountRef.current >= 4) {
      return BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS_WARM_IDLE;
    }
    return BACKGROUND_WEBRTC_DISCOVERY_POLL_INTERVAL_MS;
  }, []);

  function isHostConnectionActive(connection: ActiveWebRtcHostConnection): boolean {
    const peerTransportConnected =
      ['connected', 'completed'].includes(connection.peer.iceConnectionState) &&
      ['connected'].includes(connection.peer.connectionState);
    const hasRecentHostActivity =
      connection.lastHostEventAt > 0 && Date.now() - connection.lastHostEventAt < 2500;
    return (
      !['failed', 'closed', 'disconnected'].includes(connection.peer.connectionState) &&
      !['failed', 'closed', 'disconnected'].includes(connection.peer.iceConnectionState) &&
      (peerTransportConnected || hasRecentHostActivity)
    );
  }

  const startHostForRequest = useCallback(
    async (request: RemoteDesktopWebRtcRequest): Promise<boolean> => {
      if (!canRunLocalWebRtcHost()) {
        return false;
      }
      const mountedSessionId = sessionIdRef.current;
      if (mountedSessionId && request.chatSessionId && request.chatSessionId !== mountedSessionId) {
        if ((window as any).__AGLIT_DEBUG_WEBRTC__ === true) {
          console.log('[RemoteDesktopWebRtcHost] Skipping pending request for different session', {
            mountedSessionId,
            requestChatSessionId: request.chatSessionId,
            webrtcSessionId: request.webrtcSessionId,
            streamId: request.streamId,
          });
        }
        return false;
      }
      const currentSessionId = request.chatSessionId ?? sessionIdRef.current;
      if (!currentSessionId) {
        if ((window as any).__AGLIT_DEBUG_WEBRTC__ === true) {
          console.log(
            '[RemoteDesktopWebRtcHost] Skipping pending request without session context',
            {
              mountedSessionId,
              requestChatSessionId: request.chatSessionId,
              webrtcSessionId: request.webrtcSessionId,
              streamId: request.streamId,
            }
          );
        }
        return false;
      }
      if (!request?.webrtcSessionId || !request.streamId) {
        return false;
      }
      const existingConnection = activeHostsRef.current.get(request.webrtcSessionId);
      if (existingConnection && isHostConnectionActive(existingConnection)) {
        return true;
      }
      if (existingConnection) {
        console.warn('[RemoteDesktopWebRtcHost] Clearing stale host connection', {
          sessionId: currentSessionId,
          webrtcSessionId: request.webrtcSessionId,
          streamId: request.streamId,
          connectionState: existingConnection.peer.connectionState,
          iceConnectionState: existingConnection.peer.iceConnectionState,
        });
        cleanupHostConnection(request.webrtcSessionId);
      }
      if (!canUseLocalMediaCapture() && !canUseFrameBackedWebRtcCapture()) {
        console.warn(
          '[RemoteDesktopWebRtcHost] WebRTC capture APIs not ready yet; deferring host start',
          {
            sessionId: currentSessionId,
            webrtcSessionId: request.webrtcSessionId,
            streamId: request.streamId,
          }
        );
        return false;
      }
      const incomingRequestCreatedAt =
        typeof request.createdAt === 'number' && request.createdAt > 0
          ? request.createdAt
          : Date.now();
      const activeAgentId =
        typeof request.agentId === 'string' && request.agentId.trim().length > 0
          ? request.agentId.trim()
          : null;
      if (!activeAgentId) {
        console.warn('[RemoteDesktopWebRtcHost] Ignoring WebRTC request without agentId', {
          sessionId: currentSessionId,
          webrtcSessionId: request.webrtcSessionId,
          streamId: request.streamId,
        });
        return false;
      }
      const hostToken = hostTokenRef.current + 1;
      hostTokenRef.current = hostToken;
      const normalizedRequest: RemoteDesktopWebRtcRequest = {
        ...request,
        createdAt: incomingRequestCreatedAt,
        chatSessionId: currentSessionId,
      };
      const hostStartRequestedAt = Date.now();

      try {
        const reportHostError = async (payload: HostWebRtcErrorPayload): Promise<void> => {
          const electronInvoke = getElectronInvoke();
          if (!electronInvoke) {
            return;
          }
          try {
            const result = (await electronInvoke('remote-desktop:webrtc-report-host-error', {
              sessionId: request.webrtcSessionId,
              message: payload.message,
              code: payload.code,
              recoverable: payload.recoverable,
              permission: payload.permission,
            })) as { success?: boolean; error?: string } | null;
            if (!result?.success) {
              throw new Error(result?.error || 'Failed to report host WebRTC error');
            }
          } catch (error) {
            console.warn('[RemoteDesktopWebRtcHost] Failed to report host WebRTC error', {
              sessionId: currentSessionId,
              webrtcSessionId: request.webrtcSessionId,
              streamId: request.streamId,
              payload,
              error,
            });
          }
        };

        const requestScreenRecordingRecovery = async (): Promise<void> => {
          if (typeof window === 'undefined') {
            return;
          }
          try {
            const response = await window.electronAPI?.requestMacOSPermission?.('screen-recording');
            console.warn('[RemoteDesktopWebRtcHost] Requested macOS screen recording recovery', {
              sessionId: currentSessionId,
              webrtcSessionId: request.webrtcSessionId,
              response,
            });
          } catch (error) {
            console.warn(
              '[RemoteDesktopWebRtcHost] Failed to request macOS screen recording recovery',
              {
                sessionId: currentSessionId,
                webrtcSessionId: request.webrtcSessionId,
                error,
              }
            );
          }
        };

        console.log('[RemoteDesktopWebRtcHost] Starting host for request', {
          sessionId: currentSessionId,
          webrtcSessionId: request.webrtcSessionId,
          streamId: request.streamId,
          streamType: request.streamType,
          appId: request.appId,
          windowId: request.windowId,
          displayId: request.displayId,
          hostStartDelayMs: Date.now() - hostStartRequestedAt,
        });

        let displayStream: MediaStream | null = null;
        let mediaCleanup: (() => void) | null = null;
        let abortHostFromCapture: (() => void) | null = null;

        if (canUseLocalMediaCapture()) {
          const sourceLookupStartedAt = Date.now();
          const sourceResult =
            typeof window !== 'undefined' && window.electronAPI?.invoke
              ? ((await Promise.race([
                  window.electronAPI.invoke('desktop-capture:get-source-id-for-stream', {
                    streamId: request.streamId,
                    streamType: request.streamType,
                    appId: request.appId,
                    appName: request.appName,
                    windowId: request.windowId,
                    windowTitle: request.windowTitle,
                    displayId: request.displayId,
                  }),
                  new Promise<DesktopCaptureSourceResult>(resolve => {
                    window.setTimeout(() => {
                      resolve({
                        success: false,
                        error: `Native desktop capture source lookup timed out after ${DESKTOP_WEBRTC_NATIVE_SOURCE_LOOKUP_TIMEOUT_MS}ms`,
                      });
                    }, DESKTOP_WEBRTC_NATIVE_SOURCE_LOOKUP_TIMEOUT_MS);
                  }),
                ])) as DesktopCaptureSourceResult)
              : null;

          console.log('[RemoteDesktopWebRtcHost] Desktop capture source lookup result', {
            sessionId: currentSessionId,
            webrtcSessionId: request.webrtcSessionId,
            streamId: request.streamId,
            sourceResult,
            sourceLookupMs: Date.now() - sourceLookupStartedAt,
          });

          if (sourceResult?.success && typeof sourceResult.sourceId === 'string') {
            try {
              const getUserMediaStartedAt = Date.now();
              displayStream = await navigator.mediaDevices.getUserMedia(
                buildDesktopCaptureConstraints(sourceResult.sourceId)
              );
              console.log('[RemoteDesktopWebRtcHost] Native desktop capture ready', {
                sessionId: currentSessionId,
                webrtcSessionId: request.webrtcSessionId,
                streamId: request.streamId,
                getUserMediaMs: Date.now() - getUserMediaStartedAt,
                startupMs: Date.now() - hostStartRequestedAt,
              });
            } catch (error) {
              const failurePayload = getRemoteDesktopHostFailurePayload(error);
              if (failurePayload?.permission === 'screen-recording') {
                await reportHostError(failurePayload);
                await requestScreenRecordingRecovery();
                throw new Error(failurePayload.message);
              }
              console.warn(
                '[RemoteDesktopWebRtcHost] Native desktop capture failed; falling back to frame-backed capture',
                {
                  sessionId: currentSessionId,
                  webrtcSessionId: request.webrtcSessionId,
                  streamId: request.streamId,
                  error,
                }
              );
            }
          }
        }

        if (!displayStream) {
          if (!canUseFrameBackedWebRtcCapture()) {
            throw new Error('No WebRTC capture path available');
          }

          const captureCanvas = document.createElement('canvas');
          captureCanvas.width = DESKTOP_WEBRTC_MIN_CAPTURE_WIDTH;
          captureCanvas.height = DESKTOP_WEBRTC_MIN_CAPTURE_HEIGHT;
          captureCanvas.style.cssText =
            'position:fixed;left:-2px;top:-2px;width:1px;height:1px;opacity:0;pointer-events:none;z-index:-1;';
          document.body.appendChild(captureCanvas);
          const captureContext = captureCanvas.getContext('2d', { alpha: false });
          if (!captureContext) {
            captureCanvas.remove();
            throw new Error('Unable to create WebRTC capture canvas');
          }
          captureContext.fillStyle = '#000';
          captureContext.fillRect(0, 0, captureCanvas.width, captureCanvas.height);

          let captureTimer: number | null = null;
          let captureStopped = false;
          let captureInFlight = false;
          let consecutiveCaptureFailures = 0;
          let terminalCaptureFailureReported = false;
          let frameSentinelPhase = false;
          const scheduleNextCapture = (delayMs = 0) => {
            if (captureStopped) {
              return;
            }
            if (captureTimer != null) {
              window.clearTimeout(captureTimer);
            }
            captureTimer = window.setTimeout(() => {
              captureTimer = null;
              void captureNextFrame();
            }, delayMs);
          };
          const stopCapturePump = () => {
            captureStopped = true;
            if (captureTimer != null) {
              window.clearTimeout(captureTimer);
              captureTimer = null;
            }
            captureCanvas.remove();
          };
          let captureTrack: MediaStreamTrack | null = null;
          const emitCanvasFrame = () => {
            frameSentinelPhase = !frameSentinelPhase;
            captureContext.fillStyle = frameSentinelPhase ? '#000000' : '#000001';
            captureContext.fillRect(captureCanvas.width - 1, captureCanvas.height - 1, 1, 1);
            const requestFrame = (captureTrack as MediaStreamTrack & { requestFrame?: () => void })
              ?.requestFrame;
            if (typeof requestFrame === 'function') {
              requestFrame.call(captureTrack);
            }
          };
          const drawImageSourceToStableCanvas = (imageSource: CanvasImageSource) => {
            const sourceWidth =
              'width' in imageSource && typeof imageSource.width === 'number'
                ? Math.max(1, Math.round(imageSource.width))
                : captureCanvas.width;
            const sourceHeight =
              'height' in imageSource && typeof imageSource.height === 'number'
                ? Math.max(1, Math.round(imageSource.height))
                : captureCanvas.height;
            const scale = Math.min(
              captureCanvas.width / sourceWidth,
              captureCanvas.height / sourceHeight
            );
            const targetWidth = Math.max(1, Math.round(sourceWidth * scale));
            const targetHeight = Math.max(1, Math.round(sourceHeight * scale));
            const targetX = Math.round((captureCanvas.width - targetWidth) / 2);
            const targetY = Math.round((captureCanvas.height - targetHeight) / 2);

            captureContext.fillStyle = '#000';
            captureContext.fillRect(0, 0, captureCanvas.width, captureCanvas.height);
            captureContext.drawImage(imageSource, targetX, targetY, targetWidth, targetHeight);
          };
          const captureNextFrame = async () => {
            if (captureStopped || captureInFlight) {
              return;
            }
            captureInFlight = true;
            const startedAt = Date.now();
            let shouldScheduleNextCapture = true;
            try {
              const frame = window.electronAPI?.invoke
                ? ((await window.electronAPI.invoke('remote-desktop:webrtc-capture-frame', {
                    sessionId: currentSessionId,
                    streamType: request.streamType ?? 'desktop',
                    displayId: request.displayId ?? null,
                    windowId: request.windowId,
                    windowTitle: request.windowTitle,
                    appId: request.appId,
                    appName: request.appName,
                    width: captureCanvas.width,
                    height: captureCanvas.height,
                  })) as LocalWebRtcCapturedFrameResult | null)
                : await captureFrameOverHttp(currentSessionId, request.streamId);
              if (!frame?.success || typeof frame.dataBase64 !== 'string') {
                throw new Error(frame?.error || 'Frame capture failed');
              }

              const binary = atob(frame.dataBase64);
              const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
              const imageSource = await decodeCapturedFrameSource(
                bytes,
                frame.mimeType || 'image/jpeg'
              );
              drawImageSourceToStableCanvas(imageSource);
              if (typeof (imageSource as ImageBitmap).close === 'function') {
                (imageSource as ImageBitmap).close();
              }
              emitCanvasFrame();
              consecutiveCaptureFailures = 0;
            } catch (error) {
              consecutiveCaptureFailures += 1;
              const failurePayload = getRemoteDesktopHostFailurePayload(error);
              console.warn('[RemoteDesktopWebRtcHost] Failed to capture frame for WebRTC host', {
                sessionId: currentSessionId,
                webrtcSessionId: request.webrtcSessionId,
                streamId: request.streamId,
                consecutiveCaptureFailures,
                error,
              });
              if (
                !terminalCaptureFailureReported &&
                (failurePayload ||
                  consecutiveCaptureFailures >= HOST_CAPTURE_FAILURE_ABORT_THRESHOLD)
              ) {
                terminalCaptureFailureReported = true;
                const terminalPayload =
                  failurePayload ??
                  ({
                    message:
                      'Live stream capture stopped because the desktop host could not produce fresh frames.',
                    code: 'host-capture-stalled',
                    recoverable: false,
                  } satisfies HostWebRtcErrorPayload);
                await reportHostError(terminalPayload);
                if (terminalPayload.permission === 'screen-recording') {
                  await requestScreenRecordingRecovery();
                }
                stopCapturePump();
                window.setTimeout(() => {
                  abortHostFromCapture?.();
                }, 0);
                return;
              }
            } finally {
              captureInFlight = false;
              if (captureStopped) {
                shouldScheduleNextCapture = false;
              }
              if (shouldScheduleNextCapture) {
                const elapsedMs = Date.now() - startedAt;
                scheduleNextCapture(
                  Math.max(0, Math.round(1000 / DESKTOP_WEBRTC_TARGET_FPS) - elapsedMs)
                );
              }
            }
          };

          displayStream = captureCanvas.captureStream(0);
          captureTrack = displayStream.getVideoTracks()[0] ?? null;
          mediaCleanup = stopCapturePump;
          if (!captureTrack) {
            captureCanvas.remove();
            throw new Error('Canvas capture stream did not expose a video track');
          }
          console.log('[RemoteDesktopWebRtcHost] Frame-backed capture ready', {
            sessionId: currentSessionId,
            webrtcSessionId: request.webrtcSessionId,
            streamId: request.streamId,
            startupMs: Date.now() - hostStartRequestedAt,
          });
          captureContext.fillStyle = '#000';
          captureContext.fillRect(0, 0, captureCanvas.width, captureCanvas.height);
          emitCanvasFrame();
          scheduleNextCapture(0);
        }

        const iceServers = normalizeWebRtcIceServers(request.iceServers);
        console.log('[RemoteDesktopWebRtcHost] Creating host peer connection', {
          sessionId: currentSessionId,
          streamId: request.streamId,
          webrtcSessionId: request.webrtcSessionId,
          iceServers: summarizeWebRtcIceServers(iceServers),
        });
        const peer = new RTCPeerConnection({
          iceServers,
        });
        const connection: ActiveWebRtcHostConnection = {
          request: normalizedRequest,
          peer,
          mediaStream: displayStream,
          mediaCleanup,
          pollTimer: null,
          since: 0,
          token: hostToken,
          agentId: activeAgentId,
          lastHostEventAt: 0,
          pendingMoveMessage: null,
          moveDispatchTimer: null,
          moveDispatchInFlight: false,
          reliableInputQueue: Promise.resolve(),
        };
        activeHostsRef.current.set(request.webrtcSessionId, connection);

        for (const track of displayStream.getVideoTracks()) {
          track.contentHint = 'text';
          track.addEventListener(
            'ended',
            () => {
              console.warn('[RemoteDesktopWebRtcHost] Capture track ended', {
                streamId: request.streamId,
                webrtcSessionId: request.webrtcSessionId,
              });
              cleanupHostConnection(request.webrtcSessionId);
            },
            { once: true }
          );
        }

        let disconnectedCleanupTimer: number | null = null;
        let hostCandidateCount = 0;
        let viewerCandidateCount = 0;
        const pendingViewerIceCandidates: RTCIceCandidateInit[] = [];
        const isCurrentHost = () =>
          activeHostsRef.current.get(request.webrtcSessionId)?.token === hostToken &&
          activeHostsRef.current.get(request.webrtcSessionId)?.peer === peer;
        const stopHostForCurrentRequest = () => {
          if (disconnectedCleanupTimer != null) {
            window.clearTimeout(disconnectedCleanupTimer);
            disconnectedCleanupTimer = null;
          }
          if (!isCurrentHost()) {
            return;
          }
          cleanupHostConnection(request.webrtcSessionId);
        };
        abortHostFromCapture = stopHostForCurrentRequest;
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
          if ((window as any).__AGLIT_DEBUG_WEBRTC__ === true) {
            console.log('[RemoteDesktopWebRtcHost] ICE gathering state changed', {
              streamId: request.streamId,
              webrtcSessionId: request.webrtcSessionId,
              iceGatheringState: peer.iceGatheringState,
            });
          }
        };

        peer.onicecandidateerror = event => {
          console.warn(
            '[RemoteDesktopWebRtcHost] ICE candidate error',
            formatWebRtcDebugPayload({
              sessionId: currentSessionId,
              streamId: request.streamId,
              webrtcSessionId: request.webrtcSessionId,
              address: event.address ?? null,
              port: event.port ?? null,
              url: event.url ?? null,
              errorCode: event.errorCode,
              errorText: event.errorText,
              iceConnectionState: peer.iceConnectionState,
              connectionState: peer.connectionState,
            })
          );
        };

        peer.oniceconnectionstatechange = () => {
          if ((window as any).__AGLIT_DEBUG_WEBRTC__ === true) {
            console.log('[RemoteDesktopWebRtcHost] ICE connection state changed', {
              streamId: request.streamId,
              webrtcSessionId: request.webrtcSessionId,
              iceConnectionState: peer.iceConnectionState,
            });
          }
          if (peer.iceConnectionState === 'failed' || peer.iceConnectionState === 'disconnected') {
            void summarizeWebRtcSelectedCandidatePairs(peer)
              .then(selectedCandidatePairs => {
                console.warn(
                  '[RemoteDesktopWebRtcHost] ICE candidate pair diagnostics',
                  formatWebRtcDebugPayload({
                    sessionId: currentSessionId,
                    streamId: request.streamId,
                    webrtcSessionId: request.webrtcSessionId,
                    iceConnectionState: peer.iceConnectionState,
                    connectionState: peer.connectionState,
                    hostCandidateCount,
                    viewerCandidateCount,
                    pendingViewerCandidateCount: pendingViewerIceCandidates.length,
                    selectedCandidatePairs,
                  })
                );
              })
              .catch(error => {
                console.warn('[RemoteDesktopWebRtcHost] Failed to collect ICE stats', {
                  sessionId: currentSessionId,
                  streamId: request.streamId,
                  webrtcSessionId: request.webrtcSessionId,
                  error,
                });
              });
          }
        };

        peer.onconnectionstatechange = () => {
          if ((window as any).__AGLIT_DEBUG_WEBRTC__ === true) {
            console.log('[RemoteDesktopWebRtcHost] Peer connection state changed', {
              streamId: request.streamId,
              webrtcSessionId: request.webrtcSessionId,
              connectionState: peer.connectionState,
            });
          }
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
              console.warn(
                '[RemoteDesktopWebRtcHost] Ignoring invalid input data channel message',
                {
                  label: channel.label,
                  parsed,
                }
              );
              return;
            }
            console.log('[RemoteDesktopWebRtcHost] Received input data channel message', {
              label: channel.label,
              type: parsed.type,
              target: parsed.target,
              sessionId: currentSessionId,
              webrtcSessionId: request.webrtcSessionId,
            });
            if (parsed.type === 'move') {
              connection.pendingMoveMessage = { message: parsed, sessionId: currentSessionId };
              scheduleMoveDispatch(connection);
              return;
            }
            void enqueueReliableInput(connection, parsed, currentSessionId)
              .then(() => {
                console.log('[RemoteDesktopWebRtcHost] Dispatched reliable input message', {
                  label: channel.label,
                  type: parsed.type,
                  target: parsed.target,
                  sessionId: currentSessionId,
                  webrtcSessionId: request.webrtcSessionId,
                });
              })
              .catch(error => {
                console.warn('[RemoteDesktopWebRtcHost] Failed to dispatch input message', {
                  label: channel.label,
                  type: parsed.type,
                  target: parsed.target,
                  error,
                });
              });
          };
        };

        for (const track of displayStream.getTracks()) {
          peer.addTrack(track, displayStream);
        }
        applyDesktopVideoSenderQualityProfile(peer);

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
          console.log('[RemoteDesktopWebRtcHost] Emitting host ICE candidate', {
            streamId: request.streamId,
            webrtcSessionId: request.webrtcSessionId,
            hostCandidateCount,
            candidate: summarizeWebRtcIceCandidate(event.candidate),
          });
          if (canUseElectronWebRtcSignalingBridge()) {
            const electronInvoke = getElectronInvoke();
            if (!electronInvoke) {
              throw new Error('Electron signaling bridge unavailable for host ICE candidate');
            }
            void (
              electronInvoke('remote-desktop:webrtc-add-host-ice-candidate', {
                sessionId: request.webrtcSessionId,
                candidate: event.candidate.toJSON(),
              }) as Promise<{ success?: boolean; error?: string } | null>
            )
              .then((result: { success?: boolean; error?: string } | null) => {
                if (result?.success) {
                  return;
                }
                throw new Error(result?.error || 'Failed to submit host ICE candidate');
              })
              .catch((error: unknown) => {
                console.warn(
                  '[RemoteDesktopWebRtcHost] Failed to submit host ICE candidate:',
                  error
                );
              });
            return;
          }
          void getRuntimeAPI()
            .requestEndpoint(RuntimeApiEndpoint.ADD_REMOTE_DESKTOP_WEB_RTC_ICE_CANDIDATE, {
              input: {
                sessionId: currentSessionId,
                webrtcSessionId: request.webrtcSessionId,
                agentId: activeAgentId,
                from: 'host',
                candidate: event.candidate.toJSON(),
              },
              query: {
                agentId: activeAgentId,
              },
            })
            .catch(error => {
              console.warn('[RemoteDesktopWebRtcHost] Failed to submit host ICE candidate:', error);
            });
        };

        let consecutiveSessionNotFoundPolls = 0;
        const pollEvents = async () => {
          if (!isCurrentHost()) {
            return;
          }
          let nextPollDelayMs = 80;
          try {
            const payload = canUseElectronWebRtcSignalingBridge()
              ? ((await (async () => {
                  const electronInvoke = getElectronInvoke();
                  if (!electronInvoke) {
                    throw new Error('Electron signaling bridge unavailable for host event polling');
                  }
                  return electronInvoke('remote-desktop:webrtc-get-host-events', {
                    sessionId: request.webrtcSessionId,
                    since: connection.since,
                  });
                })()) as LocalWebRtcEventsResult)
              : await getRuntimeAPI().requestEndpoint(
                  RuntimeApiEndpoint.GET_REMOTE_DESKTOP_WEB_RTC_EVENTS,
                  {
                    input: {
                      sessionId: currentSessionId,
                      webrtcSessionId: request.webrtcSessionId,
                      agentId: activeAgentId,
                      role: 'host',
                      since: connection.since,
                    },
                    query: {
                      agentId: activeAgentId,
                    },
                    headers: buildNoCacheHeaders(),
                    cache: 'no-store',
                  }
                );
            if (
              canUseElectronWebRtcSignalingBridge() &&
              payload &&
              (payload as LocalWebRtcEventsResult).success === false
            ) {
              throw new Error(
                (payload as LocalWebRtcEventsResult).error || 'Failed to poll host events'
              );
            }
            const events = Array.isArray(payload?.events) ? payload.events : [];
            for (const event of events) {
              if (!isCurrentHost()) {
                return;
              }
              connection.lastHostEventAt = Date.now();
              const ts = typeof event?.timestamp === 'number' ? event.timestamp : connection.since;
              connection.since = Math.max(connection.since, ts);
              if (
                event?.type === 'offer' &&
                event?.payload?.sdp &&
                !peer.currentRemoteDescription
              ) {
                const offerReceivedAt = Date.now();
                await peer.setRemoteDescription({
                  type: 'offer',
                  sdp: String(event.payload.sdp),
                });
                await flushPendingViewerIceCandidates();
                const answerStartedAt = Date.now();
                const answer = await peer.createAnswer();
                await peer.setLocalDescription(answer);
                const answerSdp = peer.localDescription?.sdp ?? answer.sdp ?? '';
                if (canUseElectronWebRtcSignalingBridge()) {
                  const electronInvoke = getElectronInvoke();
                  if (!electronInvoke) {
                    throw new Error('Electron signaling bridge unavailable for host answer');
                  }
                  const result = (await electronInvoke('remote-desktop:webrtc-set-host-answer', {
                    sessionId: request.webrtcSessionId,
                    sdp: answerSdp,
                  })) as { success?: boolean; error?: string } | null;
                  if (!result?.success) {
                    throw new Error(result?.error || 'Failed to submit host answer');
                  }
                } else {
                  await getRuntimeAPI().requestEndpoint(
                    RuntimeApiEndpoint.SET_REMOTE_DESKTOP_WEB_RTC_ANSWER,
                    {
                      input: {
                        sessionId: currentSessionId,
                        webrtcSessionId: request.webrtcSessionId,
                        agentId: activeAgentId,
                        from: 'host',
                        sdp: answerSdp,
                      },
                      query: {
                        agentId: activeAgentId,
                      },
                    }
                  );
                }
                console.log('[RemoteDesktopWebRtcHost] Host answer submitted', {
                  sessionId: currentSessionId,
                  webrtcSessionId: request.webrtcSessionId,
                  streamId: request.streamId,
                  offerToRemoteDescriptionMs: answerStartedAt - offerReceivedAt,
                  answerCreateAndSubmitMs: Date.now() - answerStartedAt,
                  startupMs: Date.now() - hostStartRequestedAt,
                });
              } else if (event?.type === 'ice' && event?.payload?.candidate) {
                const candidate = event.payload.candidate as RTCIceCandidateInit;
                viewerCandidateCount += 1;
                console.log('[RemoteDesktopWebRtcHost] Applying viewer ICE candidate', {
                  sessionId: currentSessionId,
                  streamId: request.streamId,
                  webrtcSessionId: request.webrtcSessionId,
                  viewerCandidateCount,
                  candidate: summarizeWebRtcIceCandidate(candidate),
                  queued: !peer.currentRemoteDescription,
                });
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
              consecutiveSessionNotFoundPolls += 1;
              if (consecutiveSessionNotFoundPolls < HOST_SESSION_NOT_FOUND_RETRY_LIMIT) {
                nextPollDelayMs = HOST_SESSION_NOT_FOUND_RETRY_DELAY_MS;
                console.warn(
                  '[RemoteDesktopWebRtcHost] Host session lookup missed; retrying before teardown',
                  {
                    streamId: request.streamId,
                    webrtcSessionId: request.webrtcSessionId,
                    consecutiveSessionNotFoundPolls,
                    retryLimit: HOST_SESSION_NOT_FOUND_RETRY_LIMIT,
                    error: getErrorSummary(error),
                  }
                );
              } else {
                console.log('[RemoteDesktopWebRtcHost] Stopping host poller for closed session', {
                  streamId: request.streamId,
                  webrtcSessionId: request.webrtcSessionId,
                  consecutiveSessionNotFoundPolls,
                  error: getErrorSummary(error),
                });
                stopHostForCurrentRequest();
              }
            } else {
              consecutiveSessionNotFoundPolls = 0;
              console.warn('[RemoteDesktopWebRtcHost] Failed polling host events:', error);
            }
          } finally {
            if (isCurrentHost()) {
              connection.pollTimer = window.setTimeout(() => {
                void pollEvents();
              }, nextPollDelayMs);
            }
          }
        };
        void pollEvents();
        return true;
      } catch (error) {
        if (activeHostsRef.current.get(request.webrtcSessionId)?.token === hostToken) {
          cleanupHostConnection(request.webrtcSessionId);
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
    [cleanupHostConnection, enqueueReliableInput, scheduleMoveDispatch]
  );

  const pollPendingSessions = useCallback(async () => {
    if (!canRunLocalWebRtcHost()) {
      stopPendingSessionPolling();
      return;
    }
    if (pendingSessionPollInFlightRef.current) {
      return;
    }
    pendingSessionPollInFlightRef.current = true;

    try {
      const payload = canUseElectronWebRtcSignalingBridge()
        ? await (async () => {
            const electronInvoke = getElectronInvoke();
            if (!electronInvoke) {
              return {} as LocalWebRtcPendingSessionsResult;
            }
            return electronInvoke('remote-desktop:webrtc-list-pending-sessions', {
              since: discoverySinceRef.current,
            }) as Promise<LocalWebRtcPendingSessionsResult>;
          })()
        : await getRuntimeAPI().requestEndpoint(
            RuntimeApiEndpoint.LIST_ALL_REMOTE_DESKTOP_WEB_RTC_SESSIONS,
            {
              input: {
                since: discoverySinceRef.current,
              },
              headers: buildNoCacheHeaders(),
              cache: 'no-store',
            }
          );
      if (
        canUseElectronWebRtcSignalingBridge() &&
        (payload as LocalWebRtcPendingSessionsResult | undefined)?.success === false
      ) {
        throw new Error(
          (payload as LocalWebRtcPendingSessionsResult | undefined)?.error ||
            'Failed to poll pending WebRTC sessions'
        );
      }
      if (payload) {
        const sessions = Array.isArray(payload?.sessions) ? payload.sessions : [];
        if (sessions.length === 0) {
          emptyDiscoveryPollCountRef.current += 1;
        } else {
          emptyDiscoveryPollCountRef.current = 0;
        }
        let nextDiscoverySince = discoverySinceRef.current;
        for (const sessionRecord of sessions) {
          const createdAt =
            typeof sessionRecord?.createdAt === 'number' ? sessionRecord.createdAt : 0;
          const discoveryUpdatedAt =
            typeof sessionRecord?.discoveryUpdatedAt === 'number'
              ? sessionRecord.discoveryUpdatedAt
              : typeof sessionRecord?.updatedAt === 'number'
                ? sessionRecord.updatedAt
                : createdAt;
          const updatedAt =
            typeof sessionRecord?.updatedAt === 'number' ? sessionRecord.updatedAt : createdAt;
          const discoveryTimestamp = discoveryUpdatedAt > 0 ? discoveryUpdatedAt : createdAt;
          const sessionKey = String(sessionRecord?.sessionId ?? '');
          if (!sessionKey) {
            continue;
          }
          if (seenPendingSessionIdsRef.current.has(sessionKey)) {
            if (isSessionActivelyHandled(sessionKey)) {
              nextDiscoverySince = Math.max(nextDiscoverySince, discoveryTimestamp);
              continue;
            }
            console.warn(
              '[RemoteDesktopWebRtcHost] Retrying stale previously seen pending WebRTC session',
              {
                sessionId: sessionKey,
                chatSessionId: sessionRecord?.chatSessionId,
                streamId: sessionRecord?.streamId,
              }
            );
            seenPendingSessionIdsRef.current.delete(sessionKey);
          }
          const request: RemoteDesktopWebRtcRequest = {
            streamId: String(sessionRecord?.streamId ?? ''),
            webrtcSessionId: sessionKey,
            chatSessionId: String(sessionRecord?.chatSessionId ?? ''),
            agentId: typeof sessionRecord?.agentId === 'string' ? sessionRecord.agentId : undefined,
            iceServers: normalizeWebRtcIceServers(sessionRecord?.iceServers),
            createdAt,
            updatedAt,
            discoveryUpdatedAt,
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
              nextDiscoverySince = Math.max(nextDiscoverySince, discoveryTimestamp);
            }
          }
        }
        discoverySinceRef.current = nextDiscoverySince;
      }
    } catch (error) {
      console.warn('[RemoteDesktopWebRtcHost] Failed polling pending sessions:', error);
    } finally {
      pendingSessionPollInFlightRef.current = false;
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
    isSessionActivelyHandled,
    startHostForRequest,
    stopPendingSessionPolling,
  ]);

  const requestPendingSessionPolling = useCallback(() => {
    if (!canRunLocalWebRtcHost()) {
      return;
    }
    if (pendingSessionPollTimerRef.current == null && !pendingSessionPollInFlightRef.current) {
      void pollPendingSessions();
    }
  }, [pollPendingSessions]);

  function isSessionActivelyHandled(webrtcSessionId: string): boolean {
    const connection = activeHostsRef.current.get(webrtcSessionId);
    return connection ? isHostConnectionActive(connection) : false;
  }

  useEffect(() => {
    if (!canRunLocalWebRtcHost()) {
      return;
    }
    // Public remote viewers do not dispatch local bridge events in this window,
    // so ensure host-side session discovery starts proactively.
    if ((window as any).__AGLIT_DEBUG_WEBRTC__ === true) {
      console.log(
        '[RemoteDesktopWebRtcHost] Mounting host provider and requesting discovery poll',
        {
          sessionId,
          visibilityState: typeof document !== 'undefined' ? document.visibilityState : 'unknown',
          hasElectronInvoke: Boolean(getElectronInvoke()),
        }
      );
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
      emptyDiscoveryPollCountRef.current = 0;
      requestPendingSessionPolling();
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

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }

    const nodeId = 'aglit-remote-desktop-host-debug';
    let node = document.getElementById(nodeId) as HTMLScriptElement | null;
    if (!node) {
      node = document.createElement('script');
      node.id = nodeId;
      node.type = 'application/json';
      document.body.appendChild(node);
    }

    const writeDebugState = () => {
      if (!node) {
        return;
      }
      node.textContent = JSON.stringify({
        hostEligible: canRunLocalWebRtcHost(),
        sessionId: sessionIdRef.current,
        activeRequests: Array.from(activeHostsRef.current.values()).map(connection => ({
          webrtcSessionId: connection.request.webrtcSessionId,
          chatSessionId: connection.request.chatSessionId,
          streamId: connection.request.streamId,
          streamType: connection.request.streamType,
          connectionState: connection.peer.connectionState,
          iceConnectionState: connection.peer.iceConnectionState,
          lastHostEventAt: connection.lastHostEventAt,
        })),
        seenPendingSessionIds: Array.from(seenPendingSessionIdsRef.current),
        discoverySince: discoverySinceRef.current,
        pendingPollScheduled: pendingSessionPollTimerRef.current != null,
      });
    };

    writeDebugState();
    const interval = window.setInterval(writeDebugState, 500);
    return () => {
      window.clearInterval(interval);
    };
  }, []);

  return <>{children}</>;
}
