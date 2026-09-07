import { useCallback, useEffect, useRef } from 'react';

import { RuntimeApiEndpoint } from '@aglit-ai/types';

import { getRuntimeAPI } from '../../api/runtime-api';
import { getRemoteDesktopInputMaxAgeMs } from './live-stream/cloudflareRealtimeReconnectPolicy';
import { REMOTE_DESKTOP_MEDIA_PROFILE } from './live-stream/remoteDesktopMediaProfile';
import {
  WEBRTC_FIRST_ICE_CANDIDATE_TIMEOUT_MS,
  WEBRTC_HOST_CURSOR_CHANNEL_LABEL,
  WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL,
  WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL,
  type WebRtcHostCursorMessage,
  type WebRtcInputMessage,
  createWebRtcPeerConnectionConfiguration,
  formatWebRtcDebugPayload,
  isWebRtcHostCursorShape,
  isWebRtcInputMessage,
  normalizeWebRtcIceServers,
  summarizeWebRtcIceCandidate,
  summarizeWebRtcIceServers,
  summarizeWebRtcSelectedCandidatePairs,
  waitForIceGatheringComplete,
} from './live-stream/webRtcLiveStreamShared';
import { publishWebRtcQualityDebugState } from './live-stream/webRtcQualityDebugState';
import {
  REMOTE_DESKTOP_HOST_DEFAULT_SESSION_ID,
  isDefaultSelfViewerSessionId,
  isIsolatedRemoteDesktopHostRenderer,
} from './remoteDesktopSessionIds';
import {
  resolveRemoteDesktopPeerPinReleaseState,
  resolveWebRtcDiscoveryPollDelayMs,
  shouldHandlePushedRemoteDesktopWebRtcRequest,
} from './remoteDesktopWebRtcHostLifecycle';
import { shouldCollectRemoteDesktopHostStats } from './remoteDesktopWebRtcHostStats';

import { createRegisteredDeviceWebRtcCapture } from './registeredDeviceWebRtcCapture';

type RemoteDesktopWebRtcRequest = {
  registeredDeviceId?: string;
  workspaceId?: string;
  primaryLaptopDeviceId?: string;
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
  captureSpeakerAudio?: boolean;
  sendViewerMicrophoneAudio?: boolean;
  fanoutOnly?: boolean;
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
    hasAnswer?: boolean;
    iceServers?: RTCIceServer[];
    target?: {
      registeredDeviceId?: string;
      workspaceId?: string;
      primaryLaptopDeviceId?: string;
      streamType?: 'desktop' | 'app' | 'browser';
      appId?: string;
      appName?: string;
      windowId?: string;
      windowTitle?: string;
      displayId?: number | null;
      captureSpeakerAudio?: boolean;
      sendViewerMicrophoneAudio?: boolean;
    };
  }>;
  error?: string;
};

type DesktopCaptureSourceResult = {
  success: boolean;
  sourceId?: string;
  sourceName?: string;
  targetType?: 'screen' | 'window';
  displayBounds?: DesktopCaptureBounds;
  captureWidth?: number;
  captureHeight?: number;
  scaleFactor?: number;
  error?: string;
};

type DesktopCaptureTargetResult = Pick<
  DesktopCaptureSourceResult,
  'success' | 'displayBounds' | 'captureWidth' | 'captureHeight' | 'scaleFactor' | 'error'
>;

type WebRtcIpcFrameResult = {
  success?: boolean;
  mimeType?: string;
  dataBase64?: string;
  error?: string;
};

type DesktopCaptureBounds = {
  x?: number;
  y?: number;
  width: number;
  height: number;
};

type DesktopCaptureResolutionHint = {
  width?: number;
  height?: number;
};

type LocalWebRtcEventsResult = {
  success?: boolean;
  events?: Array<any>;
  session?: {
    viewerLastSeenAt?: number;
    hostLastSeenAt?: number;
    updatedAt?: number;
    hasAnswer?: boolean;
  };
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
  perfStatsInFlight: boolean;
  lastInputReceivedAt: number;
  lastHostStatsSample: HostWebRtcPerfSample | null;
  lastHostQualityPayload: Record<string, unknown> | null;
  stalledCaptureSampleCount: number;
  recoveringStalledCapture: boolean;
  recoverStalledCapture: ((reason: string, payload: Record<string, unknown>) => void) | null;
  since: number;
  token: number;
  agentId: string;
  lastHostEventAt: number;
  disconnectedAt: number | null;
  pendingMoveMessage: { message: WebRtcInputMessage; sessionId: string; receivedAt: number } | null;
  moveDispatchTimer: number | null;
  moveInputInFlight: boolean;
  pendingTypeInputBatch: PendingTypeInputBatch | null;
  typeInputTimer: number | null;
  typeInputDispatchesPending: number;
  pendingScrollInputBatch: PendingScrollInputBatch | null;
  scrollInputTimer: number | null;
  scrollInputDispatchesPending: number;
  cursorMetadataChannel: RTCDataChannel | null;
  cursorMetadataTimer: number | null;
  lastCursorMetadataMessage: WebRtcHostCursorMessage | null;
  cursorMetadataFailureCount: number;
  reliableInputQueue: Promise<void>;
  reliableInputPendingCount: number;
  inputQueueClosed: boolean;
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

type CloudflareWhipPublisher = {
  peer: RTCPeerConnection;
  mediaStream: MediaStream;
  cleanup: (() => void) | null;
  resourceUrl?: string;
  lastUsedAt: number;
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

const DISCONNECTED_GRACE_PERIOD_MS = 60_000;
const PENDING_WEBRTC_SESSION_RETRY_TTL_MS = 30_000;
const WARM_DESKTOP_CAPTURE_WEBRTC_SESSION_ID = 'warm-desktop-capture';
const DEFAULT_DESKTOP_WEBRTC_STREAM_ID = 'display-1';
const DEFAULT_DESKTOP_WEBRTC_DISPLAY_ID = 1;
const WARM_DESKTOP_CAPTURE_RETRY_MS = 60_000;
const HOST_SESSION_NOT_FOUND_RETRY_LIMIT = 8;
const HOST_SESSION_NOT_FOUND_RETRY_DELAY_MS = 100;
const HOST_EVENT_POLL_FAILURE_LIMIT = 24;
const HOST_EVENT_POLL_FAILURE_BASE_DELAY_MS = 500;
const HOST_EVENT_POLL_FAILURE_MAX_DELAY_MS = 5_000;
// A single desktop/app capture can be viewed from multiple clients. Existing
// viewers must not be evicted when another viewer joins; longer-term large
// fanout should move to an SFU/WHEP path instead of host-side peer fanout.
const WEBRTC_HOSTS_PER_STREAM_WARN_THRESHOLD = 12;
const WEBRTC_HOSTS_TOTAL_WARN_THRESHOLD = 24;
const WEBRTC_VIEWER_HEARTBEAT_STALE_MS = 30_000;
const DESKTOP_WEBRTC_TARGET_FPS = REMOTE_DESKTOP_MEDIA_PROFILE.idealFrameRate;
const DESKTOP_WEBRTC_MAX_FPS = REMOTE_DESKTOP_MEDIA_PROFILE.maxFrameRate;
const DESKTOP_WEBRTC_MIN_FPS = 6;
const DESKTOP_WEBRTC_MAX_BITRATE_BPS = REMOTE_DESKTOP_MEDIA_PROFILE.maxBitrate;
const DESKTOP_WEBRTC_NATIVE_SOURCE_LOOKUP_TIMEOUT_MS = 20_000;
const DESKTOP_WEBRTC_NATIVE_PROGRESS_TIMEOUT_MS = 2_500;
const DESKTOP_WEBRTC_IPC_FRAME_FALLBACK_FPS = 1;
const DESKTOP_WEBRTC_CURSOR_METADATA_INTERVAL_MS = 66;
const DESKTOP_WEBRTC_CURSOR_METADATA_KEEPALIVE_MS = 750;
const DESKTOP_WEBRTC_CURSOR_METADATA_MAX_FAILURES = 5;
const PHYSICAL_IOS_BRIDGE_BASE_URL = 'http://192.168.64.1:51873';
const PHYSICAL_IOS_DEFAULT_UDID = '00000000-0000000000000000';
const PHYSICAL_IOS_BUNDLE_ID = 'ai.aglit.mobile';
const PHYSICAL_IOS_WEBRTC_TARGET_FPS = 3;
const PHYSICAL_IOS_SCREENSHOT_INTERVAL_MS = 350;
const PHYSICAL_IOS_SCREENSHOT_TIMEOUT_MS = 6_000;
const WEBRTC_TYPE_BATCH_DELAY_MS = 8;
const WEBRTC_SCROLL_BATCH_DELAY_MS = 16;
const WEBRTC_HOST_PERF_LOG_INTERVAL_MS = 15_000;
const WEBRTC_HOST_STALLED_CAPTURE_SAMPLE_LIMIT = 6;
const WEBRTC_HOST_MUTED_CAPTURE_RECOVERY_DELAY_MS = 20_000;

const isIpcFrameWebRtcFallbackEnabled = (): boolean =>
  typeof window !== 'undefined' &&
  (window as any).__AGLIT_ENABLE_DESKTOP_WEBRTC_IPC_FRAME_FALLBACK__ === true;
const WEBRTC_MOVE_INPUT_PERF_LOG_INTERVAL_MS = 1_000;
const WEBRTC_MOVE_INPUT_DISPATCH_DELAY_MS = 8;
const WEBRTC_SLOW_INPUT_LOG_THRESHOLD_MS = 250;
const WEBRTC_RELIABLE_INPUT_DISPATCH_TIMEOUT_MS = 3_000;
const WEBRTC_RELIABLE_INPUT_MAX_PENDING = 32;
const WEBRTC_HOST_ANSWER_ICE_GATHERING_TIMEOUT_MS = WEBRTC_FIRST_ICE_CANDIDATE_TIMEOUT_MS;
const WEBRTC_HOST_ANSWER_TIMEOUT_MS = 20_000;
const WEBRTC_FANOUT_PUBLISHER_IDLE_TTL_MS = 10 * 60 * 1000;
const DESKTOP_WEBRTC_DISPLAY_MEDIA_TIMEOUT_MS = 8_000;
const DESKTOP_WEBRTC_USER_MEDIA_TIMEOUT_MS = 12_000;

const getCloudflareWhipPublishUrl = (): string | null => {
  if (typeof process === 'undefined') {
    return null;
  }
  const mode = process.env?.AGLIT_WEBRTC_MEDIA_FANOUT?.trim();
  const publishUrl = process.env?.AGLIT_CLOUDFLARE_STREAM_WEBRTC_PUBLISH_URL?.trim();
  return mode === 'cloudflare-stream' && publishUrl ? publishUrl : null;
};

const shouldLogInputDebug = (): boolean =>
  typeof window !== 'undefined' &&
  (window.location.search.includes('debugInputEvents=1') ||
    window.localStorage.getItem('aglit.debugInputEvents') === '1');

const shouldLogWebRtcHostDebug = (): boolean =>
  typeof window !== 'undefined' &&
  ((window as any).__AGLIT_DEBUG_WEBRTC__ === true ||
    window.location.search.includes('debugInputEvents=1') ||
    window.localStorage.getItem('aglit.debugInputEvents') === '1');

const logWebRtcHostDebug = (message: string, payload?: Record<string, unknown>): void => {
  if (!shouldLogWebRtcHostDebug()) {
    return;
  }
  if (payload === undefined) {
    console.log(message);
    return;
  }
  console.log(message, payload);
};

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

const logWebRtcHostInfo = (message: string, payload: Record<string, unknown>): void => {
  if (!shouldLogWebRtcHostDebug()) {
    return;
  }
  console.log(`[RemoteDesktopWebRtcHost] ${message} ${JSON.stringify(payload)}`);
};

const areWebRtcInputTargetsEqual = (
  left: WebRtcInputMessage['target'],
  right: WebRtcInputMessage['target']
): boolean =>
  left.streamType === right.streamType &&
  left.chatSessionId === right.chatSessionId &&
  left.streamId === right.streamId &&
  left.webrtcSessionId === right.webrtcSessionId &&
  left.appId === right.appId &&
  left.windowId === right.windowId &&
  left.tabId === right.tabId &&
  left.displayId === right.displayId;

const isWebRtcInputTargetForRequest = (
  target: WebRtcInputMessage['target'],
  request: RemoteDesktopWebRtcRequest,
  currentSessionId: string
): boolean => {
  const expectedChatSessionId = request.chatSessionId?.trim() || currentSessionId.trim();
  const expectedStreamType = request.streamType ?? 'desktop';
  if (
    target.chatSessionId !== expectedChatSessionId ||
    target.streamId !== request.streamId ||
    target.webrtcSessionId !== request.webrtcSessionId ||
    target.streamType !== expectedStreamType ||
    target.registeredDeviceId !== request.registeredDeviceId
  ) {
    return false;
  }
  if (request.registeredDeviceId && request.registeredDeviceId !== request.primaryLaptopDeviceId) return true;
  if (expectedStreamType === 'desktop') {
    return (
      typeof target.displayId === 'number' &&
      Number.isFinite(target.displayId) &&
      target.displayId === request.displayId
    );
  }
  if (expectedStreamType === 'app') {
    return target.appId === request.appId && target.windowId === request.windowId;
  }
  return target.windowId === request.windowId || typeof target.tabId === 'number';
};

const canUseLocalMediaCapture = (): boolean =>
  typeof navigator !== 'undefined' &&
  !!navigator.mediaDevices &&
  (typeof navigator.mediaDevices.getUserMedia === 'function' ||
    typeof navigator.mediaDevices.getDisplayMedia === 'function');

const canUseCanvasMediaCapture = (): boolean =>
  typeof document !== 'undefined' &&
  typeof MediaStream !== 'undefined' &&
  typeof HTMLCanvasElement !== 'undefined' &&
  typeof HTMLCanvasElement.prototype.captureStream === 'function';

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

const isPhysicalIosWebRtcRequest = (request: RemoteDesktopWebRtcRequest): boolean => {
  const parts = [
    request.streamId,
    request.appId,
    request.appName,
    request.windowId,
    request.windowTitle,
  ]
    .map(value => normalizeCaptureTargetPart(value).toLowerCase())
    .filter(Boolean);
  return parts.some(
    part =>
      part === 'aglit-iphone' ||
      part === PHYSICAL_IOS_BUNDLE_ID ||
      part.includes('physical-ios') ||
      part.includes('iphone')
  );
};

const getPhysicalIosBridgeUdid = (_request: RemoteDesktopWebRtcRequest): string =>
  PHYSICAL_IOS_DEFAULT_UDID;

type PhysicalIosBridgeDevice = {
  udid?: string;
  name?: string | null;
};

const fetchPhysicalIosBridgeGetJson = async <T,>(
  path: string,
  timeoutMs = PHYSICAL_IOS_SCREENSHOT_TIMEOUT_MS
): Promise<T> => {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${PHYSICAL_IOS_BRIDGE_BASE_URL}${path}`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Host iPhone bridge returned HTTP ${response.status}`);
    }
    return (await response.json()) as T;
  } finally {
    window.clearTimeout(timeout);
  }
};

const resolvePhysicalIosBridgeUdid = async (
  request: RemoteDesktopWebRtcRequest
): Promise<string> => {
  const requestedUdid = getPhysicalIosBridgeUdid(request);
  const status = await fetchPhysicalIosBridgeGetJson<{
    ok?: boolean;
    devices?: PhysicalIosBridgeDevice[];
    error?: string;
  }>('/devices');
  if (status.ok === false) {
    throw new Error(status.error || 'Host iPhone bridge could not list connected devices');
  }
  const devices = Array.isArray(status.devices) ? status.devices : [];
  if (requestedUdid) {
    const matchedDevice = devices.find(device => device.udid === requestedUdid);
    if (!matchedDevice) {
      throw new Error(
        `Requested iPhone ${requestedUdid} is not connected or available from the host bridge.`
      );
    }
    return requestedUdid;
  }
  const udid = devices.find(device => typeof device.udid === 'string')?.udid;
  if (!udid) {
    throw new Error('No connected iPhone was returned by the host bridge.');
  }
  return udid;
};

const fetchPhysicalIosBridgeJson = async <T,>(
  path: string,
  body: Record<string, unknown>,
  timeoutMs = PHYSICAL_IOS_SCREENSHOT_TIMEOUT_MS
): Promise<T> => {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${PHYSICAL_IOS_BRIDGE_BASE_URL}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Host iPhone bridge returned HTTP ${response.status}`);
    }
    return (await response.json()) as T;
  } finally {
    window.clearTimeout(timeout);
  }
};

const isPhysicalIosLockedError = (error: unknown): boolean =>
  /password protected|please unlock|device is locked/i.test(
    error instanceof Error ? error.message : String(error)
  );

const sendPhysicalIosMobileAction = async (
  udid: string,
  action: string,
  timeoutMs = PHYSICAL_IOS_SCREENSHOT_TIMEOUT_MS
): Promise<void> => {
  const result = await fetchPhysicalIosBridgeJson<{ ok?: boolean; error?: string }>(
    '/mobile-action',
    { udid, action },
    timeoutMs
  );
  if (result.ok === false) {
    throw new Error(result.error || `iPhone ${action} failed`);
  }
};

const loadImageFromDataUrl = (dataUrl: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Failed to decode iPhone screenshot frame'));
    image.src = dataUrl;
  });

const createPhysicalIosWebRtcMediaStream = async (
  request: RemoteDesktopWebRtcRequest
): Promise<{ mediaStream: MediaStream; cleanup: () => void; udid: string }> => {
  if (!canUseCanvasMediaCapture()) {
    throw new Error('Canvas captureStream is not available for physical iPhone WebRTC');
  }

  const udid = await resolvePhysicalIosBridgeUdid(request);
  const canvas = document.createElement('canvas');
  canvas.width = 390;
  canvas.height = 844;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) {
    throw new Error('Unable to create physical iPhone WebRTC canvas context');
  }
  context.fillStyle = '#050505';
  context.fillRect(0, 0, canvas.width, canvas.height);

  let stopped = false;
  let lastFrameAt = 0;
  let frameCount = 0;

  const drawPngBase64 = async (pngBase64: string): Promise<void> => {
    const image = await loadImageFromDataUrl(`data:image/png;base64,${pngBase64}`);
    if (stopped) {
      return;
    }
    if (image.naturalWidth > 0 && image.naturalHeight > 0) {
      if (canvas.width !== image.naturalWidth || canvas.height !== image.naturalHeight) {
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      lastFrameAt = Date.now();
      frameCount += 1;
    }
  };

  const readFrame = async (): Promise<void> => {
    const result = await fetchPhysicalIosBridgeJson<{
      ok?: boolean;
      pngBase64?: string;
      error?: string;
    }>('/screenshot', { udid });
    if (!result.ok || typeof result.pngBase64 !== 'string' || result.pngBase64.length === 0) {
      throw new Error(result.error || 'Host iPhone bridge did not return a screenshot frame');
    }
    await drawPngBase64(result.pngBase64);
  };

  try {
    await sendPhysicalIosMobileAction(udid, 'wake', 8_000);
  } catch (error) {
    console.warn('[RemoteDesktopWebRtcHost] Physical iPhone wake failed before capture', {
      streamId: request.streamId,
      webrtcSessionId: request.webrtcSessionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  try {
    await readFrame();
  } catch (error) {
    if (!isPhysicalIosLockedError(error)) {
      throw error;
    }
    console.warn(
      '[RemoteDesktopWebRtcHost] Physical iPhone is locked; attempting unlock before capture',
      {
        streamId: request.streamId,
        webrtcSessionId: request.webrtcSessionId,
        error: error instanceof Error ? error.message : String(error),
      }
    );
    await sendPhysicalIosMobileAction(udid, 'unlock', 25_000);
    await readFrame();
  }
  const mediaStream = canvas.captureStream(PHYSICAL_IOS_WEBRTC_TARGET_FPS);
  const [track] = mediaStream.getVideoTracks();
  if (track) {
    track.contentHint = 'detail';
  }

  const pumpFrames = async (): Promise<void> => {
    while (!stopped) {
      const startedAt = Date.now();
      try {
        await readFrame();
      } catch (error) {
        const staleForMs = lastFrameAt > 0 ? Date.now() - lastFrameAt : undefined;
        console.warn('[RemoteDesktopWebRtcHost] Physical iPhone frame refresh failed', {
          streamId: request.streamId,
          webrtcSessionId: request.webrtcSessionId,
          staleForMs,
          frameCount,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      const elapsedMs = Date.now() - startedAt;
      await new Promise(resolve =>
        window.setTimeout(resolve, Math.max(100, PHYSICAL_IOS_SCREENSHOT_INTERVAL_MS - elapsedMs))
      );
    }
  };
  void pumpFrames();

  return {
    mediaStream,
    udid,
    cleanup: () => {
      stopped = true;
      stopMediaStreamTracks(mediaStream);
    },
  };
};

const createIpcFrameWebRtcMediaStream = async (
  request: RemoteDesktopWebRtcRequest,
  options: {
    width?: number;
    height?: number;
    fps?: number;
  } = {}
): Promise<{ mediaStream: MediaStream; cleanup: () => void }> => {
  if (!isIpcFrameWebRtcFallbackEnabled()) {
    throw new Error('Desktop WebRTC IPC frame fallback is disabled');
  }
  if (!canUseCanvasMediaCapture()) {
    throw new Error('Canvas captureStream is not available for desktop WebRTC frame fallback');
  }
  const invoke = window.electronAPI?.invoke;
  if (typeof invoke !== 'function') {
    throw new Error('Electron IPC is unavailable for desktop WebRTC frame fallback');
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(options.width || 1280));
  canvas.height = Math.max(1, Math.round(options.height || 720));
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) {
    throw new Error('Unable to create desktop WebRTC fallback canvas context');
  }
  context.fillStyle = '#050505';
  context.fillRect(0, 0, canvas.width, canvas.height);

  let stopped = false;
  let lastFrameAt = 0;
  const fps = Math.min(
    Math.max(Math.round(options.fps || DESKTOP_WEBRTC_IPC_FRAME_FALLBACK_FPS), 1),
    DESKTOP_WEBRTC_IPC_FRAME_FALLBACK_FPS
  );

  const readFrame = async (): Promise<void> => {
    const result = (await invoke('remote-desktop:webrtc-capture-frame', {
      sessionId: request.webrtcSessionId,
      streamType: request.streamType || 'desktop',
      displayId: typeof request.displayId === 'number' ? request.displayId : 1,
      windowId: request.windowId,
      windowTitle: request.windowTitle,
      appId: request.appId,
      appName: request.appName,
      width: canvas.width,
      height: canvas.height,
    })) as WebRtcIpcFrameResult;
    if (!result?.success || !result.dataBase64) {
      throw new Error(result?.error || 'Desktop WebRTC frame fallback returned no frame');
    }
    const mimeType =
      typeof result.mimeType === 'string' && result.mimeType.trim().length > 0
        ? result.mimeType
        : 'image/jpeg';
    const image = await loadImageFromDataUrl(`data:${mimeType};base64,${result.dataBase64}`);
    if (stopped) {
      return;
    }
    if (image.naturalWidth > 0 && image.naturalHeight > 0) {
      if (canvas.width !== image.naturalWidth || canvas.height !== image.naturalHeight) {
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      lastFrameAt = Date.now();
    }
  };

  await readFrame();
  const mediaStream = canvas.captureStream(fps);
  const [track] = mediaStream.getVideoTracks();
  if (track) {
    track.contentHint = 'detail';
  }

  const pumpFrames = async (): Promise<void> => {
    while (!stopped) {
      const startedAt = Date.now();
      try {
        await readFrame();
      } catch (error) {
        console.warn('[RemoteDesktopWebRtcHost] Desktop frame fallback refresh failed', {
          streamId: request.streamId,
          webrtcSessionId: request.webrtcSessionId,
          staleForMs: lastFrameAt > 0 ? Date.now() - lastFrameAt : undefined,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      const elapsedMs = Date.now() - startedAt;
      await new Promise(resolve =>
        window.setTimeout(resolve, Math.max(50, Math.round(1000 / fps) - elapsedMs))
      );
    }
  };
  void pumpFrames();

  return {
    mediaStream,
    cleanup: () => {
      stopped = true;
      stopMediaStreamTracks(mediaStream);
    },
  };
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
): Promise<{
  ok: boolean;
  frameCount: number;
  currentTime: number;
  width: number;
  height: number;
}> => {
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

const withHostOperationTimeout = async <T,>(
  operation: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> => {
  let timeoutId: number | null = null;
  try {
    return await Promise.race([
      operation,
      new Promise<T>((_, reject) => {
        timeoutId = window.setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId != null) {
      window.clearTimeout(timeoutId);
    }
  }
};

const buildWebRtcCaptureTargetKey = (request: RemoteDesktopWebRtcRequest): string => {
  const streamType = normalizeCaptureTargetPart(request.streamType || 'desktop') || 'desktop';
  const displayId = normalizeCaptureTargetPart(request.displayId);
  const appId = normalizeCaptureTargetPart(request.appId);
  const windowId = normalizeCaptureTargetPart(request.windowId);
  const streamId = normalizeCaptureTargetPart(request.streamId);
  const speakerAudio = request.captureSpeakerAudio ? 'speaker:on' : 'speaker:off';
  const viewerMic = request.sendViewerMicrophoneAudio ? 'viewer-mic:on' : 'viewer-mic:off';

  if (request.registeredDeviceId) {
    return JSON.stringify(['registered-device', request.workspaceId, request.primaryLaptopDeviceId, request.registeredDeviceId, request.webrtcSessionId]);
  }
  if (isPhysicalIosWebRtcRequest(request)) {
    return `physical-ios:${getPhysicalIosBridgeUdid(request)}:${PHYSICAL_IOS_BUNDLE_ID}`;
  }

  if (streamType === 'desktop') {
    const streamDisplayId = /^display-\d+$/i.test(streamId)
      ? streamId.slice('display-'.length)
      : '';
    return `desktop:display:${displayId || streamDisplayId || streamId || '1'}:${speakerAudio}:${viewerMic}`;
  }

  if (streamType === 'browser') {
    return `browser:${appId || 'browser'}:${windowId || streamId}:${speakerAudio}:${viewerMic}`;
  }

  return `app:${appId || 'app'}:${windowId || streamId}:${speakerAudio}:${viewerMic}`;
};

const normalizeCaptureResolutionHint = (
  value: DesktopCaptureResolutionHint | null | undefined
): Required<DesktopCaptureResolutionHint> | null => {
  const width = typeof value?.width === 'number' && Number.isFinite(value.width) ? value.width : 0;
  const height =
    typeof value?.height === 'number' && Number.isFinite(value.height) ? value.height : 0;
  if (width <= 0 || height <= 0) {
    return null;
  }
  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  };
};

const getCaptureResolutionHintFromSource = (
  source: Pick<DesktopCaptureSourceResult, 'captureWidth' | 'captureHeight' | 'displayBounds'>
): Required<DesktopCaptureResolutionHint> | null => {
  const displayHint = normalizeCaptureResolutionHint({
    width: source.displayBounds?.width,
    height: source.displayBounds?.height,
  });
  const captureHint = normalizeCaptureResolutionHint({
    width: source.captureWidth,
    height: source.captureHeight,
  });
  if (!captureHint) {
    return displayHint;
  }
  if (!displayHint) {
    return captureHint;
  }

  const displayRatio = displayHint.width / displayHint.height;
  const captureRatio = captureHint.width / captureHint.height;
  if (
    Number.isFinite(displayRatio) &&
    Number.isFinite(captureRatio) &&
    Math.abs(displayRatio - captureRatio) / displayRatio <= 0.01
  ) {
    return captureHint;
  }

  console.warn('[RemoteDesktopWebRtcHost] Ignoring mismatched desktop capture resolution hint', {
    captureHint,
    displayHint,
  });
  return displayHint;
};

const getDesktopCursorCaptureMode = (): 'always' | 'never' => {
  const platform = typeof navigator === 'undefined' ? '' : navigator.platform || '';
  return /win/i.test(platform) ? 'never' : 'always';
};

const buildDesktopVideoConstraints = (
  sourceId: string,
  streamType: RemoteDesktopWebRtcRequest['streamType'],
  resolutionHint?: DesktopCaptureResolutionHint | null
): MediaTrackConstraints => {
  const desktopCapture = (streamType ?? 'desktop') === 'desktop';
  const normalizedResolutionHint = normalizeCaptureResolutionHint(resolutionHint);
  const base = {
    chromeMediaSource: 'desktop',
    chromeMediaSourceId: sourceId,
    minFrameRate: DESKTOP_WEBRTC_MIN_FPS,
    maxFrameRate: DESKTOP_WEBRTC_MAX_FPS,
    // Windows viewers own the low-latency synthetic cursor. Capturing the OS
    // cursor there produces two cursors whenever a video frame trails local
    // prediction. Preserve the established native cursor behavior on macOS.
    cursor: desktopCapture ? getDesktopCursorCaptureMode() : 'never',
    ...(normalizedResolutionHint
      ? {
          minWidth: normalizedResolutionHint.width,
          minHeight: normalizedResolutionHint.height,
        }
      : {}),
  };
  if (desktopCapture) {
    return {
      mandatory: {
        ...base,
      },
    } as MediaTrackConstraints;
  }
  return {
    mandatory: {
      ...base,
    },
  } as MediaTrackConstraints;
};

const buildDesktopCaptureConstraints = (
  sourceId: string,
  captureSpeakerAudio: boolean,
  streamType: RemoteDesktopWebRtcRequest['streamType'],
  resolutionHint?: DesktopCaptureResolutionHint | null
): MediaStreamConstraints =>
  ({
    audio: captureSpeakerAudio
      ? ({
          mandatory: {
            chromeMediaSource: 'desktop',
          },
        } as MediaTrackConstraints)
      : false,
    video: buildDesktopVideoConstraints(sourceId, streamType, resolutionHint),
  }) as MediaStreamConstraints;

const buildDisplayMediaCaptureConstraints = (
  captureSpeakerAudio: boolean,
  streamType: RemoteDesktopWebRtcRequest['streamType'],
  resolutionHint?: DesktopCaptureResolutionHint | null
): DisplayMediaStreamOptions => {
  const desktopCapture = (streamType ?? 'desktop') === 'desktop';
  const normalizedResolutionHint = normalizeCaptureResolutionHint(resolutionHint);
  return {
    audio: captureSpeakerAudio
      ? ({
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        } as MediaTrackConstraints)
      : false,
    video: {
      ...(normalizedResolutionHint
        ? {
            width: {
              ideal: normalizedResolutionHint.width,
            },
            height: {
              ideal: normalizedResolutionHint.height,
            },
          }
        : {}),
      frameRate: {
        ideal: DESKTOP_WEBRTC_MAX_FPS,
        max: DESKTOP_WEBRTC_MAX_FPS,
      },
      cursor: desktopCapture ? getDesktopCursorCaptureMode() : 'never',
    } as MediaTrackConstraints,
  } as DisplayMediaStreamOptions;
};

const stopMediaStreamTracks = (stream: MediaStream | null | undefined): void => {
  for (const track of stream?.getTracks() ?? []) {
    try {
      track.stop();
    } catch {
      // Ignore cleanup races.
    }
  }
};

const VIRTUAL_SYSTEM_AUDIO_DEVICE_PATTERN = /blackhole|loopback|soundflower|virtual|aggregate/i;

const getDeviceLabel = (device: MediaDeviceInfo): string =>
  [device.label, device.groupId, device.deviceId].filter(Boolean).join(' ');

const summarizeAudioInputDevice = (device: MediaDeviceInfo): Record<string, unknown> => ({
  kind: device.kind,
  label: device.label || null,
  hasDeviceId: Boolean(device.deviceId),
  hasGroupId: Boolean(device.groupId),
  isVirtualSystemAudio: VIRTUAL_SYSTEM_AUDIO_DEVICE_PATTERN.test(getDeviceLabel(device)),
});

const buildMacSystemAudioConstraints = (deviceId?: string | null): MediaStreamConstraints => ({
  audio: {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
  },
  video: false,
});

const findVirtualSystemAudioInput = async (): Promise<MediaDeviceInfo | null> => {
  if (typeof navigator.mediaDevices.enumerateDevices !== 'function') {
    return null;
  }

  const devices = await navigator.mediaDevices.enumerateDevices();
  const audioInputDevices = devices.filter(device => device.kind === 'audioinput');
  const virtualInput =
    audioInputDevices.find(device =>
      VIRTUAL_SYSTEM_AUDIO_DEVICE_PATTERN.test(getDeviceLabel(device))
    ) ?? null;
  if (shouldLogWebRtcHostDebug()) {
    logWebRtcHostDebug('[RemoteDesktopWebRtcHost] macOS audio input devices for speaker fallback', {
      inputCount: audioInputDevices.length,
      selectedVirtualInput: virtualInput ? summarizeAudioInputDevice(virtualInput) : null,
      inputs: audioInputDevices.map(summarizeAudioInputDevice),
    });
  }
  return virtualInput;
};

const captureMacVirtualSystemAudio = async (): Promise<MediaStream | null> => {
  if (!navigator.mediaDevices?.getUserMedia) {
    return null;
  }

  let initialVirtualInput: MediaDeviceInfo | null = null;
  try {
    initialVirtualInput = await findVirtualSystemAudioInput();
  } catch (error) {
    console.warn('[RemoteDesktopWebRtcHost] Failed to enumerate audio input devices', {
      phase: 'before-permission',
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const provisionalStream = await navigator.mediaDevices.getUserMedia(
    buildMacSystemAudioConstraints(initialVirtualInput?.deviceId || null)
  );

  if (initialVirtualInput?.deviceId) {
    return provisionalStream;
  }

  try {
    const virtualInputAfterPermission = await findVirtualSystemAudioInput();
    if (virtualInputAfterPermission?.deviceId) {
      stopMediaStreamTracks(provisionalStream);
      return await navigator.mediaDevices.getUserMedia(
        buildMacSystemAudioConstraints(virtualInputAfterPermission.deviceId)
      );
    }
  } catch (error) {
    console.warn('[RemoteDesktopWebRtcHost] Failed to enumerate audio input devices', {
      phase: 'after-permission',
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return provisionalStream;
};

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
            maxBitrate: DESKTOP_WEBRTC_MAX_BITRATE_BPS,
            maxFramerate: DESKTOP_WEBRTC_TARGET_FPS,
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

const summarizeVideoTrackQuality = (track: MediaStreamTrack | null | undefined) => {
  if (!track) {
    return null;
  }
  const settings = typeof track.getSettings === 'function' ? track.getSettings() : {};
  const constraints = typeof track.getConstraints === 'function' ? track.getConstraints() : {};
  return {
    readyState: track.readyState,
    muted: track.muted,
    contentHint: track.contentHint,
    settings,
    constraints,
  };
};

const dispatchWebRtcInputMessage = async (
  message: WebRtcInputMessage,
  sessionId: string,
  agentId?: string | null,
  request?: RemoteDesktopWebRtcRequest | null
): Promise<void> => {
  if (request?.registeredDeviceId) {
    await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.SUBMIT_REMOTE_DESKTOP_WEB_RTC_INPUT, {
      transport: 'http',
      input: {
        sessionId,
        body: {
          ...message,
          agentId,
          registeredDeviceId: request.registeredDeviceId,
          workspaceId: request.workspaceId,
          deviceId: request.primaryLaptopDeviceId,
        },
      },
    });
    return;
  }
  if (request && isPhysicalIosWebRtcRequest(request)) {
    await dispatchPhysicalIosWebRtcInputMessage(request, message);
    return;
  }
  // Legacy desktop viewers emitted focus packets on hover. They are intentionally a no-op for
  // desktop/browser hosts and are not part of the generated HTTP input contract.
  if (message.type === 'focus') return;

  const electronInvoke =
    typeof window !== 'undefined' &&
    window.electronAPI &&
    typeof window.electronAPI.invoke === 'function'
      ? window.electronAPI.invoke.bind(window.electronAPI)
      : null;

  if (electronInvoke) {
    const result = (await electronInvoke('remote-desktop:dispatch-webrtc-input', {
      sessionId,
      streamId: request?.streamId,
      webrtcSessionId: request?.webrtcSessionId,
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

  const inputBody: Record<string, unknown> & { repeat?: number } = {
    ...message,
    ...(typeof agentId === 'string' && agentId.trim().length > 0
      ? { agentId: agentId.trim() }
      : {}),
  };
  await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.SUBMIT_REMOTE_DESKTOP_WEB_RTC_INPUT, {
    input: {
      sessionId,
      body: inputBody,
    },
  });
};

const startHostCursorMetadataPublisher = (
  connection: ActiveWebRtcHostConnection,
  channel: RTCDataChannel
): void => {
  if ((connection.request.streamType && connection.request.streamType !== 'desktop') ||
      (connection.request.registeredDeviceId &&
       connection.request.registeredDeviceId !== connection.request.primaryLaptopDeviceId)) {
    return;
  }
  if (connection.cursorMetadataTimer != null) {
    window.clearInterval(connection.cursorMetadataTimer);
    connection.cursorMetadataTimer = null;
  }

  const electronInvoke =
    typeof window !== 'undefined' &&
    window.electronAPI &&
    typeof window.electronAPI.invoke === 'function'
      ? window.electronAPI.invoke.bind(window.electronAPI)
      : null;
  if (!electronInvoke) {
    return;
  }

  const sendCursorPosition = async (): Promise<void> => {
    if (
      channel.readyState !== 'open' ||
      connection.peer.connectionState === 'closed' ||
      connection.peer.connectionState === 'failed'
    ) {
      return;
    }
    try {
      const result = (await electronInvoke('remote-desktop:get-cursor-position', {
        displayId: connection.request.displayId ?? null,
      })) as {
        success?: boolean;
        x?: number;
        y?: number;
        cursorShape?: unknown;
        displayId?: number | null;
        displayBounds?: WebRtcHostCursorMessage['displayBounds'];
        updatedAt?: number;
        error?: string;
      } | null;
      if (!result?.success || typeof result.x !== 'number' || typeof result.y !== 'number') {
        throw new Error(result?.error || 'No cursor position returned');
      }

      const previous = connection.lastCursorMetadataMessage;
      const updatedAt = typeof result.updatedAt === 'number' ? result.updatedAt : Date.now();
      const cursorShape = isWebRtcHostCursorShape(result.cursorShape) ? result.cursorShape : null;
      const moved = !previous || previous.x !== result.x || previous.y !== result.y;
      const shapeChanged = previous?.cursorShape !== cursorShape;
      const stale =
        !previous || updatedAt - previous.updatedAt >= DESKTOP_WEBRTC_CURSOR_METADATA_KEEPALIVE_MS;
      if (!moved && !shapeChanged && !stale) {
        return;
      }

      const message: WebRtcHostCursorMessage = {
        type: 'hostCursor',
        x: result.x,
        y: result.y,
        cursorShape,
        displayId: typeof result.displayId === 'number' ? result.displayId : null,
        displayBounds: result.displayBounds ?? null,
        updatedAt,
      };
      if (channel.bufferedAmount > 4096) {
        return;
      }
      channel.send(JSON.stringify(message));
      connection.lastCursorMetadataMessage = message;
      connection.cursorMetadataFailureCount = 0;
    } catch (error) {
      connection.cursorMetadataFailureCount += 1;
      if (connection.cursorMetadataFailureCount >= DESKTOP_WEBRTC_CURSOR_METADATA_MAX_FAILURES) {
        if (connection.cursorMetadataTimer != null) {
          window.clearInterval(connection.cursorMetadataTimer);
          connection.cursorMetadataTimer = null;
        }
        console.warn('[RemoteDesktopWebRtcHost] Disabled host cursor metadata after failures', {
          webrtcSessionId: connection.request.webrtcSessionId,
          streamId: connection.request.streamId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  void sendCursorPosition();
  connection.cursorMetadataTimer = window.setInterval(
    () => void sendCursorPosition(),
    DESKTOP_WEBRTC_CURSOR_METADATA_INTERVAL_MS
  );
};

const dispatchPhysicalIosWebRtcInputMessage = async (
  request: RemoteDesktopWebRtcRequest,
  message: WebRtcInputMessage
): Promise<void> => {
  const udid = await resolvePhysicalIosBridgeUdid(request);
  const common = {
    udid,
    bundleId: PHYSICAL_IOS_BUNDLE_ID,
  };
  const postAction = (payload: Record<string, unknown>) =>
    fetchPhysicalIosBridgeJson<{ ok?: boolean; error?: string }>(
      '/mobile-action',
      {
        ...common,
        ...payload,
      },
      10_000
    ).then(result => {
      if (!result.ok) {
        throw new Error(result.error || 'Host iPhone bridge rejected WebRTC input');
      }
    });

  switch (message.type) {
    case 'focus':
    case 'move':
      return;
    case 'click': {
      await postAction({ action: 'tap', x: message.x, y: message.y });
      if (message.clickType === 'double') {
        await postAction({ action: 'tap', x: message.x, y: message.y });
      }
      return;
    }
    case 'mouseUp': {
      await postAction({ action: 'tap', x: message.x, y: message.y });
      return;
    }
    case 'mouseDown':
    case 'mouseDrag':
      return;
    case 'drag': {
      await postAction({
        action: 'drag',
        startX: message.fromX,
        startY: message.fromY,
        endX: message.toX,
        endY: message.toY,
      });
      return;
    }
    case 'scroll': {
      const x = typeof message.x === 'number' ? message.x : 195;
      const y = typeof message.y === 'number' ? message.y : 420;
      const deltaY = typeof message.deltaY === 'number' ? message.deltaY : 0;
      const deltaX = typeof message.deltaX === 'number' ? message.deltaX : 0;
      if (Math.abs(deltaY) >= Math.abs(deltaX)) {
        const distance = Math.max(80, Math.min(360, Math.abs(deltaY) * 0.8));
        await postAction({
          action: 'swipe',
          startX: x,
          startY: y,
          endX: x,
          endY: deltaY >= 0 ? y - distance : y + distance,
        });
      } else if (deltaX !== 0) {
        const distance = Math.max(80, Math.min(320, Math.abs(deltaX) * 0.8));
        await postAction({
          action: 'swipe',
          startX: x,
          startY: y,
          endX: deltaX >= 0 ? x - distance : x + distance,
          endY: y,
        });
      }
      return;
    }
    case 'gesture':
      if (message.gestureType === 'show_desktop') {
        await postAction({ action: 'press', button: 'home' });
      }
      return;
    case 'type':
      await postAction({ action: 'type', text: message.text });
      return;
    case 'key': {
      const key = message.key.toLowerCase();
      if (key === 'enter' || key === 'return') {
        await postAction({ action: 'type', text: '\n' });
        return;
      }
      if (key === 'home' || key === 'escape') {
        await postAction({ action: 'press', button: 'home' });
        return;
      }
      if (key === 'lock' || key === 'power') {
        await postAction({ action: 'press', button: 'lock' });
        return;
      }
      if (message.key.length === 1) {
        await postAction({ action: 'type', text: message.key });
      }
      return;
    }
    case 'fileDrop':
      return;
    default:
      return;
  }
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
    queueDepth: connection.reliableInputPendingCount,
    dispatchMs: roundNumber(details.dispatchMs, 1),
  };

  const slowQueueOrDispatch =
    (details.queueMs ?? 0) >= WEBRTC_SLOW_INPUT_LOG_THRESHOLD_MS ||
    details.dispatchMs >= WEBRTC_SLOW_INPUT_LOG_THRESHOLD_MS ||
    (inputAgeMs ?? 0) >= WEBRTC_SLOW_INPUT_LOG_THRESHOLD_MS;
  if (!shouldLogInputDebug()) {
    if (slowQueueOrDispatch && message.type !== 'move') {
      console.warn('[RemoteDesktopWebRtcHost][InputPerf] Slow reliable input', basePayload);
    }
    return;
  }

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

    logWebRtcHostDebug('[RemoteDesktopWebRtcHost][InputPerf] Coalesced move dispatch', {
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

  logWebRtcHostDebug('[RemoteDesktopWebRtcHost][InputPerf] Reliable input dispatch', {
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
  let outboundVideoCodec: any | null = null;
  let localCandidate: any | null = null;
  let remoteCandidate: any | null = null;

  stats.forEach(report => {
    const next = report as any;
    if (next.type === 'outbound-rtp' && (next.kind === 'video' || next.mediaType === 'video')) {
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
  if (outboundVideo?.codecId) {
    outboundVideoCodec = stats.get(outboundVideo.codecId) ?? null;
  }
  if (selectedCandidatePair) {
    localCandidate = stats.get(selectedCandidatePair.localCandidateId) ?? null;
    remoteCandidate = stats.get(selectedCandidatePair.remoteCandidateId) ?? null;
  }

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
    previous && sample.framesEncoded !== undefined && previous.framesEncoded !== undefined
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
    previous && sample.totalEncodeTime !== undefined && previous.totalEncodeTime !== undefined
      ? sample.totalEncodeTime - previous.totalEncodeTime
      : undefined;
  const qpDelta =
    previous && sample.qpSum !== undefined && previous.qpSum !== undefined
      ? sample.qpSum - previous.qpSum
      : undefined;
  const captureTrack = connection.mediaStream.getVideoTracks()[0] ?? null;
  const captureSettings =
    captureTrack && typeof captureTrack.getSettings === 'function'
      ? captureTrack.getSettings()
      : {};
  const captureFrameRate = getFiniteNumber(captureSettings.frameRate);
  const encodedFrameWidth = getFiniteNumber(outboundVideo?.frameWidth);
  const encodedFrameHeight = getFiniteNumber(outboundVideo?.frameHeight);
  const bitrateKbps =
    elapsedSeconds && byteDelta !== undefined
      ? roundNumber((byteDelta * 8) / elapsedSeconds / 1000, 1)
      : undefined;
  const encodedFps =
    elapsedSeconds && encodedFrameDelta !== undefined
      ? roundNumber(encodedFrameDelta / elapsedSeconds, 1)
      : undefined;
  const sentFps =
    elapsedSeconds && sentFrameDelta !== undefined
      ? roundNumber(sentFrameDelta / elapsedSeconds, 1)
      : undefined;
  const encodeMsPerFrame =
    encodeTimeDelta !== undefined && encodedFrameDelta && encodedFrameDelta > 0
      ? roundNumber((encodeTimeDelta * 1000) / encodedFrameDelta, 1)
      : undefined;
  const avgQp =
    qpDelta !== undefined && encodedFrameDelta && encodedFrameDelta > 0
      ? roundNumber(qpDelta / encodedFrameDelta, 1)
      : undefined;
  const captureWidth = getFiniteNumber(captureSettings.width);
  const captureHeight = getFiniteNumber(captureSettings.height);
  const encodedIsDownscaled =
    captureWidth !== undefined &&
    captureHeight !== undefined &&
    encodedFrameWidth !== undefined &&
    encodedFrameHeight !== undefined &&
    (encodedFrameWidth < captureWidth || encodedFrameHeight < captureHeight);
  const captureLooksStalled =
    captureTrack?.readyState === 'live' &&
    (captureTrack.muted === true || captureFrameRate === 0) &&
    (encodedFrameDelta ?? 0) <= 0 &&
    (sentFrameDelta ?? 0) <= 0 &&
    previous != null &&
    (connection.peer.connectionState === 'connected' ||
      connection.peer.iceConnectionState === 'connected' ||
      connection.peer.iceConnectionState === 'completed');
  const qualityLooksPoor =
    connection.peer.connectionState === 'connected' &&
    ((bitrateKbps !== undefined && bitrateKbps < 2_500) ||
      (avgQp !== undefined && avgQp >= 38) ||
      encodedIsDownscaled ||
      outboundVideo?.qualityLimitationReason === 'bandwidth' ||
      outboundVideo?.qualityLimitationReason === 'cpu');
  const qualityPayload = {
    sessionId: connection.request.chatSessionId,
    streamId: connection.request.streamId,
    webrtcSessionId: connection.request.webrtcSessionId,
    peerConnectionState: connection.peer.connectionState,
    iceConnectionState: connection.peer.iceConnectionState,
    capture: {
      readyState: captureTrack?.readyState,
      muted: captureTrack?.muted,
      width: captureWidth,
      height: captureHeight,
      frameRate: captureFrameRate,
      displaySurface: (captureSettings as any).displaySurface,
      cursor: (captureSettings as any).cursor,
      contentHint: captureTrack?.contentHint,
      stalledSampleCount: connection.stalledCaptureSampleCount,
    },
    outbound: {
      frameWidth: encodedFrameWidth,
      frameHeight: encodedFrameHeight,
      framesEncoded: sample.framesEncoded,
      framesSent: sample.framesSent,
      bytesSent: sample.bytesSent,
      packetsSent: getFiniteNumber(outboundVideo?.packetsSent),
      framesPerSecond: getFiniteNumber(outboundVideo?.framesPerSecond),
      bitrateKbps,
      encodedFps,
      sentFps,
      encodeMsPerFrame,
      avgQp,
      qualityLimitationReason: outboundVideo?.qualityLimitationReason,
      qualityLimitationDurations: outboundVideo?.qualityLimitationDurations,
      encoderImplementation: outboundVideo?.encoderImplementation,
      codec: outboundVideoCodec
        ? {
            mimeType: outboundVideoCodec.mimeType,
            clockRate: outboundVideoCodec.clockRate,
            sdpFmtpLine: outboundVideoCodec.sdpFmtpLine,
          }
        : null,
      encodedIsDownscaled,
    },
    selectedCandidatePair: selectedCandidatePair
      ? {
          state: selectedCandidatePair.state,
          currentRoundTripTime: roundNumber(
            getFiniteNumber(selectedCandidatePair.currentRoundTripTime),
            3
          ),
          availableOutgoingBitrate: getFiniteNumber(selectedCandidatePair.availableOutgoingBitrate),
          bytesSent: getFiniteNumber(selectedCandidatePair.bytesSent),
          bytesReceived: getFiniteNumber(selectedCandidatePair.bytesReceived),
          localCandidateType: localCandidate?.candidateType,
          localProtocol: localCandidate?.protocol,
          remoteCandidateType: remoteCandidate?.candidateType,
          remoteProtocol: remoteCandidate?.protocol,
        }
      : null,
  };
  connection.lastHostQualityPayload = qualityPayload;
  publishWebRtcQualityDebugState('host', qualityPayload);

  if (captureLooksStalled) {
    connection.stalledCaptureSampleCount += 1;
  } else {
    connection.stalledCaptureSampleCount = 0;
  }

  if (qualityLooksPoor) {
    console.warn('[RemoteDesktopWebRtcHost][Quality] Poor desktop stream quality sample', {
      ...qualityPayload,
      reasons: {
        lowBitrate: bitrateKbps !== undefined && bitrateKbps < 2_500,
        highQp: avgQp !== undefined && avgQp >= 38,
        encodedIsDownscaled,
        limitedBy: outboundVideo?.qualityLimitationReason ?? null,
      },
    });
  } else if ((connection.request.streamType ?? 'desktop') === 'desktop') {
    console.info(
      '[RemoteDesktopWebRtcHost][Quality] Desktop stream quality sample',
      qualityPayload
    );
  } else if (shouldLogWebRtcHostDebug()) {
    logWebRtcHostDebug('[RemoteDesktopWebRtcHost][Perf] Host video stats', qualityPayload);
  }

  connection.lastHostStatsSample = sample;
  if (
    captureLooksStalled &&
    connection.stalledCaptureSampleCount >= WEBRTC_HOST_STALLED_CAPTURE_SAMPLE_LIMIT &&
    !connection.recoveringStalledCapture
  ) {
    connection.recoveringStalledCapture = true;
    const payload = {
      streamId: connection.request.streamId,
      webrtcSessionId: connection.request.webrtcSessionId,
      peerConnectionState: connection.peer.connectionState,
      iceConnectionState: connection.peer.iceConnectionState,
      captureReadyState: captureTrack?.readyState,
      captureMuted: captureTrack?.muted,
      captureFrameRate,
      framesEncoded: sample.framesEncoded,
      framesSent: sample.framesSent,
      encodedFrameDelta,
      sentFrameDelta,
      stalledSampleCount: connection.stalledCaptureSampleCount,
    };
    console.warn('[RemoteDesktopWebRtcHost] Recovering stalled capture track', payload);
    connection.recoverStalledCapture?.('stalled-capture-track', payload);
  }
};

const collectWebRtcHostPerfStatsWhenIdle = (
  connection: ActiveWebRtcHostConnection
): Promise<void> | null => {
  const captureTrack = connection.mediaStream.getVideoTracks()[0] ?? null;
  if (
    !shouldCollectRemoteDesktopHostStats({
      now: Date.now(),
      lastInputReceivedAt: connection.lastInputReceivedAt,
      inputPending:
        connection.reliableInputPendingCount > 0 ||
        connection.moveInputInFlight ||
        connection.typeInputDispatchesPending > 0 ||
        connection.scrollInputDispatchesPending > 0 ||
        connection.pendingMoveMessage != null ||
        connection.pendingTypeInputBatch != null ||
        connection.pendingScrollInputBatch != null,
      sampleInFlight: connection.perfStatsInFlight,
      captureTrackMuted: captureTrack?.muted === true,
      debugEnabled: shouldLogWebRtcHostDebug(),
    })
  ) {
    return null;
  }

  connection.perfStatsInFlight = true;
  return logWebRtcHostPerfStats(connection).finally(() => {
    connection.perfStatsInFlight = false;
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

const reportWarmDesktopCaptureReady = async (): Promise<void> => {
  const invoke = getElectronInvoke();
  if (!invoke) {
    return;
  }
  await invoke('remote-desktop:webrtc-host-ready', {
    webrtcSessionId: WARM_DESKTOP_CAPTURE_WEBRTC_SESSION_ID,
    success: true,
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
  const cloudflareWhipPublishersRef = useRef<Map<string, CloudflareWhipPublisher>>(new Map());
  const hostTokenRef = useRef(0);
  const discoverySinceRef = useRef(0);
  const pendingSessionPollTimerRef = useRef<number | null>(null);
  const pendingSessionPollInFlightRef = useRef(false);
  const warmDesktopCaptureRetryTimerRef = useRef<number | null>(null);
  const warmDesktopCaptureReleaseRef = useRef<(() => void) | null>(null);
  const seenPendingSessionIdsRef = useRef<Set<string>>(new Set());
  const startingHostSessionIdsRef = useRef<Set<string>>(new Set());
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
    if (connection.cursorMetadataTimer != null) {
      window.clearInterval(connection.cursorMetadataTimer);
      connection.cursorMetadataTimer = null;
    }
    try {
      connection.cursorMetadataChannel?.close();
    } catch {
      // ignore cleanup races
    }
    connection.cursorMetadataChannel = null;
    connection.inputQueueClosed = true;
    connection.pendingMoveMessage = null;
    connection.pendingTypeInputBatch = null;
    connection.pendingScrollInputBatch = null;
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

  const recordFanoutHostConnectionPressure = useCallback(
    (request: RemoteDesktopWebRtcRequest, currentSessionId: string) => {
      const activeConnections = Array.from(activeHostsRef.current.values());
      const incomingCaptureTargetKey = buildWebRtcCaptureTargetKey(request);
      const sameStreamConnectionCount = activeConnections.filter(connection => {
        if (connection.request.webrtcSessionId === request.webrtcSessionId) {
          return false;
        }
        return (
          connection.request.streamId === request.streamId ||
          buildWebRtcCaptureTargetKey(connection.request) === incomingCaptureTargetKey
        );
      }).length;
      const sameStreamAfterIncoming = sameStreamConnectionCount + 1;
      const totalAfterIncoming = activeConnections.length + 1;

      if (
        sameStreamAfterIncoming > WEBRTC_HOSTS_PER_STREAM_WARN_THRESHOLD ||
        totalAfterIncoming > WEBRTC_HOSTS_TOTAL_WARN_THRESHOLD
      ) {
        console.warn('[RemoteDesktopWebRtcHost] High WebRTC fanout pressure', {
          sessionId: currentSessionId,
          incomingWebRtcSessionId: request.webrtcSessionId,
          streamId: request.streamId,
          captureTargetKey: incomingCaptureTargetKey,
          sameStreamAfterIncoming,
          totalAfterIncoming,
        });
      }
    },
    []
  );

  const stopCloudflareWhipPublisher = useCallback((captureKey: string) => {
    const publisher = cloudflareWhipPublishersRef.current.get(captureKey);
    if (!publisher) {
      return;
    }
    cloudflareWhipPublishersRef.current.delete(captureKey);
    try {
      publisher.peer.close();
    } catch {
      // ignore cleanup races
    }
    if (publisher.resourceUrl) {
      void fetch(publisher.resourceUrl, { method: 'DELETE' }).catch(() => {});
    }
    try {
      publisher.cleanup?.();
    } catch {
      // ignore cleanup races
    }
    for (const track of publisher.mediaStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore cleanup races
      }
    }
  }, []);

  const reapIdleCloudflareWhipPublishers = useCallback(() => {
    const now = Date.now();
    for (const [captureKey, publisher] of cloudflareWhipPublishersRef.current) {
      if (now - publisher.lastUsedAt > WEBRTC_FANOUT_PUBLISHER_IDLE_TTL_MS) {
        stopCloudflareWhipPublisher(captureKey);
      }
    }
  }, [stopCloudflareWhipPublisher]);

  const ensureCloudflareWhipPublisher = useCallback(
    async (
      captureKey: string,
      mediaStream: MediaStream,
      cleanup: (() => void) | null
    ): Promise<boolean> => {
      const publishUrl = getCloudflareWhipPublishUrl();
      if (!publishUrl) {
        return false;
      }
      const existing = cloudflareWhipPublishersRef.current.get(captureKey);
      if (
        existing &&
        existing.peer.connectionState !== 'failed' &&
        existing.peer.connectionState !== 'closed'
      ) {
        existing.lastUsedAt = Date.now();
        reapIdleCloudflareWhipPublishers();
        return true;
      }
      if (existing) {
        stopCloudflareWhipPublisher(captureKey);
      }

      const peer = new RTCPeerConnection({ iceServers: [] });
      for (const track of mediaStream.getTracks()) {
        peer.addTrack(track, mediaStream);
      }
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      await waitForIceGatheringComplete(peer, {
        timeoutMs: WEBRTC_HOST_ANSWER_ICE_GATHERING_TIMEOUT_MS,
        resolveOnFirstCandidate: true,
        sessionId: sessionIdRef.current ?? REMOTE_DESKTOP_HOST_DEFAULT_SESSION_ID,
        streamId: captureKey,
        webrtcSessionId: `fanout:${captureKey}`,
      });
      const response = await fetch(publishUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/sdp', accept: 'application/sdp' },
        body: peer.localDescription?.sdp ?? offer.sdp ?? '',
      });
      if (!response.ok) {
        peer.close();
        throw new Error(`Cloudflare WHIP publish failed with HTTP ${response.status}`);
      }
      const answerSdp = await response.text();
      await peer.setRemoteDescription({ type: 'answer', sdp: answerSdp });
      cloudflareWhipPublishersRef.current.set(captureKey, {
        peer,
        mediaStream,
        cleanup,
        resourceUrl: response.headers.get('location') ?? undefined,
        lastUsedAt: Date.now(),
      });
      reapIdleCloudflareWhipPublishers();
      return true;
    },
    [reapIdleCloudflareWhipPublishers, stopCloudflareWhipPublisher]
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
    logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Released shared capture', {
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
      logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Reusing shared capture', {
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
    (captureKey: string, mediaStream: MediaStream, cleanup: (() => void) | null): (() => void) => {
      sharedCapturesRef.current.set(captureKey, {
        key: captureKey,
        mediaStream,
        cleanup,
        refCount: 1,
        createdAt: Date.now(),
      });
      logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Registered shared capture', { captureKey });
      return () => releaseSharedCapture(captureKey);
    },
    [releaseSharedCapture]
  );

  useEffect(() => {
    if (!canRunLocalWebRtcHost()) {
      return;
    }

    // Do not hold an always-on ScreenCaptureKit stream. On memory-constrained
    // managed Macs this competes with an actual viewer capture (and with a
    // side-by-side dev runtime), and desktopCapturer.getSources can become an
    // uninterruptible macOS wait that wedges the whole runtime. Viewer-driven
    // acquisition below already creates and shares the capture on demand.
    // Keep the old warm path available only for explicit capture debugging.
    if (import.meta.env.VITE_ENABLE_WARM_DESKTOP_CAPTURE !== '1') {
      return;
    }

    let disposed = false;
    let starting = false;
    const warmRequest: RemoteDesktopWebRtcRequest = {
      streamId: DEFAULT_DESKTOP_WEBRTC_STREAM_ID,
      streamType: 'desktop',
      displayId: DEFAULT_DESKTOP_WEBRTC_DISPLAY_ID,
      captureSpeakerAudio: false,
      sendViewerMicrophoneAudio: false,
      chatSessionId: REMOTE_DESKTOP_HOST_DEFAULT_SESSION_ID,
      webrtcSessionId: WARM_DESKTOP_CAPTURE_WEBRTC_SESSION_ID,
    };
    const captureKey = buildWebRtcCaptureTargetKey(warmRequest);

    const clearRetryTimer = () => {
      if (warmDesktopCaptureRetryTimerRef.current != null) {
        window.clearTimeout(warmDesktopCaptureRetryTimerRef.current);
        warmDesktopCaptureRetryTimerRef.current = null;
      }
    };

    const scheduleRetry = () => {
      if (disposed || warmDesktopCaptureRetryTimerRef.current != null) {
        return;
      }
      warmDesktopCaptureRetryTimerRef.current = window.setTimeout(() => {
        warmDesktopCaptureRetryTimerRef.current = null;
        void startWarmDesktopCapture();
      }, WARM_DESKTOP_CAPTURE_RETRY_MS);
    };

    const startWarmDesktopCapture = async (): Promise<void> => {
      if (disposed || starting || warmDesktopCaptureReleaseRef.current) {
        return;
      }
      if (!canUseLocalMediaCapture()) {
        scheduleRetry();
        return;
      }
      const existing = sharedCapturesRef.current.get(captureKey);
      if (existing && isMediaStreamActive(existing.mediaStream)) {
        return;
      }
      if (existing) {
        releaseSharedCapture(captureKey);
      }

      starting = true;
      let displayStream: MediaStream | null = null;
      const startedAt = Date.now();
      const sourceLookupPayload = {
        streamId: warmRequest.streamId,
        streamType: warmRequest.streamType,
        displayId: warmRequest.displayId,
        captureSpeakerAudio: false,
      };
      try {
        const setDisplayMediaTarget =
          window.electronAPI?.setDisplayMediaTargetForStream ??
          (window.electronAPI?.invoke
            ? (((payload: typeof sourceLookupPayload) =>
                window.electronAPI!.invoke!(
                  'desktop-capture:set-display-media-target-for-stream',
                  payload
                )) as (payload: typeof sourceLookupPayload) => Promise<DesktopCaptureTargetResult>)
            : null);
        if (setDisplayMediaTarget && typeof navigator.mediaDevices.getDisplayMedia === 'function') {
          const targetResult = await setDisplayMediaTarget(sourceLookupPayload);
          if (targetResult?.success) {
            const resolutionHint = getCaptureResolutionHintFromSource(targetResult);
            displayStream = await navigator.mediaDevices.getDisplayMedia(
              buildDisplayMediaCaptureConstraints(false, 'desktop', resolutionHint)
            );
            const [warmTrack] = displayStream.getVideoTracks();
            logWebRtcHostInfo('Warm display media capture ready', {
              captureKey,
              resolutionHint,
              targetResult,
              track: summarizeVideoTrackQuality(warmTrack),
            });
          } else {
            console.warn('[RemoteDesktopWebRtcHost] Warm display media target failed', {
              captureKey,
              error: targetResult?.error ?? 'unknown',
            });
          }
        }

        if (!displayStream) {
          const sourceLookup =
            window.electronAPI?.getDesktopCaptureSourceForStream ??
            (window.electronAPI?.invoke
              ? (((payload: typeof sourceLookupPayload) =>
                  window.electronAPI!.invoke!(
                    'desktop-capture:get-source-id-for-stream',
                    payload
                  )) as (
                  payload: typeof sourceLookupPayload
                ) => Promise<DesktopCaptureSourceResult>)
              : null);
          const sourceResult = sourceLookup
            ? await sourceLookup(sourceLookupPayload)
            : ({ success: false, error: 'No desktop capture source lookup available' } as const);
          if (!sourceResult.success || !sourceResult.sourceId) {
            throw new Error(
              sourceResult.error || 'No desktop capture source found for warm stream'
            );
          }
          const resolutionHint = getCaptureResolutionHintFromSource(sourceResult);
          displayStream = await navigator.mediaDevices.getUserMedia(
            buildDesktopCaptureConstraints(sourceResult.sourceId, false, 'desktop', resolutionHint)
          );
          logWebRtcHostInfo('Warm source-id desktop capture ready', {
            captureKey,
            resolutionHint,
            sourceResult,
            track: summarizeVideoTrackQuality(displayStream.getVideoTracks()[0]),
          });
        }

        const [videoTrack] = displayStream.getVideoTracks();
        if (!videoTrack) {
          throw new Error('Warm desktop capture produced no video track');
        }
        videoTrack.contentHint = 'detail';
        const progress = await waitForNativeCaptureProgress(displayStream);
        if (!progress.ok) {
          const settings =
            typeof videoTrack.getSettings === 'function' ? videoTrack.getSettings() : {};
          const frameRate = getFiniteNumber(settings.frameRate);
          if (videoTrack.readyState !== 'live' || videoTrack.muted === true || frameRate === 0) {
            throw new Error('Warm desktop capture produced no frame progress');
          }
        }

        const release = registerSharedCapture(captureKey, displayStream, null);
        warmDesktopCaptureReleaseRef.current = () => {
          warmDesktopCaptureReleaseRef.current = null;
          release();
        };
        videoTrack.addEventListener(
          'ended',
          () => {
            console.warn('[RemoteDesktopWebRtcHost] Warm desktop capture track ended', {
              captureKey,
            });
            warmDesktopCaptureReleaseRef.current?.();
            scheduleRetry();
          },
          { once: true }
        );
        await reportWarmDesktopCaptureReady().catch(error => {
          console.warn('[RemoteDesktopWebRtcHost] Failed to report warm desktop capture ready', {
            captureKey,
            error,
          });
        });
        console.info('[RemoteDesktopWebRtcHost] Warm desktop capture ready', {
          captureKey,
          startupMs: Date.now() - startedAt,
          trackSettings:
            typeof videoTrack.getSettings === 'function' ? videoTrack.getSettings() : null,
        });
      } catch (error) {
        stopMediaStreamTracks(displayStream);
        const nativeErrorMessage = error instanceof Error ? error.message : String(error);
        console.warn('[RemoteDesktopWebRtcHost] Warm desktop capture failed', {
          captureKey,
          error: nativeErrorMessage,
        });
        scheduleRetry();
      } finally {
        starting = false;
      }
    };

    void startWarmDesktopCapture();
    return () => {
      disposed = true;
      clearRetryTimer();
      warmDesktopCaptureReleaseRef.current?.();
    };
  }, [registerSharedCapture, releaseSharedCapture]);

  const enqueueReliableInput = useCallback(
    (
      connection: ActiveWebRtcHostConnection,
      message: WebRtcInputMessage,
      currentSessionId: string,
      receivedAt?: number
    ) => {
      const queuedAt = Date.now();
      const initialAgeMs = getInputAgeMs(message, queuedAt);
      if (
        connection.inputQueueClosed ||
        (initialAgeMs != null && initialAgeMs > getRemoteDesktopInputMaxAgeMs(message.type))
      ) {
        return Promise.resolve();
      }
      if (connection.reliableInputPendingCount >= WEBRTC_RELIABLE_INPUT_MAX_PENDING) {
        if (shouldLogInputDebug()) {
          logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Dropped reliable input at queue bound', {
            type: message.type,
            seq: message.seq,
            inputDebugId: message.inputDebugId,
            queueDepth: connection.reliableInputPendingCount,
            streamId: connection.request.streamId,
            webrtcSessionId: connection.request.webrtcSessionId,
          });
        }
        return Promise.resolve();
      }
      connection.reliableInputPendingCount += 1;
      connection.reliableInputQueue = connection.reliableInputQueue
        .catch(() => {
          // Keep the queue alive after a prior failure.
        })
        .then(async () => {
          if (connection.inputQueueClosed) {
            return;
          }
          const dispatchStartedAt = Date.now();
          const inputAgeMs = getInputAgeMs(message, dispatchStartedAt);
          if (inputAgeMs != null && inputAgeMs > getRemoteDesktopInputMaxAgeMs(message.type)) {
            return;
          }
          let slowDispatchTimer: number | null = null;
          try {
            slowDispatchTimer = window.setTimeout(() => {
              console.warn('[RemoteDesktopWebRtcHost] Reliable input dispatch is still pending', {
                type: message.type,
                seq: message.seq,
                inputDebugId: message.inputDebugId,
                elapsedMs: WEBRTC_RELIABLE_INPUT_DISPATCH_TIMEOUT_MS,
                streamId: connection.request.streamId,
                webrtcSessionId: connection.request.webrtcSessionId,
              });
            }, WEBRTC_RELIABLE_INPUT_DISPATCH_TIMEOUT_MS);
            // Never release the per-connection queue while the underlying input is
            // still running. Promise.race timeouts let a second type/key dispatch
            // overlap the first under host load, which can reorder characters even
            // though the RTCDataChannel itself is ordered.
            await dispatchWebRtcInputMessage(
              message,
              currentSessionId,
              connection.agentId,
              connection.request
            );
          } finally {
            if (slowDispatchTimer != null) {
              window.clearTimeout(slowDispatchTimer);
            }
          }
          logWebRtcInputPerf(connection, message, {
            transport: 'reliable',
            sessionId: currentSessionId,
            queueMs: dispatchStartedAt - queuedAt,
            dispatchMs: Date.now() - dispatchStartedAt,
            receivedAgeMs: receivedAt ? Math.max(0, dispatchStartedAt - receivedAt) : undefined,
          });
        })
        .finally(() => {
          connection.reliableInputPendingCount = Math.max(
            0,
            connection.reliableInputPendingCount - 1
          );
        });
      return connection.reliableInputQueue;
    },
    []
  );

  const flushPendingTypeInput = useCallback(
    (connection: ActiveWebRtcHostConnection, force = false) => {
      if (connection.typeInputTimer != null) {
        window.clearTimeout(connection.typeInputTimer);
        connection.typeInputTimer = null;
      }
      const pending = connection.pendingTypeInputBatch;
      if (connection.typeInputDispatchesPending > 0 && !force) {
        return;
      }
      connection.pendingTypeInputBatch = null;
      if (!pending || pending.message.text.length === 0) {
        return;
      }
      connection.typeInputDispatchesPending += 1;
      void enqueueReliableInput(connection, pending.message, pending.sessionId, pending.receivedAt)
        .then(() => {
          if (shouldLogInputDebug()) {
            logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Dispatched batched type input', {
              length: pending.message.text.length,
              target: pending.message.target,
              sessionId: pending.sessionId,
              webrtcSessionId: connection.request.webrtcSessionId,
            });
          }
        })
        .catch(error => {
          console.warn('[RemoteDesktopWebRtcHost] Failed to dispatch batched type input', {
            target: pending.message.target,
            webrtcSessionId: connection.request.webrtcSessionId,
            error,
          });
        })
        .finally(() => {
          connection.typeInputDispatchesPending = Math.max(
            0,
            connection.typeInputDispatchesPending - 1
          );
          if (
            connection.typeInputDispatchesPending === 0 &&
            connection.pendingTypeInputBatch &&
            connection.typeInputTimer == null
          ) {
            connection.typeInputTimer = window.setTimeout(() => {
              connection.typeInputTimer = null;
              flushPendingTypeInput(connection);
            }, 0);
          }
        });
    },
    [enqueueReliableInput]
  );

  const flushPendingScrollInput = useCallback(
    (connection: ActiveWebRtcHostConnection, force = false) => {
      if (connection.scrollInputTimer != null) {
        window.clearTimeout(connection.scrollInputTimer);
        connection.scrollInputTimer = null;
      }
      const pending = connection.pendingScrollInputBatch;
      if (connection.scrollInputDispatchesPending > 0 && !force) {
        return;
      }
      connection.pendingScrollInputBatch = null;
      if (!pending) {
        return;
      }
      connection.scrollInputDispatchesPending += 1;
      void enqueueReliableInput(connection, pending.message, pending.sessionId, pending.receivedAt)
        .then(() => {
          if (shouldLogInputDebug()) {
            logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Dispatched batched scroll input', {
              deltaX: pending.message.deltaX ?? 0,
              deltaY: pending.message.deltaY ?? 0,
              target: pending.message.target,
              sessionId: pending.sessionId,
              webrtcSessionId: connection.request.webrtcSessionId,
            });
          }
        })
        .catch(error => {
          console.warn('[RemoteDesktopWebRtcHost] Failed to dispatch batched scroll input', {
            target: pending.message.target,
            webrtcSessionId: connection.request.webrtcSessionId,
            error,
          });
        })
        .finally(() => {
          connection.scrollInputDispatchesPending = Math.max(
            0,
            connection.scrollInputDispatchesPending - 1
          );
          if (
            connection.scrollInputDispatchesPending === 0 &&
            connection.pendingScrollInputBatch &&
            connection.scrollInputTimer == null
          ) {
            connection.scrollInputTimer = window.setTimeout(() => {
              connection.scrollInputTimer = null;
              flushPendingScrollInput(connection);
            }, 0);
          }
        });
    },
    [enqueueReliableInput]
  );

  const flushPendingBufferedInput = useCallback(
    (connection: ActiveWebRtcHostConnection) => {
      flushPendingTypeInput(connection, true);
      flushPendingScrollInput(connection, true);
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

  const flushPendingMoveInput = useCallback((connection: ActiveWebRtcHostConnection) => {
    if (connection.moveDispatchTimer != null) {
      window.clearTimeout(connection.moveDispatchTimer);
      connection.moveDispatchTimer = null;
    }
    const pending = connection.pendingMoveMessage;
    if (connection.moveInputInFlight) {
      return;
    }
    connection.pendingMoveMessage = null;
    if (!pending) {
      return;
    }
    const dispatchStartedAt = Date.now();
    connection.moveInputInFlight = true;
    void dispatchWebRtcInputMessage(
      pending.message,
      pending.sessionId,
      connection.agentId,
      connection.request
    )
      .then(() => {
        logWebRtcInputPerf(connection, pending.message, {
          transport: 'volatile',
          sessionId: pending.sessionId,
          dispatchMs: Date.now() - dispatchStartedAt,
          receivedAgeMs: Math.max(0, dispatchStartedAt - pending.receivedAt),
        });
        if (shouldLogInputDebug()) {
          logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Dispatched coalesced move input', {
            type: pending.message.type,
            target: pending.message.target,
            sessionId: pending.sessionId,
            webrtcSessionId: connection.request.webrtcSessionId,
          });
        }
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
        connection.moveInputInFlight = false;
        if (connection.pendingMoveMessage && connection.moveDispatchTimer == null) {
          connection.moveDispatchTimer = window.setTimeout(() => {
            connection.moveDispatchTimer = null;
            flushPendingMoveInput(connection);
          }, 0);
        }
      });
  }, []);

  const scheduleMoveDispatch = useCallback(
    (connection: ActiveWebRtcHostConnection) => {
      if (connection.moveDispatchTimer != null) {
        return;
      }
      connection.moveDispatchTimer = window.setTimeout(() => {
        flushPendingMoveInput(connection);
      }, WEBRTC_MOVE_INPUT_DISPATCH_DELAY_MS);
    },
    [flushPendingMoveInput]
  );

  const stopPendingSessionPolling = useCallback(() => {
    if (pendingSessionPollTimerRef.current != null) {
      window.clearTimeout(pendingSessionPollTimerRef.current);
      pendingSessionPollTimerRef.current = null;
    }
  }, []);

  const getNextDiscoveryPollDelay = useCallback((): number => {
    return resolveWebRtcDiscoveryPollDelayMs({
      hasActiveHosts: activeHostsRef.current.size > 0,
      isIsolatedHost:
        !sessionIdRef.current ||
        isIsolatedRemoteDesktopHostRenderer(typeof window === 'undefined' ? null : window.location),
      visibilityState: typeof document === 'undefined' ? null : document.visibilityState,
      emptyDiscoveryPollCount: emptyDiscoveryPollCountRef.current,
    });
  }, []);

  function isHostConnectionActive(connection: ActiveWebRtcHostConnection): boolean {
    const peerTransportConnected =
      ['connected', 'completed'].includes(connection.peer.iceConnectionState) &&
      ['connected'].includes(connection.peer.connectionState);
    const hasRecentHostActivity =
      connection.lastHostEventAt > 0 && Date.now() - connection.lastHostEventAt < 2500;
    const isInDisconnectedGracePeriod =
      connection.disconnectedAt != null &&
      Date.now() - connection.disconnectedAt < DISCONNECTED_GRACE_PERIOD_MS;
    return (
      !['failed', 'closed'].includes(connection.peer.connectionState) &&
      !['failed', 'closed'].includes(connection.peer.iceConnectionState) &&
      (peerTransportConnected || hasRecentHostActivity || isInDisconnectedGracePeriod)
    );
  }

  const startHostForRequest = useCallback(
    async (request: RemoteDesktopWebRtcRequest): Promise<boolean> => {
      if (!canRunLocalWebRtcHost()) {
        return false;
      }
      const mountedSessionId = sessionIdRef.current;
      const isIsolatedHost =
        !mountedSessionId ||
        isIsolatedRemoteDesktopHostRenderer(typeof window === 'undefined' ? null : window.location);
      if (
        !shouldHandlePushedRemoteDesktopWebRtcRequest({
          isIsolatedHost,
          mountedSessionId,
          requestChatSessionId: request.chatSessionId,
        })
      ) {
        if ((window as any).__AGLIT_DEBUG_WEBRTC__ === true) {
          logWebRtcHostDebug(
            '[RemoteDesktopWebRtcHost] Skipping pending request for different session',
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
      const currentSessionId = request.chatSessionId ?? sessionIdRef.current;
      if (!currentSessionId) {
        if ((window as any).__AGLIT_DEBUG_WEBRTC__ === true) {
          logWebRtcHostDebug(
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
      if (isDefaultSelfViewerSessionId(currentSessionId)) {
        console.warn('[RemoteDesktopWebRtcHost] Ignoring default self-viewer WebRTC session', {
          chatSessionId: currentSessionId,
          webrtcSessionId: request.webrtcSessionId,
          streamId: request.streamId,
          streamType: request.streamType,
          appId: request.appId,
        });
        return false;
      }
      if (!request?.webrtcSessionId || !request.streamId) {
        return false;
      }
      const existingConnection = activeHostsRef.current.get(request.webrtcSessionId);
      if (existingConnection && isHostConnectionActive(existingConnection)) {
        return true;
      }
      if (startingHostSessionIdsRef.current.has(request.webrtcSessionId)) {
        if ((window as any).__AGLIT_DEBUG_WEBRTC__ === true) {
          logWebRtcHostDebug(
            '[RemoteDesktopWebRtcHost] Skipping duplicate host start already in flight',
            {
              sessionId: currentSessionId,
              webrtcSessionId: request.webrtcSessionId,
              streamId: request.streamId,
            }
          );
        }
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
      recordFanoutHostConnectionPressure(request, currentSessionId);
      if (!canUseLocalMediaCapture() && !isPhysicalIosWebRtcRequest(request)) {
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
          : 'root-agent';
      if (activeAgentId === 'root-agent' && !request.agentId) {
        console.warn('[RemoteDesktopWebRtcHost] Starting WebRTC host without explicit agentId', {
          sessionId: currentSessionId,
          webrtcSessionId: request.webrtcSessionId,
          streamId: request.streamId,
        });
      }
      const hostToken = hostTokenRef.current + 1;
      hostTokenRef.current = hostToken;
      const normalizedRequest: RemoteDesktopWebRtcRequest = {
        ...request,
        createdAt: incomingRequestCreatedAt,
        chatSessionId: currentSessionId,
      };
      const hostStartRequestedAt = Date.now();
      startingHostSessionIdsRef.current.add(request.webrtcSessionId);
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
        const tryIpcFrameFallback = async (
          reason: string,
          resolutionHint?: DesktopCaptureResolutionHint
        ): Promise<{ ok: true } | { ok: false; error: string }> => {
          if (!isIpcFrameWebRtcFallbackEnabled()) {
            return { ok: false, error: 'Desktop WebRTC IPC frame fallback is disabled' };
          }
          stopMediaStreamTracks(displayStream);
          displayStream = null;
          mediaCleanup?.();
          mediaCleanup = null;
          try {
            const fallbackCapture = await createIpcFrameWebRtcMediaStream(normalizedRequest, {
              width: resolutionHint?.width,
              height: resolutionHint?.height,
              fps: DESKTOP_WEBRTC_IPC_FRAME_FALLBACK_FPS,
            });
            displayStream = fallbackCapture.mediaStream;
            mediaCleanup = fallbackCapture.cleanup;
            logWebRtcHostInfo('IPC frame WebRTC fallback ready', {
              sessionId: currentSessionId,
              webrtcSessionId: request.webrtcSessionId,
              streamId: request.streamId,
              reason,
              platform: navigator.platform,
              resolutionHint,
              videoTrackCount: displayStream.getVideoTracks().length,
              startupMs: Date.now() - hostStartRequestedAt,
            });
            return { ok: true };
          } catch (fallbackError) {
            const fallbackMessage =
              fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
            console.warn('[RemoteDesktopWebRtcHost] IPC frame WebRTC fallback failed', {
              sessionId: currentSessionId,
              webrtcSessionId: request.webrtcSessionId,
              streamId: request.streamId,
              reason,
              platform: navigator.platform,
              error: fallbackMessage,
            });
            return { ok: false, error: fallbackMessage };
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

        logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Starting host for request', {
          sessionId: currentSessionId,
          webrtcSessionId: request.webrtcSessionId,
          streamId: request.streamId,
          streamType: request.streamType,
          appId: request.appId,
          windowId: request.windowId,
          displayId: request.displayId,
          captureSpeakerAudio: request.captureSpeakerAudio === true,
          sendViewerMicrophoneAudio: request.sendViewerMicrophoneAudio === true,
          hostStartDelayMs: Date.now() - hostStartRequestedAt,
        });

        const captureKey = buildWebRtcCaptureTargetKey(normalizedRequest);
        const sharedCapture = acquireExistingSharedCapture(captureKey);
        if (sharedCapture) {
          displayStream = sharedCapture.mediaStream;
          mediaCleanup = sharedCapture.release;
        }

        if (!displayStream && normalizedRequest.registeredDeviceId &&
            normalizedRequest.registeredDeviceId !== normalizedRequest.primaryLaptopDeviceId) {
          const capture = await createRegisteredDeviceWebRtcCapture({
            registeredDeviceId: normalizedRequest.registeredDeviceId,
            workspaceId: normalizedRequest.workspaceId ?? '',
            primaryLaptopDeviceId: normalizedRequest.primaryLaptopDeviceId ?? '',
            agentId: normalizedRequest.agentId ?? '',
            chatSessionId: normalizedRequest.chatSessionId ?? '',
            webrtcSessionId: normalizedRequest.webrtcSessionId,
          });
          displayStream = capture.mediaStream;
          mediaCleanup = capture.cleanup;
        }

        if (!displayStream && isPhysicalIosWebRtcRequest(normalizedRequest)) {
          const physicalIosCapture = await createPhysicalIosWebRtcMediaStream(normalizedRequest);
          displayStream = physicalIosCapture.mediaStream;
          mediaCleanup = physicalIosCapture.cleanup;
          logWebRtcHostInfo('Physical iPhone WebRTC capture ready', {
            sessionId: currentSessionId,
            webrtcSessionId: request.webrtcSessionId,
            streamId: request.streamId,
            udid: physicalIosCapture.udid,
            startupMs: Date.now() - hostStartRequestedAt,
            videoTrackCount: displayStream.getVideoTracks().length,
          });
        }

        if (!displayStream && canUseLocalMediaCapture()) {
          const sourceLookupPayload = {
            streamId: request.streamId,
            streamType: request.streamType,
            appId: request.appId,
            appName: request.appName,
            windowId: request.windowId,
            windowTitle: request.windowTitle,
            displayId: request.displayId,
            captureSpeakerAudio: request.captureSpeakerAudio === true,
          };
          const setDisplayMediaTarget =
            typeof window !== 'undefined'
              ? (window.electronAPI?.setDisplayMediaTargetForStream ??
                (window.electronAPI?.invoke
                  ? (((payload: typeof sourceLookupPayload) =>
                      window.electronAPI!.invoke!(
                        'desktop-capture:set-display-media-target-for-stream',
                        payload
                      )) as (
                      payload: typeof sourceLookupPayload
                    ) => Promise<DesktopCaptureTargetResult>)
                  : null))
              : null;
          if (
            setDisplayMediaTarget &&
            typeof navigator.mediaDevices.getDisplayMedia === 'function'
          ) {
            let targetResult: DesktopCaptureTargetResult | null = null;
            let resolutionHint: Required<DesktopCaptureResolutionHint> | null = null;
            try {
              targetResult = await setDisplayMediaTarget(sourceLookupPayload);
              if (!targetResult?.success) {
                throw new Error(
                  targetResult?.error || 'Failed to register desktop display media target'
                );
              }
              const getDisplayMediaStartedAt = Date.now();
              resolutionHint = getCaptureResolutionHintFromSource(targetResult);
              displayStream = await withHostOperationTimeout(
                navigator.mediaDevices.getDisplayMedia(
                  buildDisplayMediaCaptureConstraints(
                    request.captureSpeakerAudio === true,
                    request.streamType,
                    resolutionHint
                  )
                ),
                DESKTOP_WEBRTC_DISPLAY_MEDIA_TIMEOUT_MS,
                `Timed out waiting for display media capture after ${DESKTOP_WEBRTC_DISPLAY_MEDIA_TIMEOUT_MS}ms`
              );
              const [displayMediaTrack] = displayStream.getVideoTracks();
              logWebRtcHostInfo('Display media desktop capture ready', {
                sessionId: currentSessionId,
                webrtcSessionId: request.webrtcSessionId,
                streamId: request.streamId,
                resolutionHint,
                targetResult,
                getDisplayMediaMs: Date.now() - getDisplayMediaStartedAt,
                startupMs: Date.now() - hostStartRequestedAt,
                videoTrackCount: displayStream.getVideoTracks().length,
                audioTrackCount: displayStream.getAudioTracks().length,
                requestedSpeakerAudio: request.captureSpeakerAudio === true,
                track: summarizeVideoTrackQuality(displayMediaTrack),
              });
              const displayMediaProgress = await waitForNativeCaptureProgress(displayStream);
              if (!displayMediaProgress.ok) {
                const fallbackReady = await tryIpcFrameFallback(
                  'display_media_no_progress',
                  resolutionHint ?? undefined
                );
                if (!fallbackReady.ok) {
                  console.warn(
                    '[RemoteDesktopWebRtcHost] Display media produced no frame progress',
                    {
                      sessionId: currentSessionId,
                      webrtcSessionId: request.webrtcSessionId,
                      streamId: request.streamId,
                      progress: displayMediaProgress,
                      track: summarizeVideoTrackQuality(displayMediaTrack),
                    }
                  );
                }
              }
            } catch (error) {
              stopMediaStreamTracks(displayStream);
              displayStream = null;
              const nativeMessage = error instanceof Error ? error.message : String(error);
              if (/could not start video source/i.test(nativeMessage)) {
                const fallbackReady = await tryIpcFrameFallback(
                  'display_media_video_source_failed',
                  resolutionHint ?? undefined
                );
                if (fallbackReady.ok) {
                  logWebRtcHostInfo('Recovered display media failure with IPC frame fallback', {
                    sessionId: currentSessionId,
                    webrtcSessionId: request.webrtcSessionId,
                    streamId: request.streamId,
                    streamType: request.streamType,
                    platform: navigator.platform,
                    error: nativeMessage,
                  });
                } else {
                  await reportHostError({
                    message: `Display media capture failed (${nativeMessage}); IPC frame fallback failed: ${fallbackReady.error}`,
                    code: 'ipc_frame_fallback_failed',
                    recoverable: true,
                  });
                }
              }
              console.warn(
                '[RemoteDesktopWebRtcHost] Display media capture failed; falling back to source-id capture',
                {
                  sessionId: currentSessionId,
                  webrtcSessionId: request.webrtcSessionId,
                  streamId: request.streamId,
                  streamType: request.streamType,
                  error: nativeMessage,
                }
              );
            }
          }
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
            captureSpeakerAudio: request.captureSpeakerAudio === true,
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
            const resolutionHint = getCaptureResolutionHintFromSource(sourceResult);
            try {
              const getUserMediaStartedAt = Date.now();
              displayStream = await withHostOperationTimeout(
                navigator.mediaDevices.getUserMedia(
                  buildDesktopCaptureConstraints(
                    sourceResult.sourceId,
                    request.captureSpeakerAudio === true,
                    request.streamType,
                    resolutionHint
                  )
                ),
                DESKTOP_WEBRTC_USER_MEDIA_TIMEOUT_MS,
                `Timed out waiting for native desktop capture after ${DESKTOP_WEBRTC_USER_MEDIA_TIMEOUT_MS}ms`
              );
              const [nativeTrack] = displayStream.getVideoTracks();
              let audioTracks = displayStream.getAudioTracks();
              if (
                request.captureSpeakerAudio === true &&
                audioTracks.length === 0 &&
                /mac/i.test(navigator.platform || '')
              ) {
                try {
                  const macVirtualAudioStream = await captureMacVirtualSystemAudio();
                  if (!macVirtualAudioStream) {
                    throw new Error('No macOS virtual/default audio input stream was available');
                  }
                  const [virtualAudioTrack] = macVirtualAudioStream.getAudioTracks();
                  if (virtualAudioTrack) {
                    displayStream.addTrack(virtualAudioTrack);
                    audioTracks = displayStream.getAudioTracks();
                    logWebRtcHostInfo('Attached macOS virtual system audio track', {
                      sessionId: currentSessionId,
                      webrtcSessionId: request.webrtcSessionId,
                      streamId: request.streamId,
                      audioTrackCount: audioTracks.length,
                      settings:
                        typeof virtualAudioTrack.getSettings === 'function'
                          ? virtualAudioTrack.getSettings()
                          : null,
                    });
                  } else {
                    stopMediaStreamTracks(macVirtualAudioStream);
                  }
                } catch (error) {
                  console.warn(
                    '[RemoteDesktopWebRtcHost] macOS virtual system audio capture failed',
                    {
                      sessionId: currentSessionId,
                      webrtcSessionId: request.webrtcSessionId,
                      streamId: request.streamId,
                      error: error instanceof Error ? error.message : String(error),
                    }
                  );
                }
              }
              const nativeProgress = await waitForNativeCaptureProgress(displayStream);
              logWebRtcHostInfo('Native desktop capture ready', {
                sessionId: currentSessionId,
                webrtcSessionId: request.webrtcSessionId,
                streamId: request.streamId,
                getUserMediaMs: Date.now() - getUserMediaStartedAt,
                startupMs: Date.now() - hostStartRequestedAt,
                trackReadyState: nativeTrack?.readyState ?? null,
                trackMuted: nativeTrack?.muted ?? null,
                audioTrackCount: audioTracks.length,
                requestedSpeakerAudio: request.captureSpeakerAudio === true,
                resolutionHint,
                progress: nativeProgress,
                track: summarizeVideoTrackQuality(nativeTrack),
              });
              if (request.captureSpeakerAudio === true && audioTracks.length === 0) {
                console.warn(
                  '[RemoteDesktopWebRtcHost] Speaker audio requested but no host audio track is available',
                  {
                    sessionId: currentSessionId,
                    webrtcSessionId: request.webrtcSessionId,
                    streamId: request.streamId,
                    streamType: request.streamType,
                    platform: navigator.platform,
                    reason:
                      'The captured MediaStream only contains video tracks, so the viewer speaker button has no remote audio to play.',
                  }
                );
              }
              const nativeTrackLive = nativeTrack?.readyState === 'live';
              const nativeTrackSettings =
                typeof nativeTrack?.getSettings === 'function' ? nativeTrack.getSettings() : {};
              const nativeTrackFrameRate = getFiniteNumber(nativeTrackSettings.frameRate);
              const nativeTrackLooksUsable =
                nativeTrackLive && nativeTrack?.muted !== true && nativeTrackFrameRate !== 0;
              if (!nativeProgress.ok && nativeTrackLooksUsable) {
                console.warn(
                  '[RemoteDesktopWebRtcHost] Native capture progress probe was slow; continuing with live track',
                  {
                    sessionId: currentSessionId,
                    webrtcSessionId: request.webrtcSessionId,
                    streamId: request.streamId,
                    progress: nativeProgress,
                    trackSettings: nativeTrackSettings,
                  }
                );
              }
              if (!nativeProgress.ok && !nativeTrackLooksUsable) {
                const fallbackReady = await tryIpcFrameFallback(
                  'native_capture_no_progress',
                  resolutionHint ?? undefined
                );
                if (!fallbackReady.ok) {
                  const message = `Native ${request.streamType ?? 'desktop'} WebRTC capture produced no frame progress`;
                  await reportHostError({
                    message: `${message}; IPC frame fallback failed: ${fallbackReady.error}`,
                    code: 'ipc_frame_fallback_failed',
                    recoverable: true,
                  });
                  throw new Error(message);
                }
              }
            } catch (error) {
              const fallbackReady = await tryIpcFrameFallback(
                'native_capture_failed',
                resolutionHint ?? undefined
              );
              if (fallbackReady.ok) {
                logWebRtcHostInfo('Recovered native capture failure with IPC frame fallback', {
                  sessionId: currentSessionId,
                  webrtcSessionId: request.webrtcSessionId,
                  streamId: request.streamId,
                  streamType: request.streamType,
                  platform: navigator.platform,
                  error: error instanceof Error ? error.message : String(error),
                });
              } else {
                const failurePayload = getRemoteDesktopHostFailurePayload(error);
                if (failurePayload?.permission === 'screen-recording') {
                  await reportHostError(failurePayload);
                  await requestScreenRecordingRecovery();
                  throw new Error(failurePayload.message);
                }
                const message =
                  error instanceof Error
                    ? error.message
                    : `Native ${request.streamType ?? 'desktop'} WebRTC capture failed`;
                await reportHostError({
                  message: `${message}; IPC frame fallback failed: ${fallbackReady.error}`,
                  code: 'ipc_frame_fallback_failed',
                  recoverable: true,
                });
                throw error;
              }
            }
          }

          if (!displayStream) {
            const message =
              sourceResult?.error ||
              `No native ${request.streamType ?? 'desktop'} WebRTC capture source found`;
            const fallbackReady = await tryIpcFrameFallback(
              'native_capture_source_unavailable',
              sourceResult
                ? (getCaptureResolutionHintFromSource(sourceResult) ?? undefined)
                : undefined
            );
            if (fallbackReady.ok) {
              logWebRtcHostInfo('Recovered missing native capture source with IPC frame fallback', {
                sessionId: currentSessionId,
                webrtcSessionId: request.webrtcSessionId,
                streamId: request.streamId,
                streamType: request.streamType,
                platform: navigator.platform,
                sourceError: message,
              });
            } else {
              await reportHostError({
                message: `${message}; IPC frame fallback failed: ${fallbackReady.error}`,
                code: 'ipc_frame_fallback_failed',
                recoverable: true,
              });
              throw new Error(message);
            }
          }
        }

        if (!displayStream) {
          throw new Error('No native WebRTC capture path available');
        }
        if (normalizedRequest.fanoutOnly === true) {
          const published = await ensureCloudflareWhipPublisher(
            captureKey,
            displayStream,
            mediaCleanup
          );
          if (!published) {
            throw new Error('Cloudflare Stream fanout is not configured for this host');
          }
          const invoke = getElectronInvoke();
          if (invoke) {
            void invoke('remote-desktop:webrtc-host-ready', {
              webrtcSessionId: request.webrtcSessionId,
              success: true,
            }).catch(() => {});
          }
          startingHostSessionIdsRef.current.delete(request.webrtcSessionId);
          logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Cloudflare WHIP fanout publisher ready', {
            sessionId: currentSessionId,
            streamId: request.streamId,
            captureKey,
            webrtcSessionId: request.webrtcSessionId,
          });
          return true;
        }
        if (!sharedCapture) {
          mediaCleanup = registerSharedCapture(captureKey, displayStream, mediaCleanup);
        }

        const iceServers = normalizeWebRtcIceServers(request.iceServers);
        logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Creating host peer connection', {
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
          perfStatsInFlight: false,
          lastInputReceivedAt: Date.now(),
          lastHostStatsSample: null,
          lastHostQualityPayload: null,
          stalledCaptureSampleCount: 0,
          recoveringStalledCapture: false,
          recoverStalledCapture: null,
          since: 0,
          token: hostToken,
          agentId: activeAgentId,
          lastHostEventAt: 0,
          disconnectedAt: null,
          pendingMoveMessage: null,
          moveDispatchTimer: null,
          moveInputInFlight: false,
          pendingTypeInputBatch: null,
          typeInputTimer: null,
          typeInputDispatchesPending: 0,
          pendingScrollInputBatch: null,
          scrollInputTimer: null,
          scrollInputDispatchesPending: 0,
          cursorMetadataChannel: null,
          cursorMetadataTimer: null,
          lastCursorMetadataMessage: null,
          cursorMetadataFailureCount: 0,
          reliableInputQueue: Promise.resolve(),
          reliableInputPendingCount: 0,
          inputQueueClosed: false,
          lastMoveInputPerfLogAt: 0,
          moveInputPerfBucket: {
            count: 0,
            maxInputAgeMs: 0,
            maxDispatchMs: 0,
            totalDispatchMs: 0,
          },
        };
        if (!normalizedRequest.streamType || normalizedRequest.streamType === 'desktop') {
          try {
            const cursorChannel = peer.createDataChannel(WEBRTC_HOST_CURSOR_CHANNEL_LABEL, {
              ordered: false,
              maxRetransmits: 0,
            });
            connection.cursorMetadataChannel = cursorChannel;
            cursorChannel.onopen = () =>
              startHostCursorMetadataPublisher(connection, cursorChannel);
            cursorChannel.onclose = () => {
              if (connection.cursorMetadataTimer != null) {
                window.clearInterval(connection.cursorMetadataTimer);
                connection.cursorMetadataTimer = null;
              }
            };
            cursorChannel.onerror = () => {
              if (connection.cursorMetadataTimer != null) {
                window.clearInterval(connection.cursorMetadataTimer);
                connection.cursorMetadataTimer = null;
              }
            };
          } catch (error) {
            console.warn(
              '[RemoteDesktopWebRtcHost] Failed to create host cursor metadata channel',
              {
                webrtcSessionId: request.webrtcSessionId,
                streamId: request.streamId,
                error,
              }
            );
          }
        }
        activeHostsRef.current.set(request.webrtcSessionId, connection);
        // Notify main process (and any awaiting connect handler) that the host peer is ready for this webrtcSessionId.
        // This allows the connectRemoteDesktopWebRtcHostHandler to await and return only after host setup, preventing
        // the viewer from sending offer before the host peer exists (race condition causing intermittent desktop stream failures).
        const invoke = getElectronInvoke();
        if (invoke) {
          void invoke('remote-desktop:webrtc-host-ready', {
            webrtcSessionId: request.webrtcSessionId,
            success: true,
          }).catch(() => {});
        }
        startingHostSessionIdsRef.current.delete(request.webrtcSessionId);
        connection.perfStatsTimer = window.setInterval(() => {
          void collectWebRtcHostPerfStatsWhenIdle(connection);
        }, WEBRTC_HOST_PERF_LOG_INTERVAL_MS);
        const reportPeerState = (
          connectionState: 'connected' | 'disconnected' | 'failed' | 'closed'
        ): void => {
          const invokePeerState = getElectronInvoke();
          if (!invokePeerState) {
            return;
          }
          void invokePeerState('remote-desktop:webrtc-peer-state', {
            webrtcSessionId: request.webrtcSessionId,
            connectionState,
          }).catch(() => {});
        };

        for (const track of displayStream.getVideoTracks()) {
          track.contentHint = 'detail';
          track.addEventListener(
            'ended',
            () => {
              const currentHost = activeHostsRef.current.get(request.webrtcSessionId);
              if (currentHost?.token !== hostToken || currentHost.peer !== peer) {
                return;
              }
              console.warn('[RemoteDesktopWebRtcHost] Capture track ended', {
                streamId: request.streamId,
                webrtcSessionId: request.webrtcSessionId,
              });
              reportPeerState('closed');
              markHostSessionClosed(request.webrtcSessionId);
              cleanupHostConnection(request.webrtcSessionId);
            },
            { once: true }
          );
        }

        let disconnectedCleanupTimer: number | null = null;
        let hostCandidateCount = 0;
        let viewerCandidateCount = 0;
        let consecutiveHostEventPollFailures = 0;
        const pendingViewerIceCandidates: RTCIceCandidateInit[] = [];
        const openInputChannels = new Set<RTCDataChannel>();
        const isCurrentHost = () =>
          activeHostsRef.current.get(request.webrtcSessionId)?.token === hostToken &&
          activeHostsRef.current.get(request.webrtcSessionId)?.peer === peer;
        const stopHostForCurrentRequest = (options?: { markSessionClosed?: boolean }) => {
          if (disconnectedCleanupTimer != null) {
            window.clearTimeout(disconnectedCleanupTimer);
            disconnectedCleanupTimer = null;
          }
          if (options?.markSessionClosed === true) {
            markHostSessionClosed(request.webrtcSessionId);
          }
          if (!isCurrentHost()) {
            return;
          }
          cleanupHostConnection(request.webrtcSessionId);
        };
        const replaceCurrentVideoWithIpcFrameFallback = async (
          reason: string,
          resolutionHint?: DesktopCaptureResolutionHint
        ): Promise<{ ok: true } | { ok: false; error: string }> => {
          if (!isCurrentHost()) {
            return { ok: false, error: 'Host connection is no longer current' };
          }
          try {
            const fallbackCapture = await createIpcFrameWebRtcMediaStream(normalizedRequest, {
              width: resolutionHint?.width,
              height: resolutionHint?.height,
              fps: DESKTOP_WEBRTC_IPC_FRAME_FALLBACK_FPS,
            });
            const [fallbackVideoTrack] = fallbackCapture.mediaStream.getVideoTracks();
            if (!fallbackVideoTrack) {
              fallbackCapture.cleanup();
              return { ok: false, error: 'IPC frame fallback returned no video track' };
            }
            fallbackVideoTrack.contentHint = 'detail';
            const videoSenders = peer.getSenders().filter(sender => sender.track?.kind === 'video');
            if (videoSenders.length === 0) {
              fallbackCapture.cleanup();
              return { ok: false, error: 'No video sender was available for fallback replacement' };
            }
            await Promise.all(videoSenders.map(sender => sender.replaceTrack(fallbackVideoTrack)));
            const previousStream = displayStream;
            const previousCleanup = mediaCleanup;
            displayStream = fallbackCapture.mediaStream;
            mediaCleanup = () => {
              fallbackCapture.cleanup();
              previousCleanup?.();
            };
            for (const oldTrack of previousStream?.getVideoTracks() ?? []) {
              if (oldTrack !== fallbackVideoTrack) {
                oldTrack.stop();
              }
            }
            logWebRtcHostInfo('Recovered stalled native capture with IPC frame fallback', {
              sessionId: currentSessionId,
              webrtcSessionId: request.webrtcSessionId,
              streamId: request.streamId,
              reason,
              resolutionHint,
              replacedSenderCount: videoSenders.length,
            });
            return { ok: true };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.warn(
              '[RemoteDesktopWebRtcHost] Failed to replace stalled capture with fallback',
              {
                sessionId: currentSessionId,
                webrtcSessionId: request.webrtcSessionId,
                streamId: request.streamId,
                reason,
                error: message,
              }
            );
            return { ok: false, error: message };
          }
        };
        const markDisconnectedGraceStarted = () => {
          if (connection.disconnectedAt == null) {
            connection.disconnectedAt = Date.now();
          }
        };
        const clearDisconnectedGrace = () => {
          connection.disconnectedAt = null;
          if (disconnectedCleanupTimer != null) {
            window.clearTimeout(disconnectedCleanupTimer);
            disconnectedCleanupTimer = null;
          }
        };
        connection.recoverStalledCapture = (reason, payload) => {
          if (!isCurrentHost()) {
            return;
          }
          const resolutionHint =
            typeof payload?.trackSettings === 'object' && payload.trackSettings !== null
              ? {
                  width: getFiniteNumber((payload.trackSettings as MediaTrackSettings).width),
                  height: getFiniteNumber((payload.trackSettings as MediaTrackSettings).height),
                }
              : undefined;
          void replaceCurrentVideoWithIpcFrameFallback(reason, resolutionHint).then(result => {
            if (!isCurrentHost()) {
              return;
            }
            if (result.ok) {
              connection.recoveringStalledCapture = false;
              return;
            }
            void reportHostError({
              message: `Native ${request.streamType ?? 'desktop'} WebRTC capture stalled; IPC frame fallback failed: ${result.error}`,
              code: 'ipc_frame_fallback_failed',
              recoverable: true,
            }).catch(() => {});
            console.warn(
              '[RemoteDesktopWebRtcHost] Closing stalled host session after fallback failed',
              {
                sessionId: currentSessionId,
                streamId: request.streamId,
                webrtcSessionId: request.webrtcSessionId,
                reason,
                fallbackError: result.error,
                ...payload,
              }
            );
            stopHostForCurrentRequest({ markSessionClosed: true });
          });
        };
        for (const track of displayStream.getVideoTracks()) {
          track.addEventListener('mute', () => {
            window.setTimeout(() => {
              if (
                !isCurrentHost() ||
                track.readyState !== 'live' ||
                track.muted !== true ||
                connection.recoveringStalledCapture
              ) {
                return;
              }
              connection.recoveringStalledCapture = true;
              connection.recoverStalledCapture?.('muted-capture-track', {
                streamId: request.streamId,
                webrtcSessionId: request.webrtcSessionId,
                trackReadyState: track.readyState,
                trackMuted: track.muted,
                trackSettings: typeof track.getSettings === 'function' ? track.getSettings() : null,
              });
            }, WEBRTC_HOST_MUTED_CAPTURE_RECOVERY_DELAY_MS);
          });
        }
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
            logWebRtcHostDebug('[RemoteDesktopWebRtcHost] ICE gathering state changed', {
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
            logWebRtcHostDebug('[RemoteDesktopWebRtcHost] ICE connection state changed', {
              streamId: request.streamId,
              webrtcSessionId: request.webrtcSessionId,
              iceConnectionState: peer.iceConnectionState,
            });
          }
          if (peer.iceConnectionState === 'failed' || peer.iceConnectionState === 'disconnected') {
            if (peer.iceConnectionState === 'disconnected') {
              markDisconnectedGraceStarted();
            }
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
          if (
            ['connected', 'completed'].includes(peer.iceConnectionState) &&
            peer.connectionState !== 'disconnected'
          ) {
            clearDisconnectedGrace();
          }
        };

        peer.onconnectionstatechange = () => {
          if (!isCurrentHost()) {
            return;
          }
          if ((window as any).__AGLIT_DEBUG_WEBRTC__ === true) {
            logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Peer connection state changed', {
              streamId: request.streamId,
              webrtcSessionId: request.webrtcSessionId,
              connectionState: peer.connectionState,
            });
          }
          if (peer.connectionState === 'connected') {
            reportPeerState('connected');
            clearDisconnectedGrace();
            return;
          }
          if (peer.connectionState === 'disconnected') {
            markDisconnectedGraceStarted();
            if (disconnectedCleanupTimer == null) {
              disconnectedCleanupTimer = window.setTimeout(() => {
                disconnectedCleanupTimer = null;
                const releaseState = resolveRemoteDesktopPeerPinReleaseState({
                  connectionState: peer.connectionState,
                  disconnectedGraceExpired: true,
                });
                if (isCurrentHost() && releaseState) {
                  // Keep the supervisor pin during transient ICE loss. Releasing it before
                  // the recovery grace expires lets a concurrent rollout reap this host.
                  reportPeerState(releaseState);
                  stopHostForCurrentRequest();
                }
              }, DISCONNECTED_GRACE_PERIOD_MS);
            }
            return;
          }
          const releaseState = resolveRemoteDesktopPeerPinReleaseState({
            connectionState: peer.connectionState,
          });
          if (releaseState) {
            reportPeerState(releaseState);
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
          const markChannelOpen = () => {
            if (isCurrentHost()) {
              openInputChannels.add(channel);
              logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Input data channel opened', {
                label: channel.label,
                webrtcSessionId: request.webrtcSessionId,
                streamId: request.streamId,
                readyState: channel.readyState,
                iceConnectionState: peer.iceConnectionState,
                connectionState: peer.connectionState,
              });
            }
          };
          if (channel.readyState === 'open') {
            markChannelOpen();
          }
          channel.onopen = markChannelOpen;
          channel.onclose = () => {
            openInputChannels.delete(channel);
            console.warn('[RemoteDesktopWebRtcHost] Input data channel closed', {
              label: channel.label,
              webrtcSessionId: request.webrtcSessionId,
              streamId: request.streamId,
              iceConnectionState: peer.iceConnectionState,
              connectionState: peer.connectionState,
            });
          };
          channel.onerror = () => {
            console.warn('[RemoteDesktopWebRtcHost] Input data channel error', {
              label: channel.label,
              webrtcSessionId: request.webrtcSessionId,
              streamId: request.streamId,
              readyState: channel.readyState,
              bufferedAmount: channel.bufferedAmount,
              iceConnectionState: peer.iceConnectionState,
              connectionState: peer.connectionState,
            });
            // Data channel errors are not a capture failure. Let the peer connection's normal
            // disconnected/failed handlers decide lifecycle so input bursts cannot tear down video.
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
            if (!isWebRtcInputTargetForRequest(parsed.target, request, currentSessionId)) {
              console.warn('[RemoteDesktopWebRtcHost] Ignoring cross-scope input message', {
                label: channel.label,
                type: parsed.type,
                receivedTarget: parsed.target,
                expected: {
                  chatSessionId: request.chatSessionId ?? currentSessionId,
                  streamId: request.streamId,
                  webrtcSessionId: request.webrtcSessionId,
                  streamType: request.streamType ?? 'desktop',
                  displayId: request.displayId,
                  appId: request.appId,
                  windowId: request.windowId,
                },
              });
              return;
            }
            // Hot path: do not log every input message (keys, moves, clicks). Logging
            // (incl. object serialization) adds latency and makes mouse/typing feel laggy.
            // Re-enable only behind a debug flag for diagnostics.
            const receivedAt = Date.now();
            connection.lastInputReceivedAt = receivedAt;
            if (parsed.type === 'move' || parsed.type === 'mouseDrag') {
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
                areWebRtcInputTargetsEqual(pending.message.target, parsed.target) &&
                pending.message.sensitive !== true &&
                parsed.sensitive !== true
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
            // Preserve the final pointer position before ordered button/key boundaries while
            // still allowing intermediate move/drag samples to be coalesced and dropped.
            flushPendingMoveInput(connection);
            flushPendingBufferedInput(connection);
            void enqueueReliableInput(connection, parsed, currentSessionId, receivedAt)
              .then(() => {
                if (shouldLogInputDebug()) {
                  logWebRtcHostDebug(
                    '[RemoteDesktopWebRtcHost] Dispatched reliable input message',
                    {
                      label: channel.label,
                      type: parsed.type,
                      target: parsed.target,
                      sessionId: currentSessionId,
                      webrtcSessionId: request.webrtcSessionId,
                    }
                  );
                }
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

        peer.ontrack = event => {
          if (!isCurrentHost()) {
            return;
          }
          if (event.track.kind !== 'audio') {
            return;
          }
          logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Received viewer audio track', {
            sessionId: currentSessionId,
            streamId: request.streamId,
            webrtcSessionId: request.webrtcSessionId,
            trackReadyState: event.track.readyState,
            streamCount: event.streams.length,
            enabled: event.track.enabled,
          });
          event.track.addEventListener(
            'ended',
            () => {
              logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Viewer audio track ended', {
                sessionId: currentSessionId,
                streamId: request.streamId,
                webrtcSessionId: request.webrtcSessionId,
              });
            },
            { once: true }
          );
        };

        const hostTracks = displayStream.getTracks();
        logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Adding host media tracks to peer', {
          sessionId: currentSessionId,
          streamId: request.streamId,
          webrtcSessionId: request.webrtcSessionId,
          trackCount: hostTracks.length,
          audioTrackCount: displayStream.getAudioTracks().length,
          videoTrackCount: displayStream.getVideoTracks().length,
          tracks: hostTracks.map(track => ({
            kind: track.kind,
            enabled: track.enabled,
            muted: track.muted,
            readyState: track.readyState,
            settings: typeof track.getSettings === 'function' ? track.getSettings() : null,
          })),
        });
        for (const track of hostTracks) {
          peer.addTrack(track, displayStream);
        }
        applyDesktopVideoSenderQualityProfile(peer);

        peer.onicecandidate = event => {
          if (!event.candidate) {
            logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Finished emitting host ICE candidates', {
              streamId: request.streamId,
              webrtcSessionId: request.webrtcSessionId,
              hostCandidateCount,
            });
            return;
          }
          hostCandidateCount += 1;
          logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Emitting host ICE candidate', {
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
            const eventsPayload = payload as LocalWebRtcEventsResult | null | undefined;
            const events = Array.isArray(eventsPayload?.events) ? eventsPayload.events : [];
            consecutiveHostEventPollFailures = 0;
            const viewerLastSeenAt =
              typeof eventsPayload?.session?.viewerLastSeenAt === 'number'
                ? eventsPayload.session.viewerLastSeenAt
                : null;
            const viewerHeartbeatAgeMs =
              viewerLastSeenAt != null ? Date.now() - viewerLastSeenAt : null;
            if (
              eventsPayload?.session?.hasAnswer === true &&
              viewerHeartbeatAgeMs != null &&
              viewerHeartbeatAgeMs > WEBRTC_VIEWER_HEARTBEAT_STALE_MS
            ) {
              console.warn('[RemoteDesktopWebRtcHost] Closing host for stale viewer heartbeat', {
                sessionId: currentSessionId,
                streamId: request.streamId,
                webrtcSessionId: request.webrtcSessionId,
                viewerLastSeenAt,
                viewerHeartbeatAgeMs,
                staleThresholdMs: WEBRTC_VIEWER_HEARTBEAT_STALE_MS,
                iceConnectionState: peer.iceConnectionState,
                connectionState: peer.connectionState,
              });
              stopHostForCurrentRequest({ markSessionClosed: true });
              return;
            }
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
                const answerStartedAt = Date.now();
                const offerReceivedAt = answerStartedAt;
                const answerSdp = await withHostOperationTimeout(
                  (async () => {
                    await peer.setRemoteDescription({
                      type: 'offer',
                      sdp: String(event.payload.sdp),
                    });
                    await flushPendingViewerIceCandidates();
                    const answer = await peer.createAnswer();
                    await peer.setLocalDescription(answer);
                    await waitForIceGatheringComplete(peer, {
                      timeoutMs: WEBRTC_HOST_ANSWER_ICE_GATHERING_TIMEOUT_MS,
                      resolveOnFirstCandidate: true,
                      sessionId: currentSessionId,
                      streamId: request.streamId,
                      webrtcSessionId: request.webrtcSessionId,
                    });
                    return peer.localDescription?.sdp ?? answer.sdp ?? '';
                  })(),
                  WEBRTC_HOST_ANSWER_TIMEOUT_MS,
                  'Timed out creating WebRTC host answer'
                );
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
                logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Host answer submitted', {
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
                logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Applying viewer ICE candidate', {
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
                logWebRtcHostDebug(
                  '[RemoteDesktopWebRtcHost] Stopping host poller for closed session',
                  {
                    streamId: request.streamId,
                    webrtcSessionId: request.webrtcSessionId,
                    consecutiveSessionNotFoundPolls,
                    error: getErrorSummary(error),
                  }
                );
                stopHostForCurrentRequest({ markSessionClosed: true });
              }
            } else {
              consecutiveSessionNotFoundPolls = 0;
              consecutiveHostEventPollFailures += 1;
              const retryDelayMs = Math.min(
                HOST_EVENT_POLL_FAILURE_MAX_DELAY_MS,
                HOST_EVENT_POLL_FAILURE_BASE_DELAY_MS * consecutiveHostEventPollFailures
              );
              nextPollDelayMs = retryDelayMs;
              const activeConnection = isHostConnectionActive(connection);
              console.warn('[RemoteDesktopWebRtcHost] Failed polling host events; retrying:', {
                streamId: request.streamId,
                webrtcSessionId: request.webrtcSessionId,
                consecutiveHostEventPollFailures,
                retryDelayMs,
                activeConnection,
                connectionState: peer.connectionState,
                iceConnectionState: peer.iceConnectionState,
                error: getErrorSummary(error),
              });
              if (
                activeConnection &&
                consecutiveHostEventPollFailures < HOST_EVENT_POLL_FAILURE_LIMIT
              ) {
                return;
              }
              if (!hostErrorReported) {
                const message =
                  error instanceof Error && error.message.trim().length > 0
                    ? error.message
                    : 'Failed to process WebRTC host events';
                await reportHostError({
                  message,
                  code: 'host-event-processing-failed',
                  recoverable: true,
                });
              }
              stopHostForCurrentRequest();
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
        startingHostSessionIdsRef.current.delete(request.webrtcSessionId);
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
      flushPendingMoveInput,
      flushPendingScrollInput,
      flushPendingTypeInput,
      markHostSessionClosed,
      recordFanoutHostConnectionPressure,
      ensureCloudflareWhipPublisher,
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
          const chatSessionId = String(sessionRecord?.chatSessionId ?? '');
          if (isDefaultSelfViewerSessionId(chatSessionId)) {
            nextDiscoverySince = Math.max(nextDiscoverySince, discoveryTimestamp);
            continue;
          }
          const sessionAgeMs = createdAt > 0 ? Date.now() - createdAt : 0;
          const isFreshPendingSession =
            createdAt <= 0 || sessionAgeMs <= PENDING_WEBRTC_SESSION_RETRY_TTL_MS;
          if (closedHostSessionIdsRef.current.has(sessionKey)) {
            nextDiscoverySince = Math.max(nextDiscoverySince, discoveryTimestamp);
            continue;
          }
          if (!isFreshPendingSession) {
            if ((window as any).__AGLIT_DEBUG_WEBRTC__ === true) {
              logWebRtcHostDebug(
                '[RemoteDesktopWebRtcHost] Skipping stale pending WebRTC session',
                {
                  sessionId: sessionKey,
                  chatSessionId: sessionRecord?.chatSessionId,
                  streamId: sessionRecord?.streamId,
                  ageMs: sessionAgeMs,
                }
              );
            }
            nextDiscoverySince = Math.max(nextDiscoverySince, discoveryTimestamp);
            continue;
          }
          if (seenPendingSessionIdsRef.current.has(sessionKey)) {
            if (isSessionActivelyHandled(sessionKey)) {
              nextDiscoverySince = Math.max(nextDiscoverySince, discoveryTimestamp);
              continue;
            }
            if (sessionRecord?.hasAnswer === true) {
              nextDiscoverySince = Math.max(nextDiscoverySince, discoveryTimestamp);
              continue;
            }
            if ((window as any).__AGLIT_DEBUG_WEBRTC__ === true) {
              logWebRtcHostDebug(
                '[RemoteDesktopWebRtcHost] Retrying previously seen unanswered WebRTC session',
                {
                  sessionId: sessionKey,
                  chatSessionId: sessionRecord?.chatSessionId,
                  streamId: sessionRecord?.streamId,
                  ageMs: sessionAgeMs,
                }
              );
            }
          }
          const request: RemoteDesktopWebRtcRequest = {
            registeredDeviceId: sessionRecord.target?.registeredDeviceId,
            workspaceId: sessionRecord.target?.workspaceId,
            primaryLaptopDeviceId: sessionRecord.target?.primaryLaptopDeviceId,
            streamId: String(sessionRecord?.streamId ?? ''),
            webrtcSessionId: sessionKey,
            chatSessionId,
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
            captureSpeakerAudio:
              typeof (sessionRecord?.target as any)?.captureSpeakerAudio === 'boolean'
                ? (sessionRecord?.target as any).captureSpeakerAudio
                : undefined,
            sendViewerMicrophoneAudio:
              typeof (sessionRecord?.target as any)?.sendViewerMicrophoneAudio === 'boolean'
                ? (sessionRecord?.target as any).sendViewerMicrophoneAudio
                : undefined,
            fanoutOnly:
              typeof (sessionRecord?.target as any)?.fanoutOnly === 'boolean'
                ? (sessionRecord?.target as any).fanoutOnly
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
            nextDiscoverySince = Math.max(nextDiscoverySince, discoveryTimestamp);
            continue;
          }
          if (request.streamId && request.webrtcSessionId) {
            const handled = await startHostForRequest(request);
            if (handled) {
              seenPendingSessionIdsRef.current.add(sessionKey);
              nextDiscoverySince = Math.max(nextDiscoverySince, discoveryTimestamp);
            }
          } else {
            nextDiscoverySince = Math.max(nextDiscoverySince, discoveryTimestamp);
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
      logWebRtcHostDebug(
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
    if (!canRunLocalWebRtcHost()) {
      return;
    }
    const requestForegroundPoll = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      requestPendingSessionPolling();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        requestForegroundPoll();
      }
    };

    window.addEventListener('focus', requestForegroundPoll);
    window.addEventListener('pageshow', requestForegroundPoll);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('focus', requestForegroundPoll);
      window.removeEventListener('pageshow', requestForegroundPoll);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [requestPendingSessionPolling]);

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
      void startHostForRequest(data).then(handled => {
        if (handled) {
          seenPendingSessionIdsRef.current.add(data.webrtcSessionId);
        }
      });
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
      const isIsolatedHost =
        !currentSessionId ||
        isIsolatedRemoteDesktopHostRenderer(typeof window === 'undefined' ? null : window.location);
      if (
        !shouldHandlePushedRemoteDesktopWebRtcRequest({
          isIsolatedHost,
          mountedSessionId: currentSessionId,
          requestChatSessionId: targetSessionId,
        })
      ) {
        return;
      }
      const data = event.detail?.data as RemoteDesktopWebRtcRequest | undefined;
      if (!data?.webrtcSessionId || !data?.streamId) {
        return;
      }
      emptyDiscoveryPollCountRef.current = 0;
      void startHostForRequest(data).then(handled => {
        if (handled) {
          seenPendingSessionIdsRef.current.add(data.webrtcSessionId);
        }
      });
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
      for (const captureKey of Array.from(cloudflareWhipPublishersRef.current.keys())) {
        stopCloudflareWhipPublisher(captureKey);
      }
      stopPendingSessionPolling();
    };
  }, [cleanupPeer, stopCloudflareWhipPublisher, stopPendingSessionPolling]);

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
        activeRequests: Array.from(activeHostsRef.current.values()).map(connection => {
          const videoTrack = connection.mediaStream.getVideoTracks()[0] ?? null;
          const videoSender = connection.peer
            .getSenders()
            .find(sender => sender.track?.kind === 'video');
          return {
            webrtcSessionId: connection.request.webrtcSessionId,
            chatSessionId: connection.request.chatSessionId,
            streamId: connection.request.streamId,
            streamType: connection.request.streamType,
            connectionState: connection.peer.connectionState,
            iceConnectionState: connection.peer.iceConnectionState,
            lastHostEventAt: connection.lastHostEventAt,
            captureSettings:
              typeof videoTrack?.getSettings === 'function' ? videoTrack.getSettings() : null,
            senderEncodings: videoSender?.getParameters().encodings ?? null,
            lastHostQuality: connection.lastHostQualityPayload,
          };
        }),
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
