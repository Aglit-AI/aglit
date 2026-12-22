import { DESKTOP_VIDEO_DEMAND, desktopEncodingLimit } from './live-stream/desktopVideoDemand';
import { readVoiceScreen } from './voiceScreen';
import { DesktopCaptureRegistry, withOwnedDesktopCaptureTimeout, type SharedDesktopCapture } from './remoteDesktopCaptureOwnership';
import { acquireDesktopDisplayMedia, DesktopDisplayMediaPendingError, isDesktopDisplayMediaAcquisitionPending } from './desktopDisplayMediaAcquisition';
import { measureRemoteInputDelayMs } from '../../../../desktop-app/shared/remote-media/remoteInputClock';
import { requireDirectWebRtcMedia } from '../../../../desktop-app/shared/remote-media/remote-media-transport-policy';
import { useCallback, useEffect, useRef } from 'react';

import { RuntimeApiEndpoint } from '@aglit-ai/types';

import { getRuntimeAPI } from '../../api/runtime-api';
import { getRemoteDesktopInputMaxAgeMs } from './live-stream/cloudflareRealtimeReconnectPolicy';
import {
  REMOTE_DESKTOP_MEDIA_PROFILE,
  preferLowLatencyDesktopPublisherCodecs,
  remoteDesktopScaleResolutionDownBy,
} from './live-stream/remoteDesktopMediaProfile';
import {
  WEBRTC_FIRST_ICE_CANDIDATE_TIMEOUT_MS,
  WEBRTC_HOST_CURSOR_CHANNEL_LABEL,
  WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL,
  WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL,
  type WebRtcHostCursorMessage,
  type WebRtcInputMessage,
  type WebRtcInputMouseButtonMessage,
  classifyWebRtcCandidatePair,
  createWebRtcPeerConnectionConfiguration,
  filterWebRtcDesktopIceCandidate,
  filterWebRtcDesktopIceSdp,
  readWebRtcDesktopIceAttemptFromOffer,
  type WebRtcDesktopIceAttempt,
  watchWebRtcTailnetPath,
  formatWebRtcDebugPayload,
  getWebRtcSelectedCandidatePairs,
  isWebRtcHostCursorShape,
  isWebRtcInputMessage,
  normalizeWebRtcIceServers,
  summarizeWebRtcIceCandidate,
  summarizeWebRtcIceServers,
  summarizeWebRtcSelectedCandidatePairs,
  waitForIceGatheringComplete,
} from './live-stream/webRtcLiveStreamShared';
import { publishWebRtcQualityDebugState } from './live-stream/webRtcQualityDebugState';
import { collectWebRtcAudioQualityStats } from './live-stream/webRtcAudioQualityStats';
import {
  attachRemoteAudioTrack,
  type MicrophoneCableSetupResult,
  stopRemoteAudioPlayback,
} from './live-stream/webRtcRemoteAudioPlayback';
import { nextWebRtcHttpSignalingPollDelayMs } from './live-stream/webRtcSignalingPollDelay';
import { createRegisteredDeviceWebRtcCapture } from './registeredDeviceWebRtcCapture';
import { createScreenControlAudioTrack } from './nativeScreenControlAudio';
import { createScreenControlVideoTrack } from './nativeScreenControlVideo';
import {
  DIRECT_DESKTOP_STANDBY_CHANNEL,
  DIRECT_DESKTOP_STANDBY_MS,
} from './live-stream/directDesktopStandby';
import { isCursorFreeNativeVideoTrack } from './registeredDeviceNativeVideo';
import {
  REMOTE_DESKTOP_HOST_DEFAULT_SESSION_ID,
  isDefaultSelfViewerSessionId,
  isIsolatedRemoteDesktopHostRenderer,
} from './remoteDesktopSessionIds';
import { buildWebRtcCaptureTargetKey } from './remoteDesktopWebRtcCaptureKey';
import { StreamCollaborationRoom } from '../../../../desktop-app/shared/remote-media/streamCollaboration';
import {
  finishRemoteDesktopHostOnTerminalPeer,
  resolveRemoteDesktopPeerPinReleaseState,
  shouldHandlePushedRemoteDesktopWebRtcRequest,
} from './remoteDesktopWebRtcHostLifecycle';
import { shouldCollectRemoteDesktopHostStats } from './remoteDesktopWebRtcHostStats';
import { WEB_AUTHN_CHANNEL_LABEL } from '../../../../desktop-app/shared/auth/desktop-webauthn-protocol';
import { attachDesktopWebAuthnHost } from './desktopWebAuthnHost';

type RemoteDesktopWebRtcRequest = {
  hostAttemptId?: string;
  viewerEmail?: string;
  registeredDeviceId?: string;
  primaryLaptopDeviceId?: string;
  streamId: string;
  webrtcSessionId: string;
  chatSessionId?: string;
  employeeId?: string;
  iceServers?: RTCIceServer[];
  tailnetOnly?: boolean;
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
    viewerEmail?: string;
    sessionId?: string;
    chatSessionId?: string;
    employeeId?: string;
    streamId?: string;
    createdAt?: number;
    updatedAt?: number;
    discoveryUpdatedAt?: number;
    hasAnswer?: boolean;
    iceServers?: RTCIceServer[];
    tailnetOnly?: boolean;
    target?: {
      registeredDeviceId?: string;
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
> & { captureConsentRequestId?: string };

/** Completion only releases the source-held main-process watch for this request. */
const withDisplayMediaConsent = async <T,>(target: DesktopCaptureTargetResult | null,
  acquire: () => Promise<T>): Promise<T> => {
  try { return await acquire(); }
  finally {
    if (target?.captureConsentRequestId) {
      try { await window.electronAPI?.completeDisplayMediaCapture?.({ requestId: target.captureConsentRequestId }); }
      catch { console.warn('[RemoteDesktopWebRtcHost] Native capture consent cleanup failed'); }
    }
  }
};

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
  permission?: 'screen-recording' | 'system-audio';
  openedSettings?: boolean;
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
  webAuthnCleanup: (() => void) | null;
  tailnetGuardCleanup?: () => void;
  request: RemoteDesktopWebRtcRequest;
  peer: RTCPeerConnection;
  mediaStream: MediaStream;
  mediaCleanup: (() => void) | null;
  retainedAudioCaptureCleanup: (() => void) | null;
  viewerAudioElement: HTMLAudioElement | null;
  pollTimer: number | null;
  perfStatsTimer: number | null;
  transportQualityTimer: number | null;
  selectedMediaRoute: { sampledAt: number; route: 'direct' | 'turn' } | null;
  perfStatsInFlight: boolean;
  lastInputReceivedAt: number;
  lastVolatileMotionAtMs: number | null;
  volatileMotionGaps: { count: number; atMost2Ms: number; atLeast200Ms: number; maxMs: number };
  lastHostStatsSample: HostWebRtcPerfSample | null;
  lastHostQualityPayload: Record<string, unknown> | null;
  stalledCaptureSampleCount: number;
  recoveringStalledCapture: boolean;
  recoverStalledCapture: ((reason: string, payload: Record<string, unknown>) => void) | null;
  since: number;
  token: number;
  employeeId: string;
  lastHostEventAt: number;
  disconnectedAt: number | null;
  desktopPointerDown: boolean;
  desktopPointerBoundarySeq: number;
  // Last mouseDown/mouseDrag of a native desktop button this viewer still holds.
  heldDesktopPointer: { message: WebRtcInputMessage; sessionId: string } | null;
  heldDesktopPointerTimer: number | null;
  pendingMoveMessage: { message: WebRtcInputMessage; sessionId: string; receivedAt: number } | null;
  moveDispatchTimer: number | null;
  moveInputInFlight: boolean;
  pendingTypeInputBatch: PendingTypeInputBatch | null;
  typeInputDispatchesPending: number;
  pendingScrollInputBatch: PendingScrollInputBatch | null;
  scrollInputTimer: number | null;
  scrollInputDispatchesPending: number;
  cursorMetadataChannel: RTCDataChannel | null;
  cursorMetadataTimer: number | null;
  cursorMetadataInFlight: boolean;
  lastCursorMetadataMessage: WebRtcHostCursorMessage | null;
  cursorMetadataFailureCount: number;
  reliableInputQueue: Promise<void>;
  reliableInputPendingCount: number;
  inputQueueClosed: boolean;
  lastMoveInputPerfLogAt: number;
  moveInputPerfBucket: HostWebRtcInputPerfBucket;
};

type SharedWebRtcCapture = SharedDesktopCapture;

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
// Signaling waits are held by the device until a session changes.
const HOST_EVENT_IPC_WAIT_MS = 20_000;
const HOST_EVENT_IPC_MIN_HELD_MS = 50;
const HOST_EVENT_IPC_RETRY_MS = 1_000;
const WEBRTC_DISCOVERY_WAIT_MS = 25_000;
const WEBRTC_DISCOVERY_MIN_HELD_MS = 1_000;
const WEBRTC_DISCOVERY_RETRY_MS = 2_000;
const HOST_EVENT_HTTP_LONG_POLL_WAIT_MS = 25_000;
const HOST_EVENT_HTTP_POLL_GAP_MS = 2_000;
const HOST_EVENT_HTTP_HEARTBEAT_GAP_MS = 5_000;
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
const WEBRTC_SCROLL_BATCH_DELAY_MS = 16;
const WEBRTC_HOST_PERF_LOG_INTERVAL_MS = 15_000;
let desktopCaptureObservationSequence = 0;
type DesktopCaptureObservationStage = 'ready' | 'skip-api' | 'skip-target' | 'target' | 'request' | 'progress';
type DesktopCaptureObservationReason = 'none' | 'not-allowed' | 'not-readable' | 'aborted' | 'timeout' | 'target-rejected' | 'other';
const observeDesktopCapture = (path: 'display-media' | 'source-id' | 'ipc-frame', requestedAudio: boolean, stream: MediaStream | null,
  stage: DesktopCaptureObservationStage = 'ready', reason: DesktopCaptureObservationReason = 'none'): void => {
  try {
    if (!import.meta.hot || desktopCaptureObservationSequence >= 32) return;
    const tracks = stream?.getAudioTracks() ?? [];
    if (tracks.length > 16) return;
    import.meta.hot.send('aglit:desktop-capture-observation', {version: 1,
      sequence: ++desktopCaptureObservationSequence, path, requestedAudio, stage, reason,
      audioTracks: tracks.length, liveAudioTracks: tracks.filter(track => track.readyState === 'live').length});
  } catch { /* Source observations cannot change capture. */ }
};
const WEBRTC_HOST_STALLED_CAPTURE_SAMPLE_LIMIT = 6;
const WEBRTC_HOST_MUTED_CAPTURE_RECOVERY_DELAY_MS = 20_000;

const usesMacScreenControlCapture = (): boolean =>
  typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || '');
const isIpcFrameWebRtcFallbackEnabled = (): boolean =>
  usesMacScreenControlCapture() || (typeof window !== 'undefined' &&
  (window as any).__AGLIT_ENABLE_DESKTOP_WEBRTC_IPC_FRAME_FALLBACK__ === true);
const WEBRTC_MOVE_INPUT_PERF_LOG_INTERVAL_MS = 1_000;
const WEBRTC_MOVE_INPUT_DISPATCH_DELAY_MS = 8;
const WEBRTC_SLOW_INPUT_LOG_THRESHOLD_MS = 250;
const WEBRTC_RELIABLE_INPUT_DISPATCH_TIMEOUT_MS = 3_000;
const WEBRTC_RELIABLE_INPUT_MAX_PENDING = 32;
// A viewer that presses and then goes silent (lost mouseUp, frozen tab) must not
// leave the host's button down. Drags refresh this; a still hold this long ends.
const WEBRTC_HELD_DESKTOP_POINTER_IDLE_RELEASE_MS = 5_000;
const WEBRTC_HOST_ANSWER_ICE_GATHERING_TIMEOUT_MS = WEBRTC_FIRST_ICE_CANDIDATE_TIMEOUT_MS;
const WEBRTC_HOST_ANSWER_TIMEOUT_MS = 20_000;
const WEBRTC_FANOUT_PUBLISHER_IDLE_TTL_MS = 10 * 60 * 1000;
const DESKTOP_WEBRTC_DISPLAY_MEDIA_TIMEOUT_MS = 8_000;
const DESKTOP_WEBRTC_USER_MEDIA_TIMEOUT_MS = 12_000;

// Legacy environment variables cannot re-enable provider-terminated media.
const getCloudflareWhipPublishUrl = (): string | null => null;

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

const IGNORED_INPUT_LOG_INTERVAL_MS = 5_000;
const lastIgnoredInputLogAt = new Map<string, number>();

/** Input the host drops looks like a dead mouse to the viewer, so record why. One plain
 * string: the main process log receives console text only. Never includes input content. */
const logIgnoredInput = (reason: string, type: string, webrtcSessionId: string, ageMs?: number): void => {
  const key = `${reason}:${webrtcSessionId}`;
  const now = Date.now();
  if (now - (lastIgnoredInputLogAt.get(key) ?? 0) < IGNORED_INPUT_LOG_INTERVAL_MS) return;
  if (lastIgnoredInputLogAt.size >= 100) lastIgnoredInputLogAt.clear();
  lastIgnoredInputLogAt.set(key, now);
  console.warn(`[RemoteDesktopWebRtcHost] Ignored viewer input: reason=${reason} type=${type} session=${webrtcSessionId}${
    ageMs === undefined ? '' : ` ageMs=${Math.round(ageMs)}`}`);
};

const getInputAgeMs = (message: WebRtcInputMessage, now = Date.now()): number | undefined => {
  const sentAt = getInputSentAtMs(message);
  if (sentAt === undefined) {
    return undefined;
  }
  return measureRemoteInputDelayMs(message.target.webrtcSessionId ?? message.target.streamId ?? '', sentAt, now);
};

const canRunLocalWebRtcHost = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as any).electronAPI?.invoke);

const logWebRtcHostInfo = (message: string, payload: Record<string, unknown>): void => {
  if (!shouldLogWebRtcHostDebug()) {
    return;
  }
  console.log(`[RemoteDesktopWebRtcHost] ${message} ${JSON.stringify(payload)}`);
};

// Admitted app-backed peripherals use the existing exact-window publisher.
// Phone/simulator registrations retain their native device-video source.
const usesRegisteredNativeCapture = (request: RemoteDesktopWebRtcRequest): boolean =>
  Boolean(request.registeredDeviceId &&
    request.registeredDeviceId !== request.primaryLaptopDeviceId &&
    request.streamType !== 'app');
const usesRegisteredAppCapture = (request: RemoteDesktopWebRtcRequest): boolean =>
  Boolean(request.registeredDeviceId && request.streamType === 'app' &&
    request.appId?.trim() && request.windowId?.trim());

const areWebRtcInputTargetsEqual = (
  left: WebRtcInputMessage['target'],
  right: WebRtcInputMessage['target']
): boolean =>
  left.registeredDeviceId === right.registeredDeviceId &&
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
  if (usesRegisteredNativeCapture(request)) return true;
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

const loadImageFromDataUrl = (dataUrl: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Failed to decode desktop capture frame'));
    image.src = dataUrl;
  });

const createMacWebRtcSpeakerAudio = async (
  invoke: NonNullable<NonNullable<Window['electronAPI']>['invoke']>,
  request: RemoteDesktopWebRtcRequest,
  onUnavailable?: () => void
) => {
  try {
    return await createScreenControlAudioTrack(invoke, {
      sessionId: request.webrtcSessionId,
      chatSessionId: request.chatSessionId,
      employeeId: request.employeeId,
      streamId: request.streamId,
      registeredDeviceId: request.registeredDeviceId,
      primaryLaptopDeviceId: request.primaryLaptopDeviceId,
      streamType: request.streamType ?? 'desktop',
      displayId: request.displayId,
      windowId: request.windowId,
      appId: request.appId,
      captureSpeakerAudio: true,
    }, () => onUnavailable?.());
  } catch (error) {
    // Error level: the Staging file log keeps only errors, and this is the only
    // record of why a viewer that asked for sound got none.
    console.error('[RemoteDesktopWebRtcHost] Screen Control speaker audio unavailable: '
      + (error instanceof Error ? error.message : String(error)));
    return undefined;
  }
};

const createIpcFrameWebRtcMediaStream = async (
  request: RemoteDesktopWebRtcRequest,
  options: {
    width?: number;
    height?: number;
    fps?: number;
    onAudioUnavailable?: () => void;
    includeSpeakerAudio?: boolean;
  } = {}
): Promise<{ mediaStream: MediaStream; cleanup: () => void }> => {
  if (request.registeredDeviceId && request.registeredDeviceId !== request.primaryLaptopDeviceId) {
    throw new Error('Registered peripherals require their exact native video source');
  }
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
  if (usesMacScreenControlCapture()) {
    const capability = await invoke('remote-desktop:webrtc-capture-capabilities', {
      sessionId:request.webrtcSessionId, chatSessionId:request.chatSessionId,
      employeeId:request.employeeId, streamId:request.streamId,
      registeredDeviceId:request.registeredDeviceId, primaryLaptopDeviceId:request.primaryLaptopDeviceId,
      streamType:request.streamType ?? 'desktop', displayId:request.displayId,
      windowId:request.windowId, appId:request.appId,
      captureSpeakerAudio:request.captureSpeakerAudio === true,
    }).catch(error => {
      if (/No handler registered/i.test(error instanceof Error ? error.message : String(error)))
        throw Error('Screen Control video requires an updated Aglit native runtime. Update Aglit and reconnect.');
      throw error;
    }) as {success?: boolean; screenControlCaptureBridgeVersion?: number};
    if (!capability?.success || capability.screenControlCaptureBridgeVersion !== 1)
      throw Error('This native runtime does not support Screen Control video. Update Aglit and reconnect.');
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
  let audioCapture: {track: MediaStreamTrack; cleanup: () => void} | undefined;
  let lastFrameAt = 0;
  const fps = Math.min(
    Math.max(Math.round(options.fps || DESKTOP_WEBRTC_IPC_FRAME_FALLBACK_FPS), 1),
    DESKTOP_WEBRTC_IPC_FRAME_FALLBACK_FPS
  );

  const readFrame = async (): Promise<void> => {
    const result = (await invoke('remote-desktop:webrtc-capture-frame', {
      sessionId: request.webrtcSessionId,
      chatSessionId: request.chatSessionId,
      employeeId: request.employeeId,
      streamId: request.streamId,
      registeredDeviceId: request.registeredDeviceId,
      primaryLaptopDeviceId: request.primaryLaptopDeviceId,
      captureSpeakerAudio: request.captureSpeakerAudio === true,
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
        if (usesMacScreenControlCapture()) {
          // A revoked signaling target or helper grant must stop publication.
          stopped = true;
          audioCapture?.cleanup();
          stopMediaStreamTracks(mediaStream);
          break;
        }
      }
      const elapsedMs = Date.now() - startedAt;
      await new Promise(resolve =>
        window.setTimeout(resolve, Math.max(50, Math.round(1000 / fps) - elapsedMs))
      );
    }
  };
  void pumpFrames();
  if (usesMacScreenControlCapture() && request.captureSpeakerAudio === true && options.includeSpeakerAudio !== false) {
    audioCapture = await createMacWebRtcSpeakerAudio(invoke, request, options.onAudioUnavailable);
    if (stopped) audioCapture?.cleanup();
    else if (audioCapture) mediaStream.addTrack(audioCapture.track);
  }

  return {
    mediaStream,
    cleanup: () => {
      stopped = true;
      audioCapture?.cleanup();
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

  let wakeProbe: (() => void) | undefined;
  const markFrame = () => {
    if (stopped) {
      return;
    }
    frameCount += 1;
    if (frameCount >= 2) wakeProbe?.();
    if (typeof requestVideoFrameCallback === 'function') {
      callbackId = requestVideoFrameCallback.call(video, markFrame);
    }
  };

  try {
    if (typeof requestVideoFrameCallback === 'function') {
      callbackId = requestVideoFrameCallback.call(video, markFrame);
    }
    // Playback may wait indefinitely for its first frame. Include it in the probe deadline.
    const startedAt = Date.now();
    void video.play().catch(() => undefined);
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
      // Wake immediately on frame progress. Keep polling for engines without frame callbacks.
      await new Promise<void>(resolve => {
        const finish = () => {
          window.clearTimeout(timer);
          wakeProbe = undefined;
          resolve();
        };
        const timer = window.setTimeout(finish, Math.min(100, timeoutMs - (Date.now() - startedAt)));
        wakeProbe = finish;
      });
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
          restrictOwnAudio: true,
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

// Why the sender is capped below the full profile. A relayed route shares the host's
// own uplink, so it keeps the tight cap. An unstable direct route keeps the full frame
// rate (frame interval is part of every pointer round trip) and a looser bitrate cap:
// the transport's own estimate already follows real congestion.
type DesktopSenderBackoff = false | 'unstable' | 'relay';
const DESKTOP_BACKOFF_BAD_RTT_SWING_SECONDS = 0.1;
const DESKTOP_BACKOFF_BAD_JITTER_SECONDS = 0.06;
// Ordinary Wi-Fi swings 40 ms between samples all the time. Back off only when the
// route stays bad across consecutive 3 s samples.
const DESKTOP_BACKOFF_BAD_SAMPLES = 3;

const applyDesktopVideoSenderQualityProfile = async (
  peer: RTCPeerConnection,
  backoff: DesktopSenderBackoff = false,
  reduced = false
): Promise<boolean> => {
  const maxBitrate = backoff === 'relay'
    ? Math.min(DESKTOP_WEBRTC_MAX_BITRATE_BPS, 2_000_000)
    : backoff === 'unstable'
      ? Math.min(DESKTOP_WEBRTC_MAX_BITRATE_BPS, 4_000_000)
      : DESKTOP_WEBRTC_MAX_BITRATE_BPS;
  const maxFramerate = backoff === 'relay'
    ? Math.min(DESKTOP_WEBRTC_TARGET_FPS, 24)
    : DESKTOP_WEBRTC_TARGET_FPS;
  const updates: Promise<boolean>[] = [];
  for (const sender of peer.getSenders()) {
    if (sender.track?.kind !== 'video') {
      continue;
    }

    const trackSettings =
      typeof sender.track.getSettings === 'function' ? sender.track.getSettings() : {};
    const limit = desktopEncodingLimit(trackSettings.width, trackSettings.height, reduced,
      maxFramerate, remoteDesktopScaleResolutionDownBy(trackSettings.width, trackSettings.height));
    const parameters = sender.getParameters();
    const nextEncodings =
      Array.isArray(parameters.encodings) && parameters.encodings.length > 0
        ? parameters.encodings.map(encoding => ({
            ...encoding,
            maxBitrate,
            ...limit,
          }))
        : [
            {
              maxBitrate,
              ...limit,
            },
          ];

    updates.push(
      sender.setParameters({
        ...parameters,
        degradationPreference: 'balanced',
        encodings: nextEncodings,
      }).then(() => true, error => {
        console.warn('[RemoteDesktopWebRtcHost] Failed to apply video sender quality profile', { error });
        return false;
      })
    );
  }
  return (await Promise.all(updates)).every(Boolean);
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
  employeeId?: string | null,
  request?: RemoteDesktopWebRtcRequest | null
): Promise<void> => {
  const electronInvoke =
    typeof window !== 'undefined' &&
    window.electronAPI &&
    typeof window.electronAPI.invoke === 'function'
      ? window.electronAPI.invoke.bind(window.electronAPI)
      : null;
  // The host's own registered laptop uses the same native bridge as a desktop
  // target. The canonical dispatcher still verifies its signaling lease and
  // registered assignment; identifiers alone never authorize native input.
  const localRegisteredDesktop =
    electronInvoke &&
    request?.registeredDeviceId &&
    (request.registeredDeviceId === request.primaryLaptopDeviceId || usesRegisteredAppCapture(request));
  if (request?.registeredDeviceId && !localRegisteredDesktop) {
    const inputBody: Record<string, unknown> & { repeat?: number } = {
      ...message,
      employeeId,
      registeredDeviceId: request.registeredDeviceId,
      deviceId: request.primaryLaptopDeviceId,
    };
    await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.SUBMIT_REMOTE_DESKTOP_WEB_RTC_INPUT, {
      input: {
        sessionId,
        body: inputBody,
      },
    });
    return;
  }
  // Legacy desktop viewers emitted focus packets on hover. They are intentionally a no-op for
  // desktop/browser hosts and are not part of the generated HTTP input contract.
  if (message.type === 'focus') return;

  if (electronInvoke) {
    const result = (await electronInvoke('remote-desktop:dispatch-webrtc-input', {
      sessionId,
      streamId: request?.streamId,
      webrtcSessionId: request?.webrtcSessionId,
      ...(typeof employeeId === 'string' && employeeId.trim().length > 0
        ? { employeeId: employeeId.trim() }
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
    ...(typeof employeeId === 'string' && employeeId.trim().length > 0
      ? { employeeId: employeeId.trim() }
      : {}),
  };
  await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.SUBMIT_REMOTE_DESKTOP_WEB_RTC_INPUT, {
    input: {
      sessionId,
      body: inputBody,
    },
  });
};

/** Releases a native desktop button this viewer left held, after its queued input. */
const releaseHeldDesktopPointer = (connection: ActiveWebRtcHostConnection, reason: string): void => {
  if (connection.heldDesktopPointerTimer != null) {
    window.clearTimeout(connection.heldDesktopPointerTimer);
    connection.heldDesktopPointerTimer = null;
  }
  const held = connection.heldDesktopPointer;
  connection.heldDesktopPointer = null;
  if (!held || !connection.desktopPointerDown) return;
  connection.desktopPointerDown = false;
  connection.pendingMoveMessage = null;
  const pressed = held.message as WebRtcInputMouseButtonMessage;
  const release: WebRtcInputMessage = {
    type: 'mouseUp',
    target: pressed.target,
    x: pressed.x,
    y: pressed.y,
    clickType: pressed.clickType === 'right' ? 'right' : 'left',
    coordinateSystem: pressed.coordinateSystem,
    // Host clock: the release is created here, so it is never too old to run.
    seq: pressed.seq,
    sentAt: Date.now(),
    clientSentAtEpochMs: Date.now(),
  };
  console.warn('[RemoteDesktopWebRtcHost] Releasing held desktop pointer button', {
    reason,
    webrtcSessionId: connection.request.webrtcSessionId,
    streamId: connection.request.streamId,
  });
  // Runs after input already queued, but never waits on room control or the
  // closed-queue flag: a viewer that left must still let go of the button.
  connection.reliableInputQueue = connection.reliableInputQueue
    .catch(() => undefined)
    .then(() => dispatchWebRtcInputMessage(release, held.sessionId, connection.employeeId, connection.request))
    .catch(error => {
      console.warn('[RemoteDesktopWebRtcHost] Failed to release held desktop pointer button', { reason, error });
    });
};

const startHostCursorMetadataPublisher = (
  connection: ActiveWebRtcHostConnection,
  channel: RTCDataChannel
): void => {
  if (
    (connection.request.streamType && connection.request.streamType !== 'desktop') ||
    (connection.request.registeredDeviceId &&
      connection.request.registeredDeviceId !== connection.request.primaryLaptopDeviceId)
  ) {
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
      connection.cursorMetadataInFlight ||
      channel.readyState !== 'open' ||
      connection.peer.connectionState === 'closed' ||
      connection.peer.connectionState === 'failed'
    ) {
      return;
    }
    connection.cursorMetadataInFlight = true;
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
      // Native capture can finish after the viewer disconnects or is replaced.
      if (
        channel.readyState !== 'open' ||
        ['closed', 'failed'].includes(connection.peer.connectionState)
      )
        return;
      if (!result?.success || typeof result.x !== 'number' || typeof result.y !== 'number') {
        throw new Error(result?.error || 'No cursor position returned');
      }

      const previous = connection.lastCursorMetadataMessage;
      const updatedAt = typeof result.updatedAt === 'number' ? result.updatedAt : Date.now();
      const cursorShape = isWebRtcHostCursorShape(result.cursorShape) ? result.cursorShape : null;
      const videoTrack = connection.mediaStream.getVideoTracks()[0];
      const videoCursorFree =
        Boolean(videoTrack && (
          isCursorFreeNativeVideoTrack(videoTrack) ||
          (videoTrack.getSettings() as MediaTrackSettings & { cursor?: string }).cursor === 'never'
        ));
      const moved = !previous || previous.x !== result.x || previous.y !== result.y;
      const shapeChanged = previous?.cursorShape !== cursorShape;
      const videoCursorChanged = previous?.videoCursorFree !== videoCursorFree;
      const stale =
        !previous || updatedAt - previous.updatedAt >= DESKTOP_WEBRTC_CURSOR_METADATA_KEEPALIVE_MS;
      if (!moved && !shapeChanged && !videoCursorChanged && !stale) {
        return;
      }

      const message: WebRtcHostCursorMessage = {
        type: 'hostCursor',
        x: result.x,
        y: result.y,
        cursorShape,
        videoCursorFree,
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
    } finally {
      connection.cursorMetadataInFlight = false;
    }
  };

  void sendCursorPosition();
  connection.cursorMetadataTimer = window.setInterval(
    () => void sendCursorPosition(),
    DESKTOP_WEBRTC_CURSOR_METADATA_INTERVAL_MS
  );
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
  const [selectedCandidatePair] = getWebRtcSelectedCandidatePairs(stats);
  let outboundVideoCodec: any | null = null;
  let localCandidate: any | null = null;
  let remoteCandidate: any | null = null;

  stats.forEach(report => {
    const next = report as any;
    if (next.type === 'outbound-rtp' && (next.kind === 'video' || next.mediaType === 'video')) {
      outboundVideo = next;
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
    audio: collectWebRtcAudioQualityStats(connection.peer, stats),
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
    volatileMotionGaps: {
      ...connection.volatileMotionGaps,
      maxMs: roundNumber(connection.volatileMotionGaps.maxMs, 1),
    },
    selectedCandidatePair: selectedCandidatePair
      ? {
          route: classifyWebRtcCandidatePair(localCandidate, remoteCandidate),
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
  connection.volatileMotionGaps = { count: 0, atMost2Ms: 0, atLeast200Ms: 0, maxMs: 0 };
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
  const collaborationRoomsRef = useRef(new Map<string, StreamCollaborationRoom>());
  useEffect(() => {
    const timer = window.setInterval(() => {
      for (const room of collaborationRoomsRef.current.values()) room.expireCursors();
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);
  const collaborationTargetKey = (request: RemoteDesktopWebRtcRequest) =>
    buildWebRtcCaptureTargetKey({ ...request, captureSpeakerAudio: false, sendViewerMicrophoneAudio: false });
  useEffect(() => {
    const bridge = (window as any).electronAPI;
    return bridge?.onVoiceFrameRequest?.(({ requestId, sessionId, employeeId, callId }: {
      requestId: string; sessionId: string; employeeId: string; callId: string;
    }) => {
      const scope = JSON.stringify([employeeId, sessionId]);
      for (const [id, host] of activeHostsRef.current) {
        const request = host.request;
        if (request.employeeId !== employeeId || request.chatSessionId !== sessionId ||
            request.streamType !== 'desktop') continue;
        const stream = host.mediaStream;
        const current = () => activeHostsRef.current.get(id) === host && host.mediaStream === stream &&
          host.peer.connectionState === 'connected' &&
          collaborationRoomsRef.current.get(collaborationTargetKey(request))?.sharesVoiceScreen(id, scope, callId) === true;
        if (!current()) continue;
        void readVoiceScreen(stream, current).then(frames => {
          if (frames.length && current()) bridge.send('remote-desktop:voice-frames:' + requestId, id, frames);
        }).catch(() => { /* A closing stream has no frame to offer. */ });
        break;
      }
    });
  }, []);
  const captureRegistryRef = useRef(new DesktopCaptureRegistry());
  const sharedCapturesRef = useRef(captureRegistryRef.current.entries);
  const sharedCaptureIdleTimersRef = useRef<Map<string, number>>(new Map());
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
    const roomKey = collaborationTargetKey(connection.request);
    const room = collaborationRoomsRef.current.get(roomKey);
    room?.leave(webrtcSessionId);
    if (room?.empty) collaborationRoomsRef.current.delete(roomKey);
    connection.webAuthnCleanup?.();
    connection.webAuthnCleanup = null;
    connection.tailnetGuardCleanup?.();
    if (connection.pollTimer != null) {
      window.clearTimeout(connection.pollTimer);
      connection.pollTimer = null;
    }
    if (connection.perfStatsTimer != null) {
      window.clearInterval(connection.perfStatsTimer);
      connection.perfStatsTimer = null;
    }
    if (connection.transportQualityTimer != null) {
      window.clearInterval(connection.transportQualityTimer);
      connection.transportQualityTimer = null;
    }
    if (connection.moveDispatchTimer != null) {
      window.clearTimeout(connection.moveDispatchTimer);
      connection.moveDispatchTimer = null;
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
    releaseHeldDesktopPointer(connection, 'peer-closed');
    connection.inputQueueClosed = true;
    connection.pendingMoveMessage = null;
    connection.pendingTypeInputBatch = null;
    connection.pendingScrollInputBatch = null;
    stopRemoteAudioPlayback(connection.viewerAudioElement);
    connection.viewerAudioElement = null;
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
      connection.retainedAudioCaptureCleanup?.();
    } catch {
      // Release the exact native capture retained by an unchanged audio sender.
    }
    connection.retainedAudioCaptureCleanup = null;
    try {
      connection.peer.close();
      // Removal above makes the normal state handler ignore this peer. Report
      // confirmed closure explicitly, without releasing a replacement's pin.
      if (connection.peer.connectionState === 'closed' && !activeHostsRef.current.has(webrtcSessionId)) {
        const invoke = getElectronInvoke();
        if (invoke) {
          void invoke('remote-desktop:webrtc-peer-state', {
            webrtcSessionId,
            connectionState: 'closed',
          }).catch(() => {});
        }
      }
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
    if (publisher.cleanup) {
      try { publisher.cleanup(); } catch { /* Preserve other owners and finish teardown. */ }
    } else {
      for (const track of publisher.mediaStream.getTracks()) {
        try { track.stop(); } catch { /* Close every unshared track. */ }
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
        // This request borrowed its own lease; the existing publisher already
        // retains its original one and does not adopt another acquisition.
        cleanup?.();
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

  const teardownSharedCapture = useCallback((capture: SharedWebRtcCapture) => {
    if (sharedCapturesRef.current.get(capture.key) !== capture || capture.refCount > 0) return;
    const idleTimer = sharedCaptureIdleTimersRef.current.get(capture.key);
    if (idleTimer != null) {
      window.clearTimeout(idleTimer);
      sharedCaptureIdleTimersRef.current.delete(capture.key);
    }
    captureRegistryRef.current.teardown(capture);
    logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Released shared capture', {
      captureKey: capture.key,
      lifetimeMs: Date.now() - capture.createdAt,
    });
  }, []);

  const releaseSharedCapture = useCallback((capture: SharedWebRtcCapture) => {
    if (sharedCapturesRef.current.get(capture.key) !== capture || capture.refCount > 0) return;
    const previousTimer = sharedCaptureIdleTimersRef.current.get(capture.key);
    if (previousTimer != null) window.clearTimeout(previousTimer);
    // Preserve the existing phone warm interval. Desktop capture closes as soon
    // as the exact acquisition's last viewer lease has been released.
    if (!capture.key.includes('registered-device')) {
      teardownSharedCapture(capture);
      return;
    }
    sharedCaptureIdleTimersRef.current.set(capture.key, window.setTimeout(() => {
      if (sharedCapturesRef.current.get(capture.key) !== capture) return;
      sharedCaptureIdleTimersRef.current.delete(capture.key);
      teardownSharedCapture(capture);
    }, 60_000));
  }, [teardownSharedCapture]);

  const registerSharedCapture = useCallback((captureKey: string, mediaStream: MediaStream, cleanup: (() => void) | null) =>
    captureRegistryRef.current.adopt(captureKey, {mediaStream, cleanup}, releaseSharedCapture),
  [releaseSharedCapture]);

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
    // A warm request has no admitted signaling session. Never acquire parent-owned
    // Electron capture on macOS, even when capture debugging is enabled.
    if (usesMacScreenControlCapture() || import.meta.env.VITE_ENABLE_WARM_DESKTOP_CAPTURE !== '1') {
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
        teardownSharedCapture(existing);
      }

      starting = true;
      let displayStream: MediaStream | null = null;
      let releaseCapture: (() => void) | null = null;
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
          let targetResult: DesktopCaptureTargetResult | null = null;
          const readCaptureTargetResult = (): DesktopCaptureTargetResult | null => targetResult;
          let resolutionHint: Required<DesktopCaptureResolutionHint> | null = null;
          try {
            displayStream = await acquireDesktopDisplayMedia(
              JSON.stringify([captureKey, 'warm']),
              async assertActive => {
                const selectedTargetResult = await setDisplayMediaTarget(sourceLookupPayload);
                targetResult = selectedTargetResult;
                return withDisplayMediaConsent(selectedTargetResult, async () => {
                  if (!selectedTargetResult.success) {
                    throw new Error(selectedTargetResult.error || 'Failed to register warm display media target');
                  }
                  assertActive();
                  resolutionHint = getCaptureResolutionHintFromSource(selectedTargetResult);
                  return navigator.mediaDevices.getDisplayMedia(
                    buildDisplayMediaCaptureConstraints(false, 'desktop', resolutionHint)
                  );
                });
              },
              DESKTOP_WEBRTC_DISPLAY_MEDIA_TIMEOUT_MS,
              `Timed out waiting for warm display media capture after ${DESKTOP_WEBRTC_DISPLAY_MEDIA_TIMEOUT_MS}ms`
            );
            const [warmTrack] = displayStream.getVideoTracks();
            logWebRtcHostInfo('Warm display media capture ready', {
              captureKey,
              resolutionHint,
              targetResult,
              track: summarizeVideoTrackQuality(warmTrack),
            });
          } catch (error) {
            if (readCaptureTargetResult()?.error === 'Original native capture consent unavailable') throw error;
            if (isDesktopDisplayMediaAcquisitionPending()) throw error;
            console.warn('[RemoteDesktopWebRtcHost] Warm display media failed; falling back to source-id capture', {
              captureKey,
              error: error instanceof Error ? error.message : String(error),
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

        if (disposed) { stopMediaStreamTracks(displayStream); return; }
        let [videoTrack] = displayStream.getVideoTracks();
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

        if (disposed) { stopMediaStreamTracks(displayStream); return; }
        const lease = await registerSharedCapture(captureKey, displayStream, null);
        releaseCapture = () => {
          if (warmDesktopCaptureReleaseRef.current === releaseCapture) {
            warmDesktopCaptureReleaseRef.current = null;
          }
          lease.release();
        };
        if (disposed) { releaseCapture(); return; }
        displayStream = lease.mediaStream;
        videoTrack = displayStream.getVideoTracks()[0];
        warmDesktopCaptureReleaseRef.current = releaseCapture;
        videoTrack.addEventListener(
          'ended',
          () => {
            console.warn('[RemoteDesktopWebRtcHost] Warm desktop capture track ended', {
              captureKey,
            });
            releaseCapture?.();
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
        if (releaseCapture) releaseCapture();
        else stopMediaStreamTracks(displayStream);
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
  }, [registerSharedCapture, teardownSharedCapture]);

  const enqueueReliableInput = useCallback(
    (
      connection: ActiveWebRtcHostConnection,
      message: WebRtcInputMessage,
      currentSessionId: string,
      receivedAt?: number
    ) => {
      const queuedAt = Date.now();
      const heldKeyReceivedAt = receivedAt ?? queuedAt;
      const initialAgeMs = getInputAgeMs(message, queuedAt);
      const nativeDesktopRelease = message.type === 'mouseUp' &&
        message.target.streamType === 'desktop' && !message.target.registeredDeviceId;
      if (
        connection.inputQueueClosed ||
        (!nativeDesktopRelease && initialAgeMs != null && initialAgeMs > getRemoteDesktopInputMaxAgeMs(message.type))
      ) {
        logIgnoredInput(connection.inputQueueClosed ? 'queue-closed' : 'too-old-on-arrival',
          message.type, connection.request.webrtcSessionId, initialAgeMs);
        return Promise.resolve();
      }
      if (connection.reliableInputPendingCount >= WEBRTC_RELIABLE_INPUT_MAX_PENDING) {
        logIgnoredInput('queue-full', message.type, connection.request.webrtcSessionId, initialAgeMs);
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
          if (connection.inputQueueClosed || !collaborationRoomsRef.current.get(collaborationTargetKey(connection.request))?.hasControl(connection.request.webrtcSessionId)) {
            logIgnoredInput(connection.inputQueueClosed ? 'queue-closed' : 'lost-control-while-queued',
              message.type, connection.request.webrtcSessionId);
            return;
          }
          const dispatchStartedAt = Date.now();
          if (message.type === 'key' && message.keyEvent === 'down' && message.keyHoldId &&
              dispatchStartedAt - heldKeyReceivedAt >= 750) {
            throw new Error('App held-key input expired in the host queue');
          }
          const inputAgeMs = getInputAgeMs(message, dispatchStartedAt);
          if (!nativeDesktopRelease && inputAgeMs != null && inputAgeMs > getRemoteDesktopInputMaxAgeMs(message.type)) {
            logIgnoredInput('too-old-after-queue', message.type, connection.request.webrtcSessionId, inputAgeMs);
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
              connection.employeeId,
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
          if (connection.pendingTypeInputBatch) flushPendingTypeInput(connection);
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

  const flushPendingMoveInput = useCallback((connection: ActiveWebRtcHostConnection, finishDesktopDrag = false) => {
    if (connection.moveDispatchTimer != null) {
      window.clearTimeout(connection.moveDispatchTimer);
      connection.moveDispatchTimer = null;
    }
    const pending = connection.pendingMoveMessage;
    if (connection.moveInputInFlight && !finishDesktopDrag) {
      return;
    }
    connection.pendingMoveMessage = null;
    if (!pending || !collaborationRoomsRef.current.get(collaborationTargetKey(connection.request))?.hasControl(connection.request.webrtcSessionId)) {
      return;
    }
    const nativeDesktop = pending.message.target.streamType === 'desktop' &&
      !pending.message.target.registeredDeviceId;
    if (nativeDesktop) {
      const dispatch = enqueueReliableInput(connection, pending.message, pending.sessionId, pending.receivedAt);
      if (finishDesktopDrag) {
        void dispatch.catch(error => console.warn('[RemoteDesktopWebRtcHost] Final drag sample failed', error));
        return;
      }
      connection.moveInputInFlight = true;
      void dispatch.catch(error => {
        console.warn('[RemoteDesktopWebRtcHost] Desktop pointer motion failed', error);
      }).finally(() => {
        connection.moveInputInFlight = false;
        if (connection.pendingMoveMessage) flushPendingMoveInput(connection);
      });
      return;
    }
    const dispatchStartedAt = Date.now();
    connection.moveInputInFlight = true;
    void dispatchWebRtcInputMessage(
      pending.message,
      pending.sessionId,
      connection.employeeId,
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
  }, [enqueueReliableInput]);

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
      if (
        !canUseLocalMediaCapture() &&
        !usesMacScreenControlCapture() &&
        !(
          usesRegisteredNativeCapture(request)
        )
      ) {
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
      const activeEmployeeId =
        typeof request.employeeId === 'string' && request.employeeId.trim().length > 0
          ? request.employeeId.trim()
          : 'root-agent';
      if (activeEmployeeId === 'root-agent' && !request.employeeId) {
        console.warn('[RemoteDesktopWebRtcHost] Starting WebRTC host without explicit employeeId', {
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
        if (payload.code !== 'speaker-audio-unavailable' && payload.code !== 'viewer-microphone-unavailable') {
          hostErrorReported = true;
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

      const onNativeAudioUnavailable = () => {
        void reportHostError({code:'speaker-audio-unavailable', recoverable:true,
          message:'Screen Control speaker audio stopped. Check its recording permission and reconnect the display stream.'});
      };
      const acquireMacScreenControlCapture = async () => {
        const invoke = window.electronAPI?.invoke;
        if (!invoke) throw new Error('Screen Control video requires the native host');
        const capture = await createScreenControlVideoTrack(invoke, {
          sessionId: normalizedRequest.webrtcSessionId,
          chatSessionId: normalizedRequest.chatSessionId,
          employeeId: normalizedRequest.employeeId,
          streamId: normalizedRequest.streamId,
          registeredDeviceId: normalizedRequest.registeredDeviceId,
          primaryLaptopDeviceId: normalizedRequest.primaryLaptopDeviceId,
          streamType: normalizedRequest.streamType ?? 'desktop',
          displayId: normalizedRequest.displayId,
          windowId: normalizedRequest.windowId,
          appId: normalizedRequest.appId,
          captureSpeakerAudio: request.captureSpeakerAudio === true,
        });
        try {
          if (request.captureSpeakerAudio === true) {
            const audio = await createMacWebRtcSpeakerAudio(invoke, normalizedRequest, onNativeAudioUnavailable);
            if (audio) {
              capture.mediaStream.addTrack(audio.track);
              return {
                ...capture,
                cleanup: () => { try { audio.cleanup(); } finally { capture.cleanup(); } },
              };
            }
          }
          return capture;
        } catch (error) {
          capture.cleanup();
          throw error;
        }
      };
      try {
        requireDirectWebRtcMedia(normalizedRequest);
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
              onAudioUnavailable:onNativeAudioUnavailable,
            });
            displayStream = fallbackCapture.mediaStream;
            observeDesktopCapture('ipc-frame', request.captureSpeakerAudio === true, displayStream);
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

        const captureKey = usesMacScreenControlCapture()
          ? JSON.stringify([buildWebRtcCaptureTargetKey(normalizedRequest), activeEmployeeId,
              currentSessionId, request.webrtcSessionId])
          : buildWebRtcCaptureTargetKey(normalizedRequest);
        const captureLease = await captureRegistryRef.current.acquire(captureKey, async () => {
        try {
        if (
          !displayStream &&
          usesRegisteredNativeCapture(normalizedRequest)
        ) {
          try {
            const registeredDeviceId = normalizedRequest.registeredDeviceId;
            if (!registeredDeviceId) throw new Error('Registered capture device is unavailable');
            const capture = await createRegisteredDeviceWebRtcCapture({
              registeredDeviceId,
              primaryLaptopDeviceId: normalizedRequest.primaryLaptopDeviceId ?? '',
              employeeId: normalizedRequest.employeeId ?? '',
              chatSessionId: normalizedRequest.chatSessionId ?? '',
              webrtcSessionId: normalizedRequest.webrtcSessionId,
            });
            displayStream = capture.mediaStream;
            mediaCleanup = capture.cleanup;
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await reportHostError({
              message: `Registered device native video failed: ${message}`,
              code: 'registered_native_video_failed',
              recoverable: true,
            });
            throw error;
          }
        }

        if (!displayStream && !usesMacScreenControlCapture() && canUseLocalMediaCapture()) {
          const sourceLookupPayload = {
            webrtcSessionId: request.webrtcSessionId,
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
          const readCaptureTargetResult = (): DesktopCaptureTargetResult | null => targetResult;
            let resolutionHint: Required<DesktopCaptureResolutionHint> | null = null;
            let captureStage: DesktopCaptureObservationStage = 'target';
            try {
              let getDisplayMediaStartedAt = 0;
              // Keep the original Windows capture alive through a slow cold start.
              // Leave time for the progress probe and peer setup before host readiness expires.
              const captureTimeoutMs = /win/i.test(navigator.platform) &&
                (request.streamType ?? 'desktop') === 'desktop'
                ? Math.max(1, 24_000 - (Date.now() - hostStartRequestedAt))
                : DESKTOP_WEBRTC_DISPLAY_MEDIA_TIMEOUT_MS;
              displayStream = await acquireDesktopDisplayMedia(
                JSON.stringify([captureKey, activeEmployeeId, currentSessionId,
                  /win/i.test(navigator.platform) ? null : request.webrtcSessionId]),
                async assertActive => {
                  const selectedTargetResult = await setDisplayMediaTarget(sourceLookupPayload);
                  targetResult = selectedTargetResult;
                  return withDisplayMediaConsent(selectedTargetResult, async () => {
                    if (!selectedTargetResult.success) {
                      throw new Error(
                        selectedTargetResult.error || 'Failed to register desktop display media target'
                      );
                    }
                    assertActive();
                    captureStage = 'request';
                    getDisplayMediaStartedAt = Date.now();
                    resolutionHint = getCaptureResolutionHintFromSource(selectedTargetResult);
                    return navigator.mediaDevices.getDisplayMedia(
                      buildDisplayMediaCaptureConstraints(
                        request.captureSpeakerAudio === true && !usesMacScreenControlCapture(),
                        request.streamType,
                        resolutionHint
                      )
                    );
                  });
                },
                captureTimeoutMs,
                `Timed out waiting for display media capture after ${captureTimeoutMs}ms`
              );
              const [displayMediaTrack] = displayStream.getVideoTracks();
              // A reconnect may receive the earlier same-target native request;
              // its closure did not perform target lookup, so use actual pixels.
              resolutionHint ??= normalizeCaptureResolutionHint(displayMediaTrack?.getSettings());
              observeDesktopCapture('display-media', request.captureSpeakerAudio === true, displayStream);
              captureStage = 'progress';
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
              const name = error instanceof Error || error instanceof DOMException ? error.name : '';
              const reason: DesktopCaptureObservationReason = readCaptureTargetResult()?.success === false ? 'target-rejected' :
                name === 'NotAllowedError' ? 'not-allowed' : name === 'NotReadableError' ? 'not-readable' :
                name === 'AbortError' ? 'aborted' : name === 'TimeoutError' ? 'timeout' : 'other';
              observeDesktopCapture('display-media', request.captureSpeakerAudio === true, displayStream, captureStage, reason);
              stopMediaStreamTracks(displayStream);
              displayStream = null;
              if (readCaptureTargetResult()?.error === 'Original native capture consent unavailable') throw error;
              // A deadline does not cancel native startup or its OS consent.
              // Starting getUserMedia here can block behind the same native
              // capture, so allow fallback only after the first request settles.
              if (isDesktopDisplayMediaAcquisitionPending()) {
                throw new DesktopDisplayMediaPendingError();
              }
              const nativeMessage = error instanceof Error ? error.message : String(error);
              if (!usesMacScreenControlCapture() && /could not start video source/i.test(nativeMessage)) {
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
          } else {
            observeDesktopCapture('display-media', request.captureSpeakerAudio === true, null,
              !setDisplayMediaTarget ? 'skip-target' : 'skip-api');
          }
        }

        if (!displayStream && !usesMacScreenControlCapture() && canUseLocalMediaCapture()) {
          const sourceLookupStartedAt = Date.now();
          const sourceLookupPayload = {
            webrtcSessionId: request.webrtcSessionId,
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
              displayStream = await withOwnedDesktopCaptureTimeout(
                navigator.mediaDevices.getUserMedia(
                  buildDesktopCaptureConstraints(
                    sourceResult.sourceId,
                    request.captureSpeakerAudio === true && !/mac/i.test(navigator.platform || ''),
                    request.streamType,
                    resolutionHint
                  )
                ),
                DESKTOP_WEBRTC_USER_MEDIA_TIMEOUT_MS,
                `Timed out waiting for native desktop capture after ${DESKTOP_WEBRTC_USER_MEDIA_TIMEOUT_MS}ms`
              );
              const [nativeTrack] = displayStream.getVideoTracks();
              observeDesktopCapture('source-id', request.captureSpeakerAudio === true, displayStream);
              const audioTracks = displayStream.getAudioTracks();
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

        if (!displayStream && usesMacScreenControlCapture()) {
          const capture = await acquireMacScreenControlCapture();
          displayStream = capture.mediaStream;
          mediaCleanup = capture.cleanup;
        }
        if (!displayStream) {
          throw new Error('No native WebRTC capture path available');
        }
        for (const track of displayStream.getAudioTracks()) {
          if (track.readyState === 'ended') displayStream.removeTrack(track);
        }
        const ownedCapture = {mediaStream: displayStream, cleanup: mediaCleanup};
        // Transfer ownership once. A disposed pending acquisition closes these
        // exact resources itself, rather than another viewer's current entry.
        displayStream = null;
        mediaCleanup = null;
        return ownedCapture;
        } catch (error) {
          // Only this creator owns a not-yet-transferred stream. Other waiters
          // must never clean it up through their unrelated outer state.
          const failedStream = displayStream;
          const failedCleanup = mediaCleanup;
          displayStream = null;
          mediaCleanup = null;
          try { failedCleanup?.(); } catch { /* Still close every owned track. */ }
          stopMediaStreamTracks(failedStream);
          throw error;
        }
        }, releaseSharedCapture);
        displayStream = captureLease.mediaStream;
        mediaCleanup = captureLease.release;
        if (request.captureSpeakerAudio === true &&
            !displayStream.getAudioTracks().some(track => track.readyState === 'live')) {
          // A concurrent viewer can keep this video-only capture alive. A sound
          // retry must acquire fresh audio while those viewers retain their leases.
          captureRegistryRef.current.retire(captureKey, displayStream);
          const openedSettings = false;
          await reportHostError({
            code: 'speaker-audio-unavailable',
            permission: 'system-audio',
            openedSettings,
            recoverable: false,
            message: usesMacScreenControlCapture()
              ? 'Sound is unavailable from Screen Control. A compatible capture service, its recording permission and a display stream are required.'
              : 'Sound is unavailable. Enable Aglit in System Settings > Privacy & Security > Screen & System Audio Recording, then reconnect the stream.',
          });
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

        const tailnetOnly = request.tailnetOnly === true;
        const iceServers = tailnetOnly ? [] : normalizeWebRtcIceServers(request.iceServers);
        logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Creating host peer connection', {
          sessionId: currentSessionId,
          streamId: request.streamId,
          webrtcSessionId: request.webrtcSessionId,
          iceServers: summarizeWebRtcIceServers(iceServers),
        });
        const peer = new RTCPeerConnection(createWebRtcPeerConnectionConfiguration(iceServers));
        const connection: ActiveWebRtcHostConnection = {
          webAuthnCleanup: null,
          request: normalizedRequest,
          peer,
          mediaStream: displayStream,
          mediaCleanup,
          retainedAudioCaptureCleanup: null,
          viewerAudioElement: null,
          pollTimer: null,
          perfStatsTimer: null,
          transportQualityTimer: null,
          selectedMediaRoute: null,
          perfStatsInFlight: false,
          lastInputReceivedAt: Date.now(),
          lastVolatileMotionAtMs: null,
          volatileMotionGaps: { count: 0, atMost2Ms: 0, atLeast200Ms: 0, maxMs: 0 },
          lastHostStatsSample: null,
          lastHostQualityPayload: null,
          stalledCaptureSampleCount: 0,
          recoveringStalledCapture: false,
          recoverStalledCapture: null,
          since: 0,
          token: hostToken,
          employeeId: activeEmployeeId,
          lastHostEventAt: 0,
          disconnectedAt: null,
          desktopPointerDown: false,
          desktopPointerBoundarySeq: 0,
          heldDesktopPointer: null,
          heldDesktopPointerTimer: null,
          pendingMoveMessage: null,
          moveDispatchTimer: null,
          moveInputInFlight: false,
          pendingTypeInputBatch: null,
          typeInputDispatchesPending: 0,
          pendingScrollInputBatch: null,
          scrollInputTimer: null,
          scrollInputDispatchesPending: 0,
          cursorMetadataChannel: null,
          cursorMetadataTimer: null,
          cursorMetadataInFlight: false,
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
        const watchOnly = request.webrtcSessionId.startsWith('rdw-watch-');
        if (!watchOnly && (!normalizedRequest.streamType || normalizedRequest.streamType === 'desktop')) {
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
          if (!connection.inputQueueClosed) void collectWebRtcHostPerfStatsWhenIdle(connection);
        }, WEBRTC_HOST_PERF_LOG_INTERVAL_MS);
        const getCollaborationRoom = () => {
          const key = collaborationTargetKey(request);
          let room = collaborationRoomsRef.current.get(key);
          if (!room) {
            room = new StreamCollaborationRoom();
            collaborationRoomsRef.current.set(key, room);
          }
          return room;
        };

        const reportPeerState = (
          connectionState: 'connected' | 'disconnected' | 'failed' | 'closed'
        ): void => {
          if (watchOnly && connectionState === 'connected') {
            getCollaborationRoom().watch(request.webrtcSessionId, request.viewerEmail);
          }
          const invokePeerState = getElectronInvoke();
          if (!invokePeerState) {
            return;
          }
          void invokePeerState('remote-desktop:webrtc-peer-state', {
            webrtcSessionId: request.webrtcSessionId,
            connectionState,
          }).catch(() => {});
        };

        const monitorVideoTrack = (track: MediaStreamTrack) => {
          track.contentHint = 'detail';
          track.addEventListener(
            'ended',
            () => {
              const currentHost = activeHostsRef.current.get(request.webrtcSessionId);
              if (currentHost?.token !== hostToken || currentHost.peer !== peer ||
                  !currentHost.mediaStream.getVideoTracks().includes(track)) {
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
        };

        for (const track of displayStream.getVideoTracks()) monitorVideoTrack(track);

        let disconnectedCleanupTimer: number | null = null;
        let hostCandidateCount = 0;
        let viewerCandidateCount = 0;
        let consecutiveHostEventPollFailures = 0;
        const pendingViewerIceCandidates: RTCIceCandidateInit[] = [];
        const openInputChannels = new Set<RTCDataChannel>();
        // Serialize getParameters/setParameters transactions with transport backoff.
        let reducedVideo = false;
        let transportBackoff: DesktopSenderBackoff = false;
        let qualityUpdate = Promise.resolve(true);
        const refreshQuality = () => {
          qualityUpdate = qualityUpdate.then(() => {
            if (peer.signalingState === 'closed') return false;
            return applyDesktopVideoSenderQualityProfile(peer, transportBackoff, reducedVideo);
          }).catch(() => false);
          return qualityUpdate;
        };
        const isCurrentHost = () =>
          activeHostsRef.current.get(request.webrtcSessionId)?.token === hostToken &&
          activeHostsRef.current.get(request.webrtcSessionId)?.peer === peer;
        for (const track of displayStream.getAudioTracks()) {
          track.addEventListener('ended', () => {
            if (isCurrentHost() && request.captureSpeakerAudio === true &&
                !connection.mediaStream.getAudioTracks().some(audioTrack => audioTrack.readyState === 'live')) {
              captureRegistryRef.current.retire(captureKey, connection.mediaStream);
              void reportHostError({
                code: 'speaker-audio-unavailable',
                recoverable: false,
                message: 'Remote desktop sound stopped. Check system audio recording permission, then reconnect the stream.',
              });
            }
          }, { once: true });
        }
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
        const tailnetTracks = new Set<MediaStreamTrack>();
        const tailnetGuard = tailnetOnly ? watchWebRtcTailnetPath(peer, verified => {
          for (const track of tailnetTracks) track.enabled = verified;
          if (verified && isCurrentHost()) reportPeerState('connected');
        }) : null;
        if (tailnetGuard) {
          connection.tailnetGuardCleanup = () => {
            tailnetGuard.dispose();
            for (const track of tailnetTracks) track.stop();
            tailnetTracks.clear();
          };
        }
        const replaceCurrentVideoWithIpcFrameFallback = async (
          reason: string,
          resolutionHint?: DesktopCaptureResolutionHint
        ): Promise<{ ok: true } | { ok: false; error: string }> => {
          if (!isCurrentHost()) {
            return { ok: false, error: 'Host connection is no longer current' };
          }
          let closeFallback: (() => void) | null = null;
          try {
            const previousStream = connection.mediaStream;
            const previousCleanup = connection.mediaCleanup;
            const fallbackCapture = await createIpcFrameWebRtcMediaStream(normalizedRequest, {
              width: resolutionHint?.width,
              height: resolutionHint?.height,
              fps: DESKTOP_WEBRTC_IPC_FRAME_FALLBACK_FPS,
              onAudioUnavailable:onNativeAudioUnavailable,
              // Only replace the video sender; its existing audio lease stays owned below.
              includeSpeakerAudio:false,
            });
            let fallbackClosed = false;
            closeFallback = () => {
              if (fallbackClosed) return;
              fallbackClosed = true;
              for (const track of fallbackCapture.mediaStream.getVideoTracks()) tailnetTracks.delete(track);
              try { fallbackCapture.cleanup(); } catch { /* Still close owned tracks. */ }
              stopMediaStreamTracks(fallbackCapture.mediaStream);
            };
            if (!isCurrentHost() || connection.mediaStream !== previousStream) {
              return { ok: false, error: 'Host capture changed before fallback replacement' };
            }
            const [fallbackVideoTrack] = fallbackCapture.mediaStream.getVideoTracks();
            if (!fallbackVideoTrack) {
              return { ok: false, error: 'IPC frame fallback returned no video track' };
            }
            fallbackVideoTrack.contentHint = 'detail';
            const videoSenders = peer.getSenders().filter(sender => sender.track?.kind === 'video');
            if (videoSenders.length === 0) {
              return { ok: false, error: 'No video sender was available for fallback replacement' };
            }
            if (tailnetGuard) {
              fallbackVideoTrack.enabled = tailnetGuard.refresh();
              tailnetTracks.add(fallbackVideoTrack);
            }
            // Wait for every replacement, including a partial failure, before
            // disposing the candidate that an in-flight sender could still use.
            const replacements = await Promise.allSettled(
              videoSenders.map(sender => sender.replaceTrack(fallbackVideoTrack))
            );
            if (tailnetGuard) {
              for (const track of tailnetTracks) {
                if (track.kind !== 'video' || peer.getSenders().some(sender => sender.track === track)) continue;
                tailnetTracks.delete(track);
                track.stop();
              }
            }
            const failed = replacements.find(result => result.status === 'rejected');
            if (failed?.status === 'rejected') throw failed.reason;
            if (!isCurrentHost() || connection.mediaStream !== previousStream) {
              return { ok: false, error: 'Host capture changed during fallback replacement' };
            }
            const audioUsesPreviousCapture = peer.getSenders().some(sender =>
              sender.track?.kind === 'audio' && (tailnetGuard
                ? previousStream.getAudioTracks().length > 0
                : previousStream.getAudioTracks().includes(sender.track))
            );
            displayStream = fallbackCapture.mediaStream;
            mediaCleanup = closeFallback;
            connection.mediaStream = displayStream;
            connection.mediaCleanup = mediaCleanup;
            closeFallback = null; // Ownership has moved to this exact connection.
            if (audioUsesPreviousCapture) {
              // Its unchanged audio sender still needs the original lease. Keep
              // it separately so later video replacements close only their own
              // fallback rather than chaining obsolete video captures forever.
              connection.retainedAudioCaptureCleanup = previousCleanup;
            } else {
              previousCleanup?.();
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
          } finally {
            closeFallback?.();
          }
        };
        const setViewerAway = (away: boolean) =>
          collaborationRoomsRef.current.get(collaborationTargetKey(request))?.setAway(request.webrtcSessionId, away);
        const markDisconnectedGraceStarted = () => {
          if (connection.disconnectedAt == null) {
            connection.disconnectedAt = Date.now();
          }
          setViewerAway(true);
        };
        const clearDisconnectedGrace = () => {
          connection.disconnectedAt = null;
          setViewerAway(false);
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
          if (usesMacScreenControlCapture()) {
            cleanupHostConnection(request.webrtcSessionId);
            return;
          }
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
                !connection.mediaStream.getVideoTracks().includes(track) ||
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
            const pendingCandidate = pendingViewerIceCandidates.shift();
            const candidate = pendingCandidate ? applyIceCandidatePolicy(pendingCandidate, 'viewer') : null;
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
            if (!tailnetGuard) reportPeerState('connected');
            else if (!tailnetGuard.refresh()) return;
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
          finishRemoteDesktopHostOnTerminalPeer(peer.connectionState, reportPeerState, stopHostForCurrentRequest);
        };

        const joinInputCollaboration = (channel: RTCDataChannel) => {
          getCollaborationRoom().join(request.webrtcSessionId, request.viewerEmail, state => {
            if (isCurrentHost() && channel.readyState === 'open' && channel.bufferedAmount < 128 * 1024)
              channel.send(JSON.stringify(state));
          });
        };

        let standbyChannel: RTCDataChannel | null = null;
        const attachStandbyChannel = (channel: RTCDataChannel) => {
          if (standbyChannel || tailnetOnly || !usesMacScreenControlCapture() ||
              !normalizedRequest.chatSessionId?.startsWith('stream-only-') ||
              normalizedRequest.registeredDeviceId || normalizedRequest.sendViewerMicrophoneAudio ||
              (normalizedRequest.streamType ?? 'desktop') !== 'desktop' ||
              !channel.ordered || channel.maxRetransmits !== null || channel.maxPacketLifeTime !== null) {
            channel.close();
            return;
          }
          standbyChannel = channel;
          let expiry: number | undefined;
          let busy = false;
          let senders: { sender: RTCRtpSender; kind: string }[] = [];
          const close = () => {
            window.clearTimeout(expiry);
            expiry = undefined;
            if (connection.inputQueueClosed && isCurrentHost()) stopHostForCurrentRequest();
          };
          channel.addEventListener('close', close, { once: true });
          channel.onmessage = ({ data }) => {
            if (busy || !isCurrentHost() || (data !== 'park' && data !== 'resume')) return;
            const reply = (available: boolean) => {
              if (channel.readyState === 'open') channel.send(data + (available ? ':ok' : ':unavailable'));
            };
            busy = true;
            void (async () => {
              if (data === 'park') {
                if (!connection.mediaCleanup || connection.inputQueueClosed || connection.desktopPointerDown || connection.webAuthnCleanup ||
                    connection.reliableInputPendingCount || connection.moveInputInFlight ||
                    connection.pendingMoveMessage || connection.pendingTypeInputBatch ||
                    connection.typeInputDispatchesPending || connection.pendingScrollInputBatch ||
                    connection.scrollInputDispatchesPending || connection.recoveringStalledCapture) {
                  reply(false);
                  return;
                }
                senders = peer.getSenders().flatMap(sender =>
                  sender.track ? [{ sender, kind: sender.track.kind }] : []);
                if (!senders.some(entry => entry.kind === 'video')) {
                  reply(false);
                  return;
                }
                connection.inputQueueClosed = true;
                collaborationRoomsRef.current.get(collaborationTargetKey(request))?.leave(request.webrtcSessionId);
                if (connection.cursorMetadataTimer != null) {
                  window.clearInterval(connection.cursorMetadataTimer);
                  connection.cursorMetadataTimer = null;
                }
                expiry = window.setTimeout(close, DIRECT_DESKTOP_STANDBY_MS);
                await Promise.all(senders.map(({ sender }) => sender.replaceTrack(null)));
                if (!isCurrentHost() || channel.readyState !== 'open') return;
                const releaseCapture = connection.mediaCleanup;
                connection.mediaStream = new MediaStream();
                connection.mediaCleanup = null;
                releaseCapture?.();
                reply(true);
                console.info('[RemoteDesktopWebRtcHost] Direct desktop standby parked');
                return;
              }
              if (!connection.inputQueueClosed || expiry === undefined) {
                reply(false);
                return;
              }
              // Reacquire through native IPC for this exact still-authorized session.
              // Reusing an already-live shared capture would skip that fresh check.
              const capture = await acquireMacScreenControlCapture();
              if (!isCurrentHost() || channel.readyState !== 'open') {
                capture.cleanup();
                stopMediaStreamTracks(capture.mediaStream);
                return;
              }
              connection.mediaStream = capture.mediaStream;
              connection.mediaCleanup = () => {
                try { capture.cleanup(); } finally { stopMediaStreamTracks(capture.mediaStream); }
              };
              for (const track of capture.mediaStream.getVideoTracks()) monitorVideoTrack(track);
              await Promise.all(senders.map(({ sender, kind }) =>
                sender.replaceTrack(capture.mediaStream.getTracks().find(track => track.kind === kind) ?? null)));
              if (!isCurrentHost() || channel.readyState !== 'open') return;
              capture.refresh();
              window.clearTimeout(expiry);
              expiry = undefined;
              connection.lastHostStatsSample = null;
              connection.stalledCaptureSampleCount = 0;
              connection.inputQueueClosed = false;
              for (const input of openInputChannels) {
                if (input.label === WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL) joinInputCollaboration(input);
              }
              if (connection.cursorMetadataChannel?.readyState === 'open') {
                startHostCursorMetadataPublisher(connection, connection.cursorMetadataChannel);
              }
              reply(true);
              console.info('[RemoteDesktopWebRtcHost] Direct desktop standby resumed');
            })().catch(error => {
              console.warn('[RemoteDesktopWebRtcHost] Direct desktop standby failed', error);
              close();
            }).finally(() => { busy = false; });
          };
        };

        peer.ondatachannel = event => {
          const channel = event.channel;
          if (watchOnly) {
            channel.close();
            return;
          }
          if (channel.label === DIRECT_DESKTOP_STANDBY_CHANNEL) {
            attachStandbyChannel(channel);
            return;
          }
          if (channel.label === WEB_AUTHN_CHANNEL_LABEL) {
            const invokeWebAuthn = getElectronInvoke();
            if (!invokeWebAuthn || !isCurrentHost() || connection.webAuthnCleanup ||
                normalizedRequest.registeredDeviceId ||
                (normalizedRequest.streamType && normalizedRequest.streamType !== 'desktop') ||
                !channel.ordered || channel.maxRetransmits !== null || channel.maxPacketLifeTime !== null) {
              channel.close();
              return;
            }
            const cleanupWebAuthn = attachDesktopWebAuthnHost({
              channel,
              peer,
              scope: {
                webrtcSessionId: request.webrtcSessionId,
                chatSessionId: request.chatSessionId ?? currentSessionId,
                streamId: request.streamId,
              },
              invoke: invokeWebAuthn,
              isCurrent: () => isCurrentHost() && (!tailnetGuard || tailnetGuard.refresh()),
              onClosed: () => {
                if (connection.webAuthnCleanup === cleanupWebAuthn) {
                  connection.webAuthnCleanup = null;
                }
              },
            });
            connection.webAuthnCleanup = cleanupWebAuthn;
            return;
          }
          if (
            channel.label !== WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL &&
            channel.label !== WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL
          ) {
            return;
          }
          const markChannelOpen = () => {
            if (isCurrentHost()) {
              openInputChannels.add(channel);
              if (channel.label === WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL && !connection.inputQueueClosed) {
                joinInputCollaboration(channel);
              }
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
            if (channel.label === WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL) {
              if (reducedVideo) {
                reducedVideo = false;
                void refreshQuality();
              }
              releaseHeldDesktopPointer(connection, 'input-channel-closed');
              collaborationRoomsRef.current.get(collaborationTargetKey(request))?.leave(request.webrtcSessionId);
            }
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
            if (!isCurrentHost() || connection.inputQueueClosed || (tailnetGuard && !tailnetGuard.refresh())) {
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
            if (channel.label === WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL &&
                (request.streamType ?? 'desktop') === 'desktop' &&
                parsed && typeof parsed === 'object' && 'type' in parsed &&
                parsed.type === DESKTOP_VIDEO_DEMAND && 'reduced' in parsed &&
                typeof parsed.reduced === 'boolean') {
              if (reducedVideo !== parsed.reduced) {
                reducedVideo = parsed.reduced;
                void refreshQuality();
              }
              return;
            }
            const collaborationRoom = collaborationRoomsRef.current.get(collaborationTargetKey(request));
            if (parsed && typeof parsed === 'object' && collaborationRoom?.receive(
              request.webrtcSessionId, parsed as Record<string, unknown>,
              request.chatSessionId && request.employeeId
                ? JSON.stringify([request.employeeId, request.chatSessionId]) : undefined)) return;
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
            if (!collaborationRoom?.hasControl(request.webrtcSessionId)) {
              logIgnoredInput(collaborationRoom ? 'not-in-control' : 'no-viewer-room',
                parsed.type, request.webrtcSessionId);
              return;
            }
            // Hot path: do not log every input message (keys, moves, clicks). Logging
            // (incl. object serialization) adds latency and makes mouse/typing feel laggy.
            // Re-enable only behind a debug flag for diagnostics.
            const receivedAt = Date.now();
            connection.lastInputReceivedAt = receivedAt;
            if (channel.label === WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL &&
                (parsed.type === 'move' || parsed.type === 'mouseDrag')) {
              const motionAtMs = performance.now();
              const previousMotionAtMs = connection.lastVolatileMotionAtMs;
              connection.lastVolatileMotionAtMs = motionAtMs;
              if (previousMotionAtMs !== null) {
                const gapMs = motionAtMs - previousMotionAtMs;
                const gaps = connection.volatileMotionGaps;
                gaps.count += 1;
                if (gapMs <= 2) gaps.atMost2Ms += 1;
                if (gapMs >= 200) gaps.atLeast200Ms += 1;
                gaps.maxMs = Math.max(gaps.maxMs, gapMs);
              }
            }
            const nativeDesktop = parsed.target.streamType === 'desktop' &&
              !parsed.target.registeredDeviceId;
            if (nativeDesktop) {
              const isPointerMotion = parsed.type === 'move' || parsed.type === 'mouseDrag';
              if (isPointerMotion) {
                // An unordered hover sent before button-down can arrive during
                // or after the drag. It must never release or reposition it.
                if ((parsed.seq != null && parsed.seq <= connection.desktopPointerBoundarySeq) ||
                    (parsed.type === 'move' && connection.desktopPointerDown) ||
                    (parsed.type === 'mouseDrag' && !connection.desktopPointerDown)) {
                  return;
                }
                const pending = connection.pendingMoveMessage?.message;
                if (pending?.seq != null && parsed.seq != null && pending.seq >= parsed.seq) return;
              }
              if (parsed.type === 'mouseDown' || parsed.type === 'mouseUp' ||
                  parsed.type === 'click' || parsed.type === 'drag') {
                if (parsed.type === 'mouseUp' && connection.desktopPointerDown &&
                    connection.pendingMoveMessage?.message.type === 'mouseDrag') {
                  flushPendingMoveInput(connection, true);
                } else {
                  connection.pendingMoveMessage = null;
                }
                connection.desktopPointerDown = parsed.type === 'mouseDown';
                connection.desktopPointerBoundarySeq = Math.max(
                  connection.desktopPointerBoundarySeq,
                  parsed.seq ?? 0
                );
              }
              if (parsed.type === 'mouseDown' || (parsed.type === 'mouseDrag' && connection.desktopPointerDown)) {
                connection.heldDesktopPointer = { message: parsed, sessionId: currentSessionId };
                if (connection.heldDesktopPointerTimer != null) window.clearTimeout(connection.heldDesktopPointerTimer);
                connection.heldDesktopPointerTimer = window.setTimeout(() => {
                  connection.heldDesktopPointerTimer = null;
                  releaseHeldDesktopPointer(connection, 'no-release-from-viewer');
                }, WEBRTC_HELD_DESKTOP_POINTER_IDLE_RELEASE_MS);
              } else if (parsed.type === 'mouseUp' || parsed.type === 'click' || parsed.type === 'drag') {
                connection.heldDesktopPointer = null;
                if (connection.heldDesktopPointerTimer != null) {
                  window.clearTimeout(connection.heldDesktopPointerTimer);
                  connection.heldDesktopPointerTimer = null;
                }
              }
            }
            if (parsed.type === 'move' || parsed.type === 'mouseDrag') {
              connection.pendingMoveMessage = {
                message: parsed,
                sessionId: currentSessionId,
                receivedAt,
              };
              if (nativeDesktop || parsed.type === 'mouseDrag') {
                // Start the first native pointer sample immediately. The one
                // in-flight dispatch still coalesces later positions.
                flushPendingMoveInput(connection);
              } else {
                scheduleMoveDispatch(connection);
              }
              return;
            }
            if (parsed.type === 'type') {
              if (connection.pendingScrollInputBatch) {
                flushPendingScrollInput(connection, true);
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
                  flushPendingTypeInput(connection, true);
                }
                connection.pendingTypeInputBatch = {
                  message: parsed,
                  sessionId: currentSessionId,
                  receivedAt,
                };
              }
              // Send the first text immediately. Later text can coalesce while
              // the native dispatcher is busy with the previous batch.
              flushPendingTypeInput(connection);
              return;
            }
            if (parsed.type === 'scroll') {
              if (connection.pendingTypeInputBatch) {
                flushPendingTypeInput(connection, true);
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
            if (!nativeDesktop) flushPendingMoveInput(connection);
            // Chunk transfers use the authenticated HTTP lane only. Never reinterpret
            // versioned events or an older viewer's partial fileDrop as a whole file.
            if ((parsed as {type:string}).type === 'fileDropChunkV1' ||
                parsed.type === 'fileDrop' &&
                ['transferId','chunkIndex','chunkCount'].some(key => key in parsed)) return;
            const reliableMessage = parsed;
            flushPendingBufferedInput(connection);
            void enqueueReliableInput(connection, reliableMessage, currentSessionId, receivedAt)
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
                if (parsed.type === 'key' && parsed.keyHoldId && channel.readyState === 'open') {
                  // The authenticated direct peer receives only a generic
                  // revocation, never another viewer's identity or native data.
                  try { channel.send(JSON.stringify({ type: 'aglit-app-input-unavailable', seq: parsed.seq })); }
                  catch { /* Native expiry still releases the disconnected owner. */ }
                }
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
          if (watchOnly || !isCurrentHost()) {
            return;
          }
          if (event.track.kind !== 'audio') {
            return;
          }
          if (request.sendViewerMicrophoneAudio !== true) {
            console.warn('[RemoteDesktopWebRtcHost] Ignoring unexpected viewer audio track', {
              sessionId: currentSessionId,
              streamId: request.streamId,
              webrtcSessionId: request.webrtcSessionId,
            });
            return;
          }
          if (request.registeredDeviceId && request.registeredDeviceId !== request.primaryLaptopDeviceId) {
            void reportHostError({
              code: 'viewer-microphone-unavailable',
              recoverable: false,
              message: 'This device stream does not support microphone forwarding.',
            });
            return;
          }
          stopRemoteAudioPlayback(connection.viewerAudioElement);
          const audio = new Audio();
          connection.viewerAudioElement = audio;
          void attachRemoteAudioTrack({
            audio,
            isCurrent: () => isCurrentHost() && connection.viewerAudioElement === audio,
            track: event.track,
            onRouted: deviceLabel => {
              void getElectronInvoke()?.('remote-desktop:microphone-route-status', { ok: true, device: deviceLabel })?.catch(() => {});
            },
            setupCable: async () => {
              const invokeSetup = getElectronInvoke();
              if (!invokeSetup) return { success: false };
              return await invokeSetup('remote-desktop:setup-microphone-cable') as MicrophoneCableSetupResult;
            },
            onPlayError: error => {
              void getElectronInvoke()?.('remote-desktop:microphone-route-status', {
                ok: false, message: error instanceof Error ? error.message : String(error),
              })?.catch(() => {});
              void reportHostError({
                code: 'viewer-microphone-unavailable',
                recoverable: false,
                message: error instanceof Error ? error.message : 'Remote microphone routing failed. Check the virtual audio cable on the remote computer.',
              });
              console.error('[RemoteDesktopWebRtcHost] Failed to route viewer microphone audio: '
                + (error instanceof Error ? error.message : String(error)), {
                sessionId: currentSessionId,
                streamId: request.streamId,
                webrtcSessionId: request.webrtcSessionId,
              });
            },
          });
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
              stopRemoteAudioPlayback(audio);
              if (connection.viewerAudioElement === audio) connection.viewerAudioElement = null;
              logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Viewer audio track ended', {
                sessionId: currentSessionId,
                streamId: request.streamId,
                webrtcSessionId: request.webrtcSessionId,
              });
            },
            { once: true }
          );
        };

        const hostTracks = displayStream.getTracks().filter(track =>
          track.kind !== 'audio' || request.captureSpeakerAudio === true
        );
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
          const senderTrack = tailnetGuard ? track.clone() : track;
          if (tailnetGuard) {
            senderTrack.enabled = false;
            tailnetTracks.add(senderTrack);
          }
          peer.addTrack(senderTrack, displayStream);
        }
        void refreshQuality();

        const preferDirectDesktop = (request.streamType ?? 'desktop') === 'desktop';
        let iceAttempt: WebRtcDesktopIceAttempt | null = tailnetOnly ? 'tailnet' : null;
        const applyIceCandidatePolicy = (candidate: RTCIceCandidateInit, side: 'viewer' | 'host') => {
          if (iceAttempt) return filterWebRtcDesktopIceCandidate(candidate.candidate ?? '', iceAttempt, side) ? candidate : null;
          return candidate;
        };
        const applyIceSdpPolicy = (sdp: string, side: 'viewer' | 'host') => iceAttempt
          ? filterWebRtcDesktopIceSdp(sdp, iceAttempt, side) : sdp;
        if (preferDirectDesktop) {
          let backoff: DesktopSenderBackoff = false;
          let stableSamples = 0;
          let badSamples = 0;
          let previousPairId: string | undefined;
          let previousRtt: number | undefined;
          let sampling = false;
          const sampleTransportQuality = async () => {
            if (sampling || peer.connectionState !== 'connected') return;
            sampling = true;
            try {
              const stats = await peer.getStats();
              if (!isCurrentHost() || peer.connectionState !== 'connected') return;
              const [pair] = getWebRtcSelectedCandidatePairs(stats);
              if (!pair) {
                connection.selectedMediaRoute = null;
                return;
              }
              const local = stats.get(pair.localCandidateId) ?? null;
              const remote = stats.get(pair.remoteCandidateId) ?? null;
              const route = classifyWebRtcCandidatePair(local, remote);
              const candidateTypes = [local?.candidateType, remote?.candidateType];
              const knownPair = candidateTypes.every(type => ['host', 'srflx', 'prflx', 'relay'].includes(type));
              connection.selectedMediaRoute = pair.state === 'succeeded' && knownPair
                ? { sampledAt: Date.now(), route: candidateTypes.includes('relay') ? 'turn' : 'direct' }
                : null;
              const rtt = getFiniteNumber(pair.currentRoundTripTime);
              const rttSwing = pair.id === previousPairId && rtt !== undefined && previousRtt !== undefined
                ? Math.abs(rtt - previousRtt)
                : 0;
              previousPairId = pair.id;
              previousRtt = rtt;
              let jitter = 0;
              stats.forEach(report => {
                if (report.type === 'remote-inbound-rtp' && (report.kind === 'video' || report.mediaType === 'video')) {
                  jitter = Math.max(jitter, getFiniteNumber(report.jitter) ?? 0);
                }
              });
              const badSample = rttSwing >= DESKTOP_BACKOFF_BAD_RTT_SWING_SECONDS ||
                jitter >= DESKTOP_BACKOFF_BAD_JITTER_SECONDS;
              badSamples = badSample ? badSamples + 1 : 0;
              stableSamples = badSample ? 0 : stableSamples + 1;
              const nextBackoff: DesktopSenderBackoff = route === 'host-relay'
                ? 'relay'
                : badSamples >= DESKTOP_BACKOFF_BAD_SAMPLES
                  ? 'unstable'
                  // Stay backed off until the route has been quiet for four samples.
                  : backoff === 'unstable' && stableSamples < 4 ? 'unstable' : false;
              if (nextBackoff === backoff) return;
              transportBackoff = nextBackoff;
              if (await refreshQuality()) {
                backoff = nextBackoff;
                logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Desktop transport quality profile changed', {
                  webrtcSessionId: request.webrtcSessionId,
                  route,
                  backoff,
                });
              }
            } catch (error) {
              logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Failed to sample transport quality', { error });
            } finally {
              sampling = false;
            }
          };
          connection.transportQualityTimer = window.setInterval(() => {
            void sampleTransportQuality();
          }, 3_000);
        }
        peer.onicecandidate = event => {
          if (!event.candidate) {
            logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Finished emitting host ICE candidates', {
              streamId: request.streamId,
              webrtcSessionId: request.webrtcSessionId,
              hostCandidateCount,
            });
            return;
          }
          const rawCandidate = event.candidate.toJSON();
          const candidate = applyIceCandidatePolicy(rawCandidate, 'host');
          if (!candidate) return;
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
                candidate,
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
                employeeId: activeEmployeeId,
                from: 'host',
                candidate,
              },
              query: {
                employeeId: activeEmployeeId,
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
          const useElectronBridge = canUseElectronWebRtcSignalingBridge();
          let nextPollDelayMs = useElectronBridge ? 0 : HOST_EVENT_HTTP_POLL_GAP_MS;
          const pollStartedAt = Date.now();
          try {
            const payload = useElectronBridge
              ? ((await (async () => {
                  const electronInvoke = getElectronInvoke();
                  if (!electronInvoke) {
                    throw new Error('Electron signaling bridge unavailable for host event polling');
                  }
                  return electronInvoke('remote-desktop:webrtc-get-host-events', {
                    sessionId: request.webrtcSessionId,
                    since: connection.since,
                    waitMs: HOST_EVENT_IPC_WAIT_MS,
                  });
                })()) as LocalWebRtcEventsResult)
              : await getRuntimeAPI().requestEndpoint(
                  RuntimeApiEndpoint.GET_REMOTE_DESKTOP_WEB_RTC_EVENTS,
                  {
                    input: {
                      sessionId: currentSessionId,
                      webrtcSessionId: request.webrtcSessionId,
                      employeeId: activeEmployeeId,
                      role: 'host',
                      since: connection.since,
                      waitMs: HOST_EVENT_HTTP_LONG_POLL_WAIT_MS,
                    },
                    query: {
                      employeeId: activeEmployeeId,
                      role: 'host',
                      since: connection.since,
                      waitMs: HOST_EVENT_HTTP_LONG_POLL_WAIT_MS,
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
            if (!useElectronBridge) {
              nextPollDelayMs = nextWebRtcHttpSignalingPollDelayMs({
                heldMs: Date.now() - pollStartedAt,
                receivedEvents: events.length > 0,
                busyWaitBackoffMs: HOST_EVENT_HTTP_HEARTBEAT_GAP_MS,
              });
            } else if (events.length === 0 && Date.now() - pollStartedAt < HOST_EVENT_IPC_MIN_HELD_MS) {
              // Main returned without holding the wait (older generation): do not spin.
              nextPollDelayMs = HOST_EVENT_IPC_RETRY_MS;
            }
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
                    const offer = readWebRtcDesktopIceAttemptFromOffer(String(event.payload.sdp));
                    if (!tailnetOnly && preferDirectDesktop) {
                      iceAttempt = offer.attempt;
                      if (iceAttempt === 'tailnet') peer.setConfiguration({ ...peer.getConfiguration(), iceServers: [] });
                    }
                    await peer.setRemoteDescription({
                      type: 'offer',
                      sdp: applyIceSdpPolicy(offer.sdp, 'viewer'),
                    });
                    await flushPendingViewerIceCandidates();
                    for (const transceiver of peer.getTransceivers()) {
                      if (transceiver.sender.track?.kind !== 'video') continue;
                      try {
                        const sendCodec = preferLowLatencyDesktopPublisherCodecs(
                          transceiver,
                          navigator.platform || ''
                        );
                        if (sendCodec) {
                          logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Preferred low-latency send codec', {
                            streamId: request.streamId,
                            webrtcSessionId: request.webrtcSessionId,
                            sendCodec,
                          });
                        }
                      } catch (error) {
                        console.warn('[RemoteDesktopWebRtcHost] Could not reorder desktop send codecs', error);
                      }
                    }
                    const answer = await peer.createAnswer();
                    await peer.setLocalDescription(answer);
                    await waitForIceGatheringComplete(peer, {
                      timeoutMs: WEBRTC_HOST_ANSWER_ICE_GATHERING_TIMEOUT_MS,
                      resolveOnFirstCandidate: true,
                      sessionId: currentSessionId,
                      streamId: request.streamId,
                      webrtcSessionId: request.webrtcSessionId,
                    });
                    const localAnswerSdp = peer.localDescription?.sdp ?? answer.sdp ?? '';
                    return applyIceSdpPolicy(localAnswerSdp, 'host');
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
                        employeeId: activeEmployeeId,
                        from: 'host',
                        sdp: answerSdp,
                      },
                      query: {
                        employeeId: activeEmployeeId,
                      },
                    }
                  );
                }
                logWebRtcHostDebug('[RemoteDesktopWebRtcHost] Host answer submitted', {
                  sessionId: currentSessionId,
                  webrtcSessionId: request.webrtcSessionId,
                  streamId: request.streamId,
                  offerToRemoteDescriptionMs: answerStartedAt - offerReceivedAt,
                  iceAttempt,
                  answerCreateAndSubmitMs: Date.now() - answerStartedAt,
                  startupMs: Date.now() - hostStartRequestedAt,
                });
              } else if (event?.type === 'ice' && event?.payload?.candidate) {
                const rawCandidate = event.payload.candidate as RTCIceCandidateInit;
                const candidate = applyIceCandidatePolicy(rawCandidate, 'viewer');
                if (!candidate) continue;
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
        // This startup attempt is over even if native capture is still pending.
        // Clear only its readiness waiter, without marking the renderer ready.
        if (request.hostAttemptId) {
          void getElectronInvoke()?.('remote-desktop:webrtc-host-ready', {
            webrtcSessionId: request.webrtcSessionId,
            hostAttemptId: request.hostAttemptId,
            success: false,
          }).catch(() => {});
        }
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
            code: error instanceof DesktopDisplayMediaPendingError ? 'desktop_capture_pending' : 'host_start_failed',
            recoverable: error instanceof DesktopDisplayMediaPendingError,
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
      cleanupHostConnection,
      enqueueReliableInput,
      flushPendingBufferedInput,
      flushPendingMoveInput,
      flushPendingScrollInput,
      flushPendingTypeInput,
      markHostSessionClosed,
      recordFanoutHostConnectionPressure,
      ensureCloudflareWhipPublisher,
      releaseSharedCapture,
      scheduleMoveDispatch,
      scheduleScrollInputFlush,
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
    const discoveryStartedAt = Date.now();

    try {
      const payload = canUseElectronWebRtcSignalingBridge()
        ? await (async () => {
            const electronInvoke = getElectronInvoke();
            if (!electronInvoke) {
              return {} as LocalWebRtcPendingSessionsResult;
            }
            return electronInvoke('remote-desktop:webrtc-list-pending-sessions', {
              since: discoverySinceRef.current,
              waitMs: WEBRTC_DISCOVERY_WAIT_MS,
            }) as Promise<LocalWebRtcPendingSessionsResult>;
          })()
        : await getRuntimeAPI().requestEndpoint(
            RuntimeApiEndpoint.LIST_ALL_REMOTE_DESKTOP_WEB_RTC_SESSIONS,
            {
              input: {
                since: discoverySinceRef.current,
              },
              query: { since: discoverySinceRef.current, waitMs: WEBRTC_DISCOVERY_WAIT_MS },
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
            viewerEmail: sessionRecord.viewerEmail,
            registeredDeviceId: sessionRecord.target?.registeredDeviceId,
            primaryLaptopDeviceId: sessionRecord.target?.primaryLaptopDeviceId,
            streamId: String(sessionRecord?.streamId ?? ''),
            webrtcSessionId: sessionKey,
            chatSessionId,
            employeeId: typeof sessionRecord?.employeeId === 'string' ? sessionRecord.employeeId : undefined,
            iceServers: normalizeWebRtcIceServers(sessionRecord?.iceServers),
            tailnetOnly: sessionRecord.tailnetOnly === true,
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
            void startHostForRequest(request).then(handled => {
              if (handled) {
                seenPendingSessionIdsRef.current.add(sessionKey);
              }
            });
          }
          nextDiscoverySince = Math.max(nextDiscoverySince, discoveryTimestamp);
        }
        discoverySinceRef.current = nextDiscoverySince;
      }
    } catch (error) {
      console.warn('[RemoteDesktopWebRtcHost] Failed polling pending sessions:', error);
    } finally {
      pendingSessionPollInFlightRef.current = false;
      pendingSessionPollTimerRef.current = null;
      if (canRunLocalWebRtcHost()) {
        // The device holds discovery open until a session changes. Only a device that
        // answers immediately (an older generation, or an error) needs a pause here.
        const nextDelay =
          Date.now() - discoveryStartedAt >= WEBRTC_DISCOVERY_MIN_HELD_MS ? 0 : WEBRTC_DISCOVERY_RETRY_MS;
        pendingSessionPollTimerRef.current = window.setTimeout(() => {
          void pollPendingSessions();
        }, nextDelay);
      }
    }
  }, [
    buildNoCacheHeaders,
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
      for (const timer of sharedCaptureIdleTimersRef.current.values()) window.clearTimeout(timer);
      sharedCaptureIdleTimersRef.current.clear();
      captureRegistryRef.current.dispose();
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
            selectedMediaRoute: connection.selectedMediaRoute,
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
