import { useCallback, useEffect, useRef } from 'react';

import { RuntimeApiEndpoint } from '@aglit-ai/types';

import { getRuntimeAPI } from '../../api/runtime-api';
import { getRemoteDeviceId, getRemoteWorkspaceIdFromLocation } from '../../config/api';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { buildLoopbackHostWebRtcPath } from './live-stream/remoteDesktopWebRtcHostPath';
import {
  WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL,
  WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL,
  createWebRtcPeerConnectionConfiguration,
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

type WebRtcTypeInputMessage = Extract<WebRtcInputMessage, { type: 'type' }>;
type WebRtcScrollInputMessage = Extract<WebRtcInputMessage, { type: 'scroll' }>;

type PendingTypeInputBatch = {
  message: WebRtcTypeInputMessage;
  sessionId: string;
  receivedAt: number;
};

type PendingScrollInputBatch = {
  message: WebRtcScrollInputMessage;
  sessionId: string;
  receivedAt: number;
};

type ActiveWebRtcHostConnection = {
  request: RemoteDesktopWebRtcRequest;
  peer: RTCPeerConnection;
  mediaStream: MediaStream;
  mediaCleanup: (() => void) | null;
  pollTimer: number | null;
  perfStatsTimer: number | null;
  lastHostStatsSample: HostWebRtcPerfSample | null;
  since: number;
  token: number;
  agentId: string;
  lastHostEventAt: number;
  pendingMoveMessage: { message: WebRtcInputMessage; sessionId: string; receivedAt: number } | null;
  moveDispatchTimer: number | null;
  pendingTypeInputBatch: PendingTypeInputBatch | null;
  typeInputTimer: number | null;
  pendingScrollInputBatch: PendingScrollInputBatch | null;
  scrollInputTimer: number | null;
  reliableInputQueue: Promise<void>;
  lastMoveInputPerfLogAt: number;
  moveInputPerfBucket: HostWebRtcInputPerfBucket;
};

type SharedWebRtcCapture = {
  key: string;
  mediaStream: MediaStream;
  cleanup: (() => void) | null;
  refCount: number;
  createdAt: number;
};

type HostWebRtcPerfSample = {
  sampledAt: number;
  framesEncoded?: number;
  framesSent?: number;
  bytesSent?: number;
  totalEncodeTime?: number;
  qpSum?: number;
};

type HostWebRtcInputPerfBucket = {
  count: number;
  maxInputAgeMs: number;
  maxDispatchMs: number;
  totalDispatchMs: number;
  lastSeq?: number;
  lastDebugId?: string;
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
const MAX_WEBRTC_HOSTS_PER_STREAM = 3;
const MAX_WEBRTC_HOSTS_TOTAL = 8;
const DESKTOP_WEBRTC_TARGET_FPS = 10;
const DESKTOP_WEBRTC_MAX_FPS = 12;
const DESKTOP_WEBRTC_CAPTURE_WIDTH = 1920;
const DESKTOP_WEBRTC_CAPTURE_HEIGHT = 1200;
const DESKTOP_WEBRTC_MIN_CAPTURE_WIDTH = 1280;
const DESKTOP_WEBRTC_MIN_CAPTURE_HEIGHT = 800;
const DESKTOP_WEBRTC_MAX_BITRATE_BPS = 4_000_000;
const DESKTOP_WEBRTC_NATIVE_SOURCE_LOOKUP_TIMEOUT_MS = 10_000;
const DESKTOP_WEBRTC_NATIVE_PROGRESS_TIMEOUT_MS = 2_500;
const WEBRTC_MOVE_COALESCE_DELAY_MS = 16;
const WEBRTC_TYPE_BATCH_DELAY_MS = 24;
const WEBRTC_SCROLL_BATCH_DELAY_MS = 16;
const WEBRTC_HOST_PERF_LOG_INTERVAL_MS = 5_000;
const WEBRTC_MOVE_INPUT_PERF_LOG_INTERVAL_MS = 1_000;

const getFiniteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const roundNumber = (value: number | undefined, digits = 1): number | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

const getInputSentAtMs = (message: WebRtcInputMessage): number | undefined =>
  getFiniteNumber(message.clientSentAtEpochMs) ?? getFiniteNumber(message.sentAt);

const getInputAgeMs = (message: WebRtcInputMessage, now = Date.now()): number | undefined => {
  const sentAt = getInputSentAtMs(message);
  if (sentAt === undefined) {
    return undefined;
  }
  return Math.max(0, now - sentAt);
};

const canRunLocalWebRtcHost = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as any).electronAPI?.invoke);

const canUseFrameBackedCaptureForRequest = (_request: RemoteDesktopWebRtcRequest): boolean =>
  false;

const canUseGeneratedWebRtcVideoTrack = (): boolean =>
  typeof window !== 'undefined' &&
  typeof (window as any).MediaStreamTrackGenerator === 'function' &&
  typeof (window as any).VideoFrame === 'function';

const logWebRtcHostInfo = (message: string, payload: Record<string, unknown>): void => {
  console.log(`[RemoteDesktopWebRtcHost] ${message} ${JSON.stringify(payload)}`);
};

const logWebRtcHostWarn = (message: string, payload: Record<string, unknown>): void => {
  console.warn(`[RemoteDesktopWebRtcHost] ${message} ${JSON.stringify(payload)}`);
};

const areWebRtcInputTargetsEqual = (
  left: WebRtcInputMessage['target'],
  right: WebRtcInputMessage['target']
): boolean =>
  left.streamType === right.streamType &&
  left.appId === right.appId &&
  left.windowId === right.windowId &&
  left.tabId === right.tabId &&
  left.displayId === right.displayId;

const canUseLocalMediaCapture = (): boolean =>
  typeof navigator !== 'undefined' &&
  !!navigator.mediaDevices &&
  (typeof navigator.mediaDevices.getUserMedia === 'function' ||
    typeof navigator.mediaDevices.getDisplayMedia === 'function');

const canUseElectronWebRtcSignalingBridge = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as any).electronAPI?.invoke);

const normalizeCaptureTargetPart = (value: unknown): string => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  if (typeof value === 'string') {
    return value.trim();
  }
  return '';
};

const isMediaStreamActive = (stream: MediaStream | null | undefined): stream is MediaStream => {
  if (!stream) {
    return false;
  }
  const videoTracks = stream.getVideoTracks();
  return videoTracks.length > 0 && videoTracks.some(track => track.readyState === 'live');
};

const waitForNativeCaptureProgress = async (
  stream: MediaStream,
  timeoutMs = DESKTOP_WEBRTC_NATIVE_PROGRESS_TIMEOUT_MS
): Promise<{ ok: boolean; frameCount: number; currentTime: number; width: number; height: number }> => {
  if (typeof document === 'undefined') {
    return { ok: true, frameCount: 0, currentTime: 0, width: 0, height: 0 };
  }

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.srcObject = stream;
  video.style.cssText =
    'position:fixed;left:-2px;top:-2px;width:1px;height:1px;opacity:0;pointer-events:none;z-index:-1;';
  document.body.appendChild(video);

  let frameCount = 0;
  let stopped = false;
  let callbackId: number | null = null;
  const requestVideoFrameCallback = (video as any).requestVideoFrameCallback as
    | ((callback: () => void) => number)
    | undefined;
  const cancelVideoFrameCallback = (video as any).cancelVideoFrameCallback as
    | ((handle: number) => void)
    | undefined;

  const markFrame = () => {
    if (stopped) {
      return;
    }
    frameCount += 1;
    if (typeof requestVideoFrameCallback === 'function') {
      callbackId = requestVideoFrameCallback.call(video, markFrame);
    }
  };

  try {
    if (typeof requestVideoFrameCallback === 'function') {
      callbackId = requestVideoFrameCallback.call(video, markFrame);
    }
    await video.play().catch(() => undefined);
    const startedAt = Date.now();
    const initialTime = video.currentTime || 0;
    while (Date.now() - startedAt < timeoutMs) {
      const hasDimensions = video.videoWidth > 0 && video.videoHeight > 0;
      const hasAdvanced = frameCount >= 2 || (video.currentTime || 0) > initialTime + 0.05;
      if (hasDimensions && hasAdvanced) {
        return {
          ok: true,
          frameCount,
          currentTime: video.currentTime || 0,
          width: video.videoWidth || 0,
          height: video.videoHeight || 0,
        };
      }
      await new Promise(resolve => window.setTimeout(resolve, 100));
    }
    return {
      ok: false,
      frameCount,
      currentTime: video.currentTime || 0,
      width: video.videoWidth || 0,
      height: video.videoHeight || 0,
    };
  } finally {
    stopped = true;
    if (callbackId != null && typeof cancelVideoFrameCallback === 'function') {
      try {
        cancelVideoFrameCallback.call(video, callbackId);
      } catch {
        // Ignore cleanup races.
      }
    }
    video.srcObject = null;
    video.remove();
  }
};

const buildWebRtcCaptureTargetKey = (request: RemoteDesktopWebRtcRequest): string => {
  const streamType = normalizeCaptureTargetPart(request.streamType || 'desktop') || 'desktop';
  const displayId = normalizeCaptureTargetPart(request.displayId);
  const appId = normalizeCaptureTargetPart(request.appId);
  const windowId = normalizeCaptureTargetPart(request.windowId);
  const streamId = normalizeCaptureTargetPart(request.streamId);

  if (streamType === 'desktop') {
    return `desktop:display:${displayId || streamId || '1'}`;
  }

  if (streamType === 'browser') {
    return `browser:${appId || 'browser'}:${windowId || streamId}`;
  }

  return `app:${appId || 'app'}:${windowId || streamId}`;
};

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

const capPositiveNumber = (value: unknown, cap: number): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.min(value, cap)
    : cap;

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
            maxBitrate: capPositiveNumber(encoding.maxBitrate, DESKTOP_WEBRTC_MAX_BITRATE_BPS),
            maxFramerate: capPositiveNumber(encoding.maxFramerate, DESKTOP_WEBRTC_TARGET_FPS),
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
        console.warn('[RemoteDesktopWebRtcHost] Failed to apply video sender quality profile', {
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

const logWebRtcInputPerf = (
  connection: ActiveWebRtcHostConnection,
  message: WebRtcInputMessage,
  details: {
    transport: 'reliable' | 'volatile';
    sessionId: string;
    queueMs?: number;
    dispatchMs: number;
    receivedAgeMs?: number;
  }
): void => {
  const now = Date.now();
  const inputAgeMs = getInputAgeMs(message, now);
  const basePayload = {
    type: message.type,
    seq: message.seq,
    inputDebugId: message.inputDebugId,
    transport: details.transport,
    sessionId: details.sessionId,
    streamId: connection.request.streamId,
    webrtcSessionId: connection.request.webrtcSessionId,
    target: message.target,
    inputAgeMs,
    receivedAgeMs: details.receivedAgeMs,
    queueMs: details.queueMs,
    dispatchMs: roundNumber(details.dispatchMs, 1),
  };

  if (message.type === 'move') {
    const bucket = connection.moveInputPerfBucket;
    bucket.count += 1;
    bucket.maxInputAgeMs = Math.max(bucket.maxInputAgeMs, inputAgeMs ?? 0);
    bucket.maxDispatchMs = Math.max(bucket.maxDispatchMs, details.dispatchMs);
    bucket.totalDispatchMs += details.dispatchMs;
    bucket.lastSeq = message.seq;
    bucket.lastDebugId = message.inputDebugId;

    if (now - connection.lastMoveInputPerfLogAt < WEBRTC_MOVE_INPUT_PERF_LOG_INTERVAL_MS) {
      return;
    }

    console.log('[RemoteDesktopWebRtcHost][InputPerf] Coalesced move dispatch', {
      ...basePayload,
      moveCount: bucket.count,
      maxInputAgeMs: roundNumber(bucket.maxInputAgeMs, 1),
      maxDispatchMs: roundNumber(bucket.maxDispatchMs, 1),
      avgDispatchMs: roundNumber(bucket.totalDispatchMs / Math.max(1, bucket.count), 1),
      lastSeq: bucket.lastSeq,
      lastDebugId: bucket.lastDebugId,
    });
    connection.lastMoveInputPerfLogAt = now;
    connection.moveInputPerfBucket = {
      count: 0,
      maxInputAgeMs: 0,
      maxDispatchMs: 0,
      totalDispatchMs: 0,
    };
    return;
  }

  console.log('[RemoteDesktopWebRtcHost][InputPerf] Reliable input dispatch', {
    ...basePayload,
    ...(message.type === 'type' ? { textLength: message.text.length } : {}),
    ...(message.type === 'scroll'
      ? { deltaX: message.deltaX ?? 0, deltaY: message.deltaY ?? 0 }
      : {}),
  });
};

const logWebRtcHostPerfStats = async (connection: ActiveWebRtcHostConnection): Promise<void> => {
  if (connection.peer.connectionState === 'closed') {
    return;
  }

  let stats: RTCStatsReport;
  try {
    stats = await connection.peer.getStats();
  } catch (error) {
    console.warn('[RemoteDesktopWebRtcHost][Perf] Failed to read peer stats', {
      streamId: connection.request.streamId,
      webrtcSessionId: connection.request.webrtcSessionId,
      error,
    });
    return;
  }

  let outboundVideo: any | null = null;
  let selectedCandidatePair: any | null = null;

  stats.forEach(report => {
    const next = report as any;
    if (
      next.type === 'outbound-rtp' &&
      (next.kind === 'video' || next.mediaType === 'video')
    ) {
      outboundVideo = next;
      return;
    }
    if (
      next.type === 'candidate-pair' &&
      (next.selected === true || (next.nominated === true && next.state === 'succeeded'))
    ) {
      selectedCandidatePair = next;
    }
  });

  const now = Date.now();
  const sample: HostWebRtcPerfSample = {
    sampledAt: now,
    framesEncoded: getFiniteNumber(outboundVideo?.framesEncoded),
    framesSent: getFiniteNumber(outboundVideo?.framesSent),
    bytesSent: getFiniteNumber(outboundVideo?.bytesSent),
    totalEncodeTime: getFiniteNumber(outboundVideo?.totalEncodeTime),
    qpSum: getFiniteNumber(outboundVideo?.qpSum),
  };
  const previous = connection.lastHostStatsSample;
  const elapsedSeconds =
    previous && now > previous.sampledAt ? (now - previous.sampledAt) / 1000 : undefined;
  const encodedFrameDelta =
    previous &&
    sample.framesEncoded !== undefined &&
    previous.framesEncoded !== undefined
      ? sample.framesEncoded - previous.framesEncoded
      : undefined;
  const sentFrameDelta =
    previous && sample.framesSent !== undefined && previous.framesSent !== undefined
      ? sample.framesSent - previous.framesSent
      : undefined;
  const byteDelta =
    previous && sample.bytesSent !== undefined && previous.bytesSent !== undefined
      ? sample.bytesSent - previous.bytesSent
      : undefined;
  const encodeTimeDelta =
    previous &&
    sample.totalEncodeTime !== undefined &&
    previous.totalEncodeTime !== undefined
      ? sample.totalEncodeTime - previous.totalEncodeTime
      : undefined;
  const qpDelta =
    previous && sample.qpSum !== undefined && previous.qpSum !== undefined
      ? sample.qpSum - previous.qpSum
      : undefined;
  const captureTrack = connection.mediaStream.getVideoTracks()[0] ?? null;
  const captureSettings =
    captureTrack && typeof captureTrack.getSettings === 'function' ? captureTrack.getSettings() : {};

  console.log('[RemoteDesktopWebRtcHost][Perf] Host video stats', {
    streamId: connection.request.streamId,
    webrtcSessionId: connection.request.webrtcSessionId,
    peerConnectionState: connection.peer.connectionState,
    iceConnectionState: connection.peer.iceConnectionState,
    capture: {
      readyState: captureTrack?.readyState,
      muted: captureTrack?.muted,
      width: captureSettings.width,
      height: captureSettings.height,
      frameRate: captureSettings.frameRate,
      displaySurface: (captureSettings as any).displaySurface,
    },
    outbound: {
      frameWidth: getFiniteNumber(outboundVideo?.frameWidth),
      frameHeight: getFiniteNumber(outboundVideo?.frameHeight),
      framesEncoded: sample.framesEncoded,
      framesSent: sample.framesSent,
      framesPerSecond: getFiniteNumber(outboundVideo?.framesPerSecond),
      bitrateKbps:
        elapsedSeconds && byteDelta !== undefined
          ? roundNumber((byteDelta * 8) / elapsedSeconds / 1000, 1)
          : undefined,
      encodedFps:
        elapsedSeconds && encodedFrameDelta !== undefined
          ? roundNumber(encodedFrameDelta / elapsedSeconds, 1)
          : undefined,
      sentFps:
        elapsedSeconds && sentFrameDelta !== undefined
          ? roundNumber(sentFrameDelta / elapsedSeconds, 1)
          : undefined,
      encodeMsPerFrame:
        encodeTimeDelta !== undefined && encodedFrameDelta && encodedFrameDelta > 0
          ? roundNumber((encodeTimeDelta * 1000) / encodedFrameDelta, 1)
          : undefined,
      avgQp:
        qpDelta !== undefined && encodedFrameDelta && encodedFrameDelta > 0
          ? roundNumber(qpDelta / encodedFrameDelta, 1)
          : undefined,
      qualityLimitationReason: outboundVideo?.qualityLimitationReason,
      encoderImplementation: outboundVideo?.encoderImplementation,
    },
    selectedCandidatePair: selectedCandidatePair
      ? {
          state: selectedCandidatePair.state,
          currentRoundTripTime: roundNumber(
            getFiniteNumber(selectedCandidatePair.currentRoundTripTime),
            3
          ),
          availableOutgoingBitrate: getFiniteNumber(
            selectedCandidatePair.availableOutgoingBitrate
          ),
          bytesSent: getFiniteNumber(selectedCandidatePair.bytesSent),
          bytesReceived: getFiniteNumber(selectedCandidatePair.bytesReceived),
          localCandidateId: selectedCandidatePair.localCandidateId,
          remoteCandidateId: selectedCandidatePair.remoteCandidateId,
        }
      : null,
  });

  connection.lastHostStatsSample = sample;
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
  return (
    normalized.includes('404') ||
    normalized.includes('410') ||
    normalized.includes('session not found') ||
    normalized.includes('not_found') ||
    normalized.includes('gone')
  );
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
  const sharedCapturesRef = useRef<Map<string, SharedWebRtcCapture>>(new Map());
  const hostTokenRef = useRef(0);
  const discoverySinceRef = useRef(0);
  const pendingSessionPollTimerRef = useRef<number | null>(null);
  const pendingSessionPollInFlightRef = useRef(false);
  const seenPendingSessionIdsRef = useRef<Set<string>>(new Set());
  const closedHostSessionIdsRef = useRef<Set<string>>(new Set());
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
    if (connection.perfStatsTimer != null) {
      window.clearInterval(connection.perfStatsTimer);
      connection.perfStatsTimer = null;
    }
    if (connection.moveDispatchTimer != null) {
      window.clearTimeout(connection.moveDispatchTimer);
      connection.moveDispatchTimer = null;
    }
    if (connection.typeInputTimer != null) {
      window.clearTimeout(connection.typeInputTimer);
      connection.typeInputTimer = null;
    }
    if (connection.scrollInputTimer != null) {
      window.clearTimeout(connection.scrollInputTimer);
      connection.scrollInputTimer = null;
    }
    try {
      if (connection.mediaCleanup) {
        connection.mediaCleanup();
      } else {
        for (const track of connection.mediaStream.getTracks()) {
          try {
            track.stop();
          } catch {
            // ignore cleanup races
          }
        }
      }
    } catch {
      // ignore cleanup races
    }
    try {
      connection.peer.close();
    } catch {
      // ignore cleanup races
    }
  }, []);

  const markHostSessionClosed = useCallback((webrtcSessionId: string) => {
    closedHostSessionIdsRef.current.add(webrtcSessionId);
    if (closedHostSessionIdsRef.current.size > 500) {
      const oldestClosedSessionId = closedHostSessionIdsRef.current.values().next().value;
      if (oldestClosedSessionId) {
        closedHostSessionIdsRef.current.delete(oldestClosedSessionId);
      }
    }
  }, []);

  const cleanupPeer = useCallback(() => {
    for (const webrtcSessionId of Array.from(activeHostsRef.current.keys())) {
      cleanupHostConnection(webrtcSessionId);
    }
  }, [cleanupHostConnection]);

  const pruneExcessHostConnections = useCallback(
    (request: RemoteDesktopWebRtcRequest, currentSessionId: string) => {
      const activeConnections = Array.from(activeHostsRef.current.values()).sort(
        (a, b) => (a.request.createdAt || 0) - (b.request.createdAt || 0)
      );
      const sameStreamConnections = activeConnections.filter(
        connection =>
          connection.request.chatSessionId === currentSessionId &&
          connection.request.streamId === request.streamId &&
          connection.request.webrtcSessionId !== request.webrtcSessionId
      );
      const connectionsToClose = new Set<string>();
      for (const connection of sameStreamConnections.slice(
        0,
        Math.max(0, sameStreamConnections.length - (MAX_WEBRTC_HOSTS_PER_STREAM - 1))
      )) {
        connectionsToClose.add(connection.request.webrtcSessionId);
      }
      const totalAfterIncoming = activeConnections.length + 1 - connectionsToClose.size;
      if (totalAfterIncoming > MAX_WEBRTC_HOSTS_TOTAL) {
        for (const connection of activeConnections) {
          if (connection.request.webrtcSessionId === request.webrtcSessionId) {
            continue;
          }
          connectionsToClose.add(connection.request.webrtcSessionId);
          if (activeConnections.length + 1 - connectionsToClose.size <= MAX_WEBRTC_HOSTS_TOTAL) {
            break;
          }
        }
      }
      for (const webrtcSessionId of connectionsToClose) {
        console.warn('[RemoteDesktopWebRtcHost] Closing stale/excess host connection', {
          sessionId: currentSessionId,
          webrtcSessionId,
          incomingWebRtcSessionId: request.webrtcSessionId,
          streamId: request.streamId,
          activeHostCount: activeConnections.length,
        });
        cleanupHostConnection(webrtcSessionId);
      }
    },
    [cleanupHostConnection]
  );

  const releaseSharedCapture = useCallback((captureKey: string) => {
    const sharedCapture = sharedCapturesRef.current.get(captureKey);
    if (!sharedCapture) {
      return;
    }
    sharedCapture.refCount = Math.max(0, sharedCapture.refCount - 1);
    if (sharedCapture.refCount > 0) {
      return;
    }

    sharedCapturesRef.current.delete(captureKey);
    try {
      sharedCapture.cleanup?.();
    } catch {
      // ignore cleanup races
    }
    for (const track of sharedCapture.mediaStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore cleanup races
      }
    }
    console.log('[RemoteDesktopWebRtcHost] Released shared capture', {
      captureKey,
      lifetimeMs: Date.now() - sharedCapture.createdAt,
    });
  }, []);

  const acquireExistingSharedCapture = useCallback(
    (captureKey: string): { mediaStream: MediaStream; release: () => void } | null => {
      const sharedCapture = sharedCapturesRef.current.get(captureKey);
      if (!sharedCapture) {
        return null;
      }
      if (!isMediaStreamActive(sharedCapture.mediaStream)) {
        releaseSharedCapture(captureKey);
        return null;
      }
      sharedCapture.refCount += 1;
      console.log('[RemoteDesktopWebRtcHost] Reusing shared capture', {
        captureKey,
        refCount: sharedCapture.refCount,
      });
      return {
        mediaStream: sharedCapture.mediaStream,
        release: () => releaseSharedCapture(captureKey),
      };
    },
    [releaseSharedCapture]
  );

  const registerSharedCapture = useCallback(
    (
      captureKey: string,
      mediaStream: MediaStream,
      cleanup: (() => void) | null
    ): (() => void) => {
      sharedCapturesRef.current.set(captureKey, {
        key: captureKey,
        mediaStream,
        cleanup,
        refCount: 1,
        createdAt: Date.now(),
      });
      console.log('[RemoteDesktopWebRtcHost] Registered shared capture', { captureKey });
      return () => releaseSharedCapture(captureKey);
    },
    [releaseSharedCapture]
  );

  const enqueueReliableInput = useCallback(
    (
      connection: ActiveWebRtcHostConnection,
      message: WebRtcInputMessage,
      currentSessionId: string,
      receivedAt?: number
    ) => {
      const queuedAt = Date.now();
      connection.reliableInputQueue = connection.reliableInputQueue
        .catch(() => {
          // Keep the queue alive after a prior failure.
        })
        .then(async () => {
          const dispatchStartedAt = Date.now();
          await dispatchWebRtcInputMessage(message, currentSessionId, connection.agentId);
          logWebRtcInputPerf(connection, message, {
            transport: 'reliable',
            sessionId: currentSessionId,
            queueMs: dispatchStartedAt - queuedAt,
            dispatchMs: Date.now() - dispatchStartedAt,
            receivedAgeMs: receivedAt ? Math.max(0, dispatchStartedAt - receivedAt) : undefined,
          });
        });
      return connection.reliableInputQueue;
    },
    []
  );

  const flushPendingTypeInput = useCallback(
    (connection: ActiveWebRtcHostConnection) => {
      if (connection.typeInputTimer != null) {
        window.clearTimeout(connection.typeInputTimer);
        connection.typeInputTimer = null;
      }
      const pending = connection.pendingTypeInputBatch;
      connection.pendingTypeInputBatch = null;
      if (!pending || pending.message.text.length === 0) {
        return;
      }
      void enqueueReliableInput(connection, pending.message, pending.sessionId, pending.receivedAt)
        .then(() => {
          console.log('[RemoteDesktopWebRtcHost] Dispatched batched type input', {
            length: pending.message.text.length,
            target: pending.message.target,
            sessionId: pending.sessionId,
            webrtcSessionId: connection.request.webrtcSessionId,
          });
        })
        .catch(error => {
          console.warn('[RemoteDesktopWebRtcHost] Failed to dispatch batched type input', {
            target: pending.message.target,
            webrtcSessionId: connection.request.webrtcSessionId,
            error,
          });
        });
    },
    [enqueueReliableInput]
  );

  const flushPendingScrollInput = useCallback(
    (connection: ActiveWebRtcHostConnection) => {
      if (connection.scrollInputTimer != null) {
        window.clearTimeout(connection.scrollInputTimer);
        connection.scrollInputTimer = null;
      }
      const pending = connection.pendingScrollInputBatch;
      connection.pendingScrollInputBatch = null;
      if (!pending) {
        return;
      }
      void enqueueReliableInput(connection, pending.message, pending.sessionId, pending.receivedAt)
        .then(() => {
          console.log('[RemoteDesktopWebRtcHost] Dispatched batched scroll input', {
            deltaX: pending.message.deltaX ?? 0,
            deltaY: pending.message.deltaY ?? 0,
            target: pending.message.target,
            sessionId: pending.sessionId,
            webrtcSessionId: connection.request.webrtcSessionId,
          });
        })
        .catch(error => {
          console.warn('[RemoteDesktopWebRtcHost] Failed to dispatch batched scroll input', {
            target: pending.message.target,
            webrtcSessionId: connection.request.webrtcSessionId,
            error,
          });
        });
    },
    [enqueueReliableInput]
  );

  const flushPendingBufferedInput = useCallback(
    (connection: ActiveWebRtcHostConnection) => {
      flushPendingTypeInput(connection);
      flushPendingScrollInput(connection);
    },
    [flushPendingScrollInput, flushPendingTypeInput]
  );

  const scheduleTypeInputFlush = useCallback(
    (connection: ActiveWebRtcHostConnection) => {
      if (connection.typeInputTimer != null) {
        return;
      }
      connection.typeInputTimer = window.setTimeout(() => {
        flushPendingTypeInput(connection);
      }, WEBRTC_TYPE_BATCH_DELAY_MS);
    },
    [flushPendingTypeInput]
  );

  const scheduleScrollInputFlush = useCallback(
    (connection: ActiveWebRtcHostConnection) => {
      if (connection.scrollInputTimer != null) {
        return;
      }
      connection.scrollInputTimer = window.setTimeout(() => {
        flushPendingScrollInput(connection);
      }, WEBRTC_SCROLL_BATCH_DELAY_MS);
    },
    [flushPendingScrollInput]
  );

  const scheduleMoveDispatch = useCallback((connection: ActiveWebRtcHostConnection) => {
    if (connection.moveDispatchTimer != null) {
      return;
    }
    connection.moveDispatchTimer = window.setTimeout(() => {
      connection.moveDispatchTimer = null;
      const pending = connection.pendingMoveMessage;
      connection.pendingMoveMessage = null;
      if (!pending) {
        return;
      }
      const dispatchStartedAt = Date.now();
      void dispatchWebRtcInputMessage(pending.message, pending.sessionId, connection.agentId)
        .then(() => {
          logWebRtcInputPerf(connection, pending.message, {
            transport: 'volatile',
            sessionId: pending.sessionId,
            dispatchMs: Date.now() - dispatchStartedAt,
            receivedAgeMs: Math.max(0, dispatchStartedAt - pending.receivedAt),
          });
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
        });
    }, WEBRTC_MOVE_COALESCE_DELAY_MS);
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
      pruneExcessHostConnections(request, currentSessionId);
      if (!canUseLocalMediaCapture() && !canUseFrameBackedCaptureForRequest(request)) {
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
      let displayStream: MediaStream | null = null;
      let mediaCleanup: (() => void) | null = null;
      let hostErrorReported = false;
      const reportHostError = async (payload: HostWebRtcErrorPayload): Promise<void> => {
        const electronInvoke = getElectronInvoke();
        if (!electronInvoke) {
          return;
        }
        hostErrorReported = true;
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

      try {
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

        let abortHostFromCapture: (() => void) | null = null;
        let hostAnswerSubmitted = false;
        const captureKey = buildWebRtcCaptureTargetKey(normalizedRequest);
        const sharedCapture = acquireExistingSharedCapture(captureKey);
        if (sharedCapture) {
          displayStream = sharedCapture.mediaStream;
          mediaCleanup = sharedCapture.release;
        }

        if (!displayStream && canUseLocalMediaCapture()) {
          const sourceLookupStartedAt = Date.now();
          const sourceLookupPayload = {
            streamId: request.streamId,
            streamType: request.streamType,
            appId: request.appId,
            appName: request.appName,
            windowId: request.windowId,
            windowTitle: request.windowTitle,
            displayId: request.displayId,
          };
          const sourceLookup =
            typeof window !== 'undefined'
              ? (window.electronAPI?.getDesktopCaptureSourceForStream ??
                (window.electronAPI?.invoke
                  ? (((payload: typeof sourceLookupPayload) =>
                      window.electronAPI!.invoke!(
                        'desktop-capture:get-source-id-for-stream',
                        payload
                      )) as (
                      payload: typeof sourceLookupPayload
                    ) => Promise<DesktopCaptureSourceResult>)
                  : null))
              : null;
          const sourceResult = sourceLookup
            ? ((await Promise.race([
                sourceLookup(sourceLookupPayload),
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

          logWebRtcHostInfo('Desktop capture source lookup result', {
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
              const [nativeTrack] = displayStream.getVideoTracks();
              const nativeProgress = await waitForNativeCaptureProgress(displayStream);
              logWebRtcHostInfo('Native desktop capture ready', {
                sessionId: currentSessionId,
                webrtcSessionId: request.webrtcSessionId,
                streamId: request.streamId,
                getUserMediaMs: Date.now() - getUserMediaStartedAt,
                startupMs: Date.now() - hostStartRequestedAt,
                trackReadyState: nativeTrack?.readyState ?? null,
                trackMuted: nativeTrack?.muted ?? null,
                progress: nativeProgress,
                trackSettings:
                  typeof nativeTrack?.getSettings === 'function' ? nativeTrack.getSettings() : null,
              });
              if (!nativeProgress.ok) {
                for (const track of displayStream.getTracks()) {
                  try {
                    track.stop();
                  } catch {
                    // Ignore cleanup races.
                  }
                }
                displayStream = null;
                if (!canUseFrameBackedCaptureForRequest(request)) {
                  const message = `Native ${request.streamType ?? 'desktop'} WebRTC capture produced no frame progress`;
                  await reportHostError({
                    message,
                    code: 'native_capture_no_progress',
                    recoverable: true,
                  });
                  throw new Error(message);
                }
                logWebRtcHostWarn(
                  'Native desktop capture produced no frame progress; falling back to frame-backed capture',
                  {
                    sessionId: currentSessionId,
                    webrtcSessionId: request.webrtcSessionId,
                    streamId: request.streamId,
                    progress: nativeProgress,
                  }
                );
              }
            } catch (error) {
              const failurePayload = getRemoteDesktopHostFailurePayload(error);
              if (failurePayload?.permission === 'screen-recording') {
                await reportHostError(failurePayload);
                await requestScreenRecordingRecovery();
                throw new Error(failurePayload.message);
              }
              if (!canUseFrameBackedCaptureForRequest(request)) {
                const message =
                  error instanceof Error
                    ? error.message
                    : `Native ${request.streamType ?? 'desktop'} WebRTC capture failed`;
                await reportHostError({
                  message,
                  code: 'native_capture_failed',
                  recoverable: true,
                });
                throw error;
              }
              logWebRtcHostWarn('Native desktop capture failed; falling back to frame-backed capture', {
                sessionId: currentSessionId,
                webrtcSessionId: request.webrtcSessionId,
                streamId: request.streamId,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }

          if (!displayStream && !canUseFrameBackedCaptureForRequest(request)) {
            const message =
              sourceResult?.error ||
              `No native ${request.streamType ?? 'desktop'} WebRTC capture source found`;
            await reportHostError({
              message,
              code: 'native_capture_source_unavailable',
              recoverable: true,
            });
            throw new Error(message);
          }
        }

        if (!displayStream) {
          if (!canUseFrameBackedCaptureForRequest(request)) {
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
            if (frameWriter) {
              frameWriter.close().catch(() => {});
              frameWriter = null;
            }
            captureCanvas.remove();
          };
          let captureTrack: MediaStreamTrack | null = null;
          let frameWriter: any = null;
          let generatedFrameWritePending = false;
          const emitCanvasFrame = async () => {
            if (frameWriter && typeof (window as any).VideoFrame === 'function') {
              if (generatedFrameWritePending) {
                return;
              }
              const VideoFrameCtor = (window as any).VideoFrame;
              const videoFrame = new VideoFrameCtor(captureCanvas, {
                timestamp: Math.round(performance.now() * 1000),
              });
              generatedFrameWritePending = true;
              frameWriter
                .write(videoFrame)
                .catch((error: unknown) => {
                  logWebRtcHostWarn('Generated WebRTC frame write failed', {
                    sessionId: currentSessionId,
                    webrtcSessionId: request.webrtcSessionId,
                    streamId: request.streamId,
                    error: error instanceof Error ? error.message : String(error),
                  });
                })
                .finally(() => {
                  generatedFrameWritePending = false;
                  videoFrame.close?.();
                });
              return;
            }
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
              const capturePromise = window.electronAPI?.invoke
                ? (window.electronAPI.invoke('remote-desktop:webrtc-capture-frame', {
                    sessionId: currentSessionId,
                    streamType: request.streamType ?? 'desktop',
                    displayId: request.displayId ?? null,
                    windowId: request.windowId,
                    windowTitle: request.windowTitle,
                    appId: request.appId,
                    appName: request.appName,
                    width: captureCanvas.width,
                    height: captureCanvas.height,
                  }) as Promise<LocalWebRtcCapturedFrameResult | null>)
                : captureFrameOverHttp(currentSessionId, request.streamId);
              const frame = (await Promise.race([
                capturePromise,
                new Promise<LocalWebRtcCapturedFrameResult>((_, reject) => {
                  window.setTimeout(() => {
                    reject(new Error('Timed out waiting for WebRTC frame capture'));
                  }, 15000);
                }),
              ])) as LocalWebRtcCapturedFrameResult | null;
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
              await emitCanvasFrame();
              consecutiveCaptureFailures = 0;
            } catch (error) {
              consecutiveCaptureFailures += 1;
              const failurePayload = getRemoteDesktopHostFailurePayload(error);
              logWebRtcHostWarn('Failed to capture frame for WebRTC host', {
                sessionId: currentSessionId,
                webrtcSessionId: request.webrtcSessionId,
                streamId: request.streamId,
                consecutiveCaptureFailures,
                hostAnswerSubmitted,
                error: error instanceof Error ? error.message : String(error),
              });
              if (
                hostAnswerSubmitted &&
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

          if (canUseGeneratedWebRtcVideoTrack()) {
            const TrackGenerator = (window as any).MediaStreamTrackGenerator;
            const generator = new TrackGenerator({ kind: 'video' });
            frameWriter = generator.writable.getWriter();
            captureTrack = generator as MediaStreamTrack;
            displayStream = new MediaStream([captureTrack]);
          } else {
            displayStream = captureCanvas.captureStream(DESKTOP_WEBRTC_TARGET_FPS);
            captureTrack = displayStream.getVideoTracks()[0] ?? null;
          }
          mediaCleanup = stopCapturePump;
          if (!captureTrack) {
            captureCanvas.remove();
            throw new Error('Canvas capture stream did not expose a video track');
          }
          logWebRtcHostInfo('Frame-backed capture ready', {
            sessionId: currentSessionId,
            webrtcSessionId: request.webrtcSessionId,
            streamId: request.streamId,
            startupMs: Date.now() - hostStartRequestedAt,
            generatedTrack: Boolean(frameWriter),
          });
          captureContext.fillStyle = '#000';
          captureContext.fillRect(0, 0, captureCanvas.width, captureCanvas.height);
          void emitCanvasFrame();
          scheduleNextCapture(0);
        }
        if (!sharedCapture) {
          mediaCleanup = registerSharedCapture(captureKey, displayStream, mediaCleanup);
        }

        const iceServers = normalizeWebRtcIceServers(request.iceServers);
        console.log('[RemoteDesktopWebRtcHost] Creating host peer connection', {
          sessionId: currentSessionId,
          streamId: request.streamId,
          webrtcSessionId: request.webrtcSessionId,
          iceServers: summarizeWebRtcIceServers(iceServers),
        });
        const peer = new RTCPeerConnection(createWebRtcPeerConnectionConfiguration(iceServers));
        const connection: ActiveWebRtcHostConnection = {
          request: normalizedRequest,
          peer,
          mediaStream: displayStream,
          mediaCleanup,
          pollTimer: null,
          perfStatsTimer: null,
          lastHostStatsSample: null,
          since: 0,
          token: hostToken,
          agentId: activeAgentId,
          lastHostEventAt: 0,
          pendingMoveMessage: null,
          moveDispatchTimer: null,
          pendingTypeInputBatch: null,
          typeInputTimer: null,
          pendingScrollInputBatch: null,
          scrollInputTimer: null,
          reliableInputQueue: Promise.resolve(),
          lastMoveInputPerfLogAt: 0,
          moveInputPerfBucket: {
            count: 0,
            maxInputAgeMs: 0,
            maxDispatchMs: 0,
            totalDispatchMs: 0,
          },
        };
        activeHostsRef.current.set(request.webrtcSessionId, connection);
        connection.perfStatsTimer = window.setInterval(() => {
          void logWebRtcHostPerfStats(connection);
        }, WEBRTC_HOST_PERF_LOG_INTERVAL_MS);
        void logWebRtcHostPerfStats(connection);

        for (const track of displayStream.getVideoTracks()) {
          track.contentHint = 'text';
          track.addEventListener(
            'ended',
            () => {
              console.warn('[RemoteDesktopWebRtcHost] Capture track ended', {
                streamId: request.streamId,
                webrtcSessionId: request.webrtcSessionId,
              });
              markHostSessionClosed(request.webrtcSessionId);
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
          markHostSessionClosed(request.webrtcSessionId);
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
          channel.onclose = () => {
            if (!isCurrentHost()) {
              return;
            }
            window.setTimeout(() => {
              if (!isCurrentHost()) {
                return;
              }
              stopHostForCurrentRequest();
            }, 1000);
          };
          channel.onerror = () => {
            if (
              isCurrentHost() &&
              (peer.connectionState === 'failed' || peer.iceConnectionState === 'failed')
            ) {
              stopHostForCurrentRequest();
            }
          };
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
            const receivedAt = Date.now();
            if (parsed.type === 'move') {
              connection.pendingMoveMessage = {
                message: parsed,
                sessionId: currentSessionId,
                receivedAt,
              };
              scheduleMoveDispatch(connection);
              return;
            }
            if (parsed.type === 'type') {
              if (connection.pendingScrollInputBatch) {
                flushPendingScrollInput(connection);
              }
              const pending = connection.pendingTypeInputBatch;
              if (
                pending &&
                pending.sessionId === currentSessionId &&
                pending.message.sensitive === parsed.sensitive &&
                areWebRtcInputTargetsEqual(pending.message.target, parsed.target)
              ) {
                connection.pendingTypeInputBatch = {
                  ...pending,
                  message: {
                    ...parsed,
                    text: `${pending.message.text}${parsed.text}`,
                  },
                };
              } else {
                if (pending) {
                  flushPendingTypeInput(connection);
                }
                connection.pendingTypeInputBatch = {
                  message: parsed,
                  sessionId: currentSessionId,
                  receivedAt,
                };
              }
              scheduleTypeInputFlush(connection);
              return;
            }
            if (parsed.type === 'scroll') {
              if (connection.pendingTypeInputBatch) {
                flushPendingTypeInput(connection);
              }
              const pending = connection.pendingScrollInputBatch;
              if (
                pending &&
                pending.sessionId === currentSessionId &&
                areWebRtcInputTargetsEqual(pending.message.target, parsed.target)
              ) {
                connection.pendingScrollInputBatch = {
                  ...pending,
                  message: {
                    ...parsed,
                    deltaX: (pending.message.deltaX ?? 0) + (parsed.deltaX ?? 0),
                    deltaY: (pending.message.deltaY ?? 0) + (parsed.deltaY ?? 0),
                  },
                };
              } else {
                if (pending) {
                  flushPendingScrollInput(connection);
                }
                connection.pendingScrollInputBatch = {
                  message: parsed,
                  sessionId: currentSessionId,
                  receivedAt,
                };
              }
              scheduleScrollInputFlush(connection);
              return;
            }
            flushPendingBufferedInput(connection);
            void enqueueReliableInput(connection, parsed, currentSessionId, receivedAt)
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
                hostAnswerSubmitted = true;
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
                markHostSessionClosed(request.webrtcSessionId);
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
        } else {
          try {
            if (mediaCleanup) {
              mediaCleanup();
            } else {
              for (const track of displayStream?.getTracks() ?? []) {
                try {
                  track.stop();
                } catch {
                  // ignore cleanup races
                }
              }
            }
          } catch {
            // ignore cleanup races
          }
        }
        if (!hostErrorReported) {
          const message =
            error instanceof Error && error.message.trim().length > 0
              ? error.message
              : `Failed to start ${request.streamType ?? 'desktop'} WebRTC host`;
          await reportHostError({
            message,
            code: 'host_start_failed',
            recoverable: false,
          });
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
    [
      acquireExistingSharedCapture,
      cleanupHostConnection,
      enqueueReliableInput,
      flushPendingBufferedInput,
      flushPendingScrollInput,
      flushPendingTypeInput,
      markHostSessionClosed,
      pruneExcessHostConnections,
      registerSharedCapture,
      scheduleMoveDispatch,
      scheduleScrollInputFlush,
      scheduleTypeInputFlush,
    ]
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
          if (closedHostSessionIdsRef.current.has(sessionKey)) {
            nextDiscoverySince = Math.max(nextDiscoverySince, discoveryTimestamp);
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
