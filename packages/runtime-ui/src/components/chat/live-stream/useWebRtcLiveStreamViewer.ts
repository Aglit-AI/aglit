import { requireDirectWebRtcMedia } from '../../../../../desktop-app/shared/remote-media/remote-media-transport-policy';
/* eslint-disable max-lines */
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { VmDisplayVisibilityContext } from './VmDisplayVisibilityContext';

import { RuntimeApiEndpoint } from '@aglit-ai/types';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { isCustomerHostGuestView } from '../../../api/customer-host-transport';
import { createViewerIceQueue } from './viewerIceQueue';
import { getRemoteDeviceId, isRemoteUserChat } from '../../../config/api';
import { isRemoteBrowserContext } from '../../../config/app-execution-context';
import { isNativeViewerHidden } from '../../../utils/mobileAppLifecycle';
import { readDocumentVisibility, subscribeToDocumentVisibility } from '../../../hooks/useDocumentVisibility';
import {
  REGISTERED_DEVICE_HANDSHAKE_TIMEOUT_MS,
  WEBRTC_HANDSHAKE_TIMEOUT_MS,
  WEBRTC_POLL_FAILURE_LIMIT,
  clearWebRtcAttemptForStream,
  enableWebRtcForStream,
  requestWebRtcRetryForStream,
} from './webRtcLiveStreamState';
import {
  getWebRtcVideoProgressSample,
  getFlatWebRtcVideoProgressReason,
  hasWebRtcVideoProgressAdvanced,
  isWebRtcVideoProgressMeasurable,
  type WebRtcVideoProgressSample,
} from './webRtcMediaProgress';
import {
  buildWebRtcViewerBindingKey,
  scheduleWebRtcViewerStart,
  normalizePrimaryDesktopViewerStreamId,
  isWebRtcViewerTransportAuthReady,
  shouldPrimeRemoteSessionAuth,
  shouldBypassWebRtcActiveReconnectCooldown,
  shouldReconnectWebRtcAfterInputChannelLoss,
  shouldRebuildWebRtcViewerOnForeground,
  shouldReconnectWebRtcAfterMediaStall,
  shouldMonitorWebRtcMediaProgress,
  shouldRunWebRtcViewerReconnect,
  shouldUseCloudflareRealtimeDesktopFanout,
  shouldUseCloudflareRealtimeInputTransport,
  type UseWebRtcLiveStreamViewerOptions,
} from './useWebRtcLiveStreamViewerHelpers';
import {
  isMobileWebRtcClient,
  shouldPreserveWebRtcMediaDuringStop,
  shouldTerminateWebRtcSessionOnStop,
} from './webRtcLiveStreamViewerStopPolicy';
import { subscribeWebRtcSignaling } from './webRtcSignalingEvents';
import {
  DIRECT_DESKTOP_STANDBY_CHANNEL,
  directDesktopStandbyKey,
  isDirectDesktopPeerHealthy,
  parkDirectDesktopPeer,
  sendDirectDesktopStandbyAction,
  takeDirectDesktopPeer,
  type DirectDesktopStandbyPeer,
} from './directDesktopStandby';

import {
  createWebRtcPeerConnectionConfiguration,
  getWebRtcErrorMessage,
  classifyWebRtcCandidatePair,
  filterWebRtcDesktopIceCandidate,
  filterWebRtcDesktopIceSdp,
  addWebRtcDesktopIceAttemptToOffer,
  getWebRtcDesktopIceAttempts,
  getWebRtcTurnServersForTransport,
  WEBRTC_DESKTOP_ICE_ORDER,
  type WebRtcDesktopIceAttempt,
  watchWebRtcTailnetPath,
  formatWebRtcDebugPayload,
  getWebRtcSelectedCandidatePairs,
  isHardWebRtcPollingFailure,
  isScopedRemoteChat,
  shouldScheduleWebRtcPollingFailureReconnect,
  shouldKeepConnectedDesktopStaleWebRtcSession,
  shouldTerminateWebRtcSessionAfterPollingFailure,
  isStaleWebRtcSessionFailure,
  isTransientWebRtcFailure,
  isUsablePeerConnection,
  shouldImmediatelyReconnectTerminalWebRtcPeer,
  normalizeWebRtcIceServers,
  normalizeWebRtcViewerTurnServers,
  summarizeWebRtcIceCandidate,
  summarizeWebRtcIceServers,
  summarizeWebRtcSelectedCandidatePairs,
  waitForIceGatheringComplete,
  WEBRTC_SOFT_RETRY_DELAY_MS,
  WEBRTC_SOFT_RETRY_LIMIT,
  WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL,
  WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL,
  WEBRTC_HOST_CURSOR_CHANNEL_LABEL,
  isWebRtcHostCursorMessage,
  isWebRtcHostCursorShape,
  type WebRtcHostCursorMessage,
} from './webRtcLiveStreamShared';
import { getContainedMediaContentRect, getMediaObjectPositionAlignment } from './mediaContentRect';
import { WebRtcViewerReleaseQueue } from './webRtcViewerReleaseQueue';
import { publishWebRtcQualityDebugState } from './webRtcQualityDebugState';
import { collectWebRtcAudioQualityStats } from './webRtcAudioQualityStats';
import { createDefaultCloudflareRealtimeViewerBindings } from './cloudflareRealtimePublicApi';
import { fetchRemoteDesktopCloudTurnServers } from './remoteDesktopCloudTurn';
import { getRemoteUserEmail } from '../../../config/api-auth-storage';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { isDeviceScopedRemoteDesktopStream } from '../remoteDesktopSessionIds';
import { CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED } from './cloudflareRealtimeProtocol';
import { markDeviceReachable } from '../../../utils/deviceReachability';
import {
  CloudflareRealtimeViewer,
  type CloudflareRealtimeViewerEventHandlers,
} from './cloudflareRealtimeViewer';
import {
  buildCloudflareRealtimeViewerHandoffKey,
  claimPendingCloudflareRealtimeViewer,
  consumeCloudflareRealtimeViewerHandoffRequest,
  parkCloudflareRealtimeViewer,
} from './cloudflareRealtimeViewerHandoff';
import {
  buildMobileRemoteDesktopControlLeaseKey,
  clearMobileRemoteDesktopControlLease,
  nextRemoteDesktopInputControlUiState,
  rememberMobileRemoteDesktopControlLease,
  shouldRestoreMobileRemoteDesktopControlLease,
} from './remoteDesktopInputControl';

const WEBRTC_AUTH_TIMEOUT_MS = 12_000;
const WEBRTC_CREATE_SESSION_TIMEOUT_MS = 20_000;
const MOBILE_WEBRTC_CREATE_SESSION_TIMEOUT_MS = 60_000;
const WEBRTC_CREATE_OFFER_TIMEOUT_MS = 8_000;
const WEBRTC_SIGNALING_REQUEST_TIMEOUT_MS = 35_000;
const MOBILE_WEBRTC_SIGNALING_REQUEST_TIMEOUT_MS = 45_000;
const WEBRTC_SIGNALING_RECONNECT_MS = 1_500;
const WEBRTC_SIGNALING_RECONNECT_BACKOFF_MS = 750;
const WEBRTC_SIGNALING_MAX_RECONNECT_MS = 5_000;
// Let the media-progress watchdog decide whether a disconnected peer is truly dead.
// A shorter ICE grace tears down still-renderable video and causes visible flicker.
const WEBRTC_DISCONNECTED_RESTART_GRACE_MS = 40_000;
const WEBRTC_FOCUSED_DISCONNECTED_RESTART_GRACE_MS = 40_000;
const MOBILE_WEBRTC_STARTUP_DISCONNECTED_RESTART_GRACE_MS = 8_000;
const WEBRTC_FOCUS_RETRY_COOLDOWN_MS = 1_000;
const WEBRTC_ACTIVE_RECONNECT_INTERVAL_MS = 10_000;
const CLOUDFLARE_REALTIME_ACTIVE_RECONNECT_INTERVAL_MS = 10_000;
const WEBRTC_RECONNECT_REQUEST_COOLDOWN_MS = 30_000;
const WEBRTC_TRANSIENT_STARTUP_RETRY_MS = 12_000;
const WEBRTC_TRANSIENT_STARTUP_RETRY_MIN_MS = 1_500;
const WEBRTC_STARTUP_FAILURE_NOTICE_THRESHOLD = 3;
const WEBRTC_STARTUP_FAILURE_NOTICE =
  'Live stream connection is failing. Retrying automatically.';
const WEBRTC_STALE_CONNECTING_RESTART_GRACE_MS = 25_000;
const MOBILE_WEBRTC_STALE_CONNECTING_RESTART_GRACE_MS = 45_000;
const WEBRTC_MEDIA_PROGRESS_GRACE_MS = 20_000;
const WEBRTC_MEDIA_PROGRESS_POLL_MS = 2_000;
const WEBRTC_MEDIA_STALLED_SAMPLE_LIMIT = 8;
const WEBRTC_MEDIA_TRANSPORT_STALL_MS = 30_000;
const WEBRTC_DEAD_TRANSPORT_MS = 6_000;
const WEBRTC_DEAD_TRANSPORT_POLL_MS = 1_000;
const MOBILE_WEBRTC_HANDSHAKE_TIMEOUT_MS = 180_000;
const MOBILE_WEBRTC_INITIAL_ICE_GATHERING_TIMEOUT_MS = 3_000;
// The host sends screen audio and video in one media stream. A browser plays the
// tracks of one stream in sync, so it holds each video frame until the audio buffer
// catches up: measured 275 ms from frame arrival to display, against 29 ms for a
// video-only remote desktop. Interactive control needs the frame at once, so give the
// audio its own stream id; both tracks still play, only the lip-sync hold is removed.
const separateRemoteAudioSync = (sdp: string): string =>
  sdp.split(/(?=^m=)/m).map(section => section.startsWith('m=audio')
    ? section
        .replace(/^(a=msid:)(\S+)/gm, '$1$2-audio')
        .replace(/^(a=ssrc:\d+ msid:)(\S+)/gm, '$1$2-audio')
    : section).join('');

const sanitizeRemoteAnswerSdp = (sdp: string): string =>
  separateRemoteAudioSync(sdp.replace(/^a=max-message-size:.*(?:\r?\n)?/gm, ''));

const DESKTOP_SCREEN_CONTENT_START_BITRATE_KBPS = 12_000;
const DESKTOP_SCREEN_CONTENT_MAX_BITRATE_KBPS = 50_000;
const DESKTOP_SCREEN_CONTENT_MIN_BITRATE_KBPS = 4_000;
const WEBRTC_VIEWER_QUALITY_LOG_INTERVAL_MS = 15_000;
// Each side's codec order is what it prefers to RECEIVE, so the viewer's offer
// decides what the host encodes. Hosts encode H.264 in hardware (VideoToolbox on
// macOS, Media Foundation on Windows); VP9/AV1 are software encodes that queue
// frames on 1440p+ screens and made window drags trail the pointer by ~0.5 s.
const DESKTOP_SCREEN_CODEC_PRIORITY = new Map<string, number>([
  ['H264', 0],
  ['VP9', 1],
  ['AV1', 2],
  ['VP8', 3],
  ['H265', 4],
]);
const MOBILE_DESKTOP_SCREEN_CODEC_PRIORITY = new Map<string, number>([
  ['H264', 0],
  ['VP8', 1],
  ['H265', 2],
  ['VP9', 3],
  ['AV1', 4],
]);

type ViewerQualityStatsSample = {
  sampledAt: number;
  inputMessagesSent: number;
  framesDecoded?: number;
  framesDropped?: number;
  bytesReceived?: number;
  qpSum?: number;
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

const prioritizeScreenContentVideoCodecs = (sdp: string, mobileClient: boolean): string => {
  const lines = sdp.split(/\r?\n/);
  const videoSectionStart = lines.findIndex(line => line.startsWith('m=video '));
  if (videoSectionStart < 0) {
    return sdp;
  }
  const nextSectionStart = lines.findIndex(
    (line, index) => index > videoSectionStart && line.startsWith('m=')
  );
  const videoSectionEnd = nextSectionStart < 0 ? lines.length : nextSectionStart;
  const mLineParts = lines[videoSectionStart].trim().split(/\s+/);
  if (mLineParts.length <= 3) {
    return sdp;
  }

  const payloadTypes = mLineParts.slice(3);
  const codecByPayload = new Map<string, string>();
  const rtxAptByPayload = new Map<string, string>();
  for (let index = videoSectionStart + 1; index < videoSectionEnd; index += 1) {
    const rtpMapMatch = /^a=rtpmap:(\S+)\s+([^/\s]+)/i.exec(lines[index]);
    if (rtpMapMatch) {
      codecByPayload.set(rtpMapMatch[1], rtpMapMatch[2].toUpperCase());
      continue;
    }
    const fmtpMatch = /^a=fmtp:(\S+)\s+(.+)$/i.exec(lines[index]);
    if (fmtpMatch) {
      const aptMatch = /(?:^|;)apt=(\S+)/i.exec(fmtpMatch[2]);
      if (aptMatch) {
        rtxAptByPayload.set(fmtpMatch[1], aptMatch[1]);
      }
    }
  }

  const rtxByApt = new Map<string, string[]>();
  for (const [rtxPayload, aptPayload] of rtxAptByPayload.entries()) {
    const entries = rtxByApt.get(aptPayload) ?? [];
    entries.push(rtxPayload);
    rtxByApt.set(aptPayload, entries);
  }

  const mediaPayloads = payloadTypes.filter(payload => {
    const codec = codecByPayload.get(payload);
    return codec && codec !== 'RTX';
  });
  const orderedMediaPayloads = [...mediaPayloads].sort((left, right) => {
    const priorityMap = mobileClient
      ? MOBILE_DESKTOP_SCREEN_CODEC_PRIORITY
      : DESKTOP_SCREEN_CODEC_PRIORITY;
    const leftCodec = codecByPayload.get(left) ?? '';
    const rightCodec = codecByPayload.get(right) ?? '';
    const leftPriority = priorityMap.get(leftCodec) ?? 10;
    const rightPriority = priorityMap.get(rightCodec) ?? 10;
    if (leftPriority !== rightPriority) {
      return leftPriority - rightPriority;
    }
    return payloadTypes.indexOf(left) - payloadTypes.indexOf(right);
  });

  const orderedPayloads: string[] = [];
  const seenPayloads = new Set<string>();
  const appendPayload = (payload: string): void => {
    if (!seenPayloads.has(payload) && payloadTypes.includes(payload)) {
      orderedPayloads.push(payload);
      seenPayloads.add(payload);
    }
  };
  for (const payload of orderedMediaPayloads) {
    appendPayload(payload);
    for (const rtxPayload of rtxByApt.get(payload) ?? []) {
      appendPayload(rtxPayload);
    }
  }
  for (const payload of payloadTypes) {
    appendPayload(payload);
  }
  if (orderedPayloads.length === payloadTypes.length) {
    lines[videoSectionStart] = [...mLineParts.slice(0, 3), ...orderedPayloads].join(' ');
  }
  return lines.join('\r\n');
};

const enhanceScreenContentOfferSdp = (
  sdp: string,
  streamType: string | null | undefined,
  nativeDevice = false
): string => {
  if ((streamType ?? 'desktop') !== 'desktop' || !sdp.trim()) {
    return sdp;
  }

  const lines = sdp.split(/\r?\n/);
  const enhanced: string[] = [];
  let inVideoSection = false;
  let insertedBandwidth = false;
  const videoPayloadTypes = new Set<string>();

  for (const line of lines) {
    if (line.startsWith('m=')) {
      inVideoSection = line.startsWith('m=video ');
      insertedBandwidth = false;
      if (inVideoSection) {
        line
          .split(/\s+/)
          .slice(3)
          .filter(Boolean)
          .forEach(payloadType => videoPayloadTypes.add(payloadType));
      }
      enhanced.push(line);
      continue;
    }

    if (inVideoSection && !insertedBandwidth && line.startsWith('c=')) {
      enhanced.push(line);
      enhanced.push(`b=AS:${DESKTOP_SCREEN_CONTENT_MAX_BITRATE_KBPS}`);
      enhanced.push(`b=TIAS:${DESKTOP_SCREEN_CONTENT_MAX_BITRATE_KBPS * 1000}`);
      insertedBandwidth = true;
      continue;
    }

    if (inVideoSection && line.startsWith('a=fmtp:')) {
      const match = /^a=fmtp:(\S+)\s*(.*)$/.exec(line);
      const payloadType = match?.[1];
      if (payloadType && videoPayloadTypes.has(payloadType)) {
        const existingParams = match?.[2]?.trim() ?? '';
        const paramKeys = new Set(
          existingParams
            .split(';')
            .map(part => part.trim().split('=')[0])
            .filter(Boolean)
        );
        const nextParams = [
          existingParams,
          !paramKeys.has('x-google-start-bitrate')
            ? `x-google-start-bitrate=${DESKTOP_SCREEN_CONTENT_START_BITRATE_KBPS}`
            : '',
          !paramKeys.has('x-google-max-bitrate')
            ? `x-google-max-bitrate=${DESKTOP_SCREEN_CONTENT_MAX_BITRATE_KBPS}`
            : '',
          !paramKeys.has('x-google-min-bitrate')
            ? `x-google-min-bitrate=${DESKTOP_SCREEN_CONTENT_MIN_BITRATE_KBPS}`
            : '',
        ]
          .filter(Boolean)
          .join(';');
        enhanced.push(`a=fmtp:${payloadType} ${nextParams}`);
        continue;
      }
    }

    enhanced.push(line);
  }

  return prioritizeScreenContentVideoCodecs(enhanced.join('\r\n'), isMobileWebRtcClient() || nativeDevice);
};

const shouldLogWebRtcViewerDebug = (): boolean =>
  typeof window !== 'undefined' &&
  ((window as any).__AGLIT_DEBUG_WEBRTC__ === true ||
    window.location.search.includes('debugWebRtc=1') ||
    window.localStorage.getItem('aglit.debugWebRtc') === '1');

const logWebRtcViewerDebug = (message: string, payload?: unknown): void => {
  if (!shouldLogWebRtcViewerDebug()) {
    return;
  }
  if (payload === undefined) {
    console.log(message);
    return;
  }
  console.log(message, payload);
};

const getWebRtcHandshakeTimeoutMs = (registeredDevice: boolean): number => {
  if (isMobileWebRtcClient()) {
    return MOBILE_WEBRTC_HANDSHAKE_TIMEOUT_MS;
  }
  // Let the publisher try native video and its frame fallback on the same peer.
  return registeredDevice ? REGISTERED_DEVICE_HANDSHAKE_TIMEOUT_MS : WEBRTC_HANDSHAKE_TIMEOUT_MS;
};


const shouldCreateChatScopedWebRtcSession = (sessionId: string): boolean => {
  const trimmed = sessionId.trim();
  return trimmed.length > 0 && !trimmed.startsWith('stream-only-');
};

type BrowserCodecCapability = RTCRtpCodec & { preferredPayloadType?: number };

const orderVideoCodecsWithRtx = (
  codecs: RTCRtpCodec[],
  preferredMimeTypes: readonly RegExp[]
): RTCRtpCodec[] => {
  const preferredCodecs = preferredMimeTypes.flatMap(pattern =>
    codecs.filter(codec => pattern.test(codec.mimeType))
  );
  const preferredPayloadTypes = new Set(
    preferredCodecs
      .map(codec => (codec as BrowserCodecCapability).preferredPayloadType)
      .filter((payloadType): payloadType is number => typeof payloadType === 'number')
  );
  const preferredRtxCodecs = codecs.filter(
    codec =>
      /^video\/rtx$/i.test(codec.mimeType) &&
      preferredPayloadTypes.size > 0 &&
      codec.sdpFmtpLine
        ?.split(';')
        .map(part => part.trim())
        .some(part => {
          const [key, value] = part.split('=').map(token => token.trim());
          return key === 'apt' && preferredPayloadTypes.has(Number(value));
        })
  );
  const preferredSet = new Set([...preferredCodecs, ...preferredRtxCodecs]);
  return [
    ...preferredCodecs,
    ...preferredRtxCodecs,
    ...codecs.filter(codec => !preferredSet.has(codec)),
  ];
};

const preferScreenRenderableVideoCodecs = (transceiver: RTCRtpTransceiver, nativeDevice = false): void => {
  const capabilities =
    typeof RTCRtpReceiver !== 'undefined' && typeof RTCRtpReceiver.getCapabilities === 'function'
      ? RTCRtpReceiver.getCapabilities('video')
      : null;
  const codecs = capabilities?.codecs ?? [];
  if (!Array.isArray(codecs) || codecs.length === 0) {
    return;
  }

  if (typeof transceiver.setCodecPreferences !== 'function') {
    return;
  }

  const preferredCodecs = orderVideoCodecsWithRtx(
    codecs,
    isMobileWebRtcClient() || nativeDevice
      ? [/^video\/h264$/i]
      : [/^video\/h264$/i, /^video\/vp9$/i, /^video\/av1$/i, /^video\/vp8$/i]
  );
  try {
    transceiver.setCodecPreferences(preferredCodecs);
    logWebRtcViewerDebug('[WebRTCLiveStreamWindow] Preferred screen codecs for viewer', {
      mobileClient: isMobileWebRtcClient(),
      preferredCodecOrder: preferredCodecs.slice(0, 6).map(codec => codec.mimeType),
      totalCodecCount: codecs.length,
    });
  } catch (error) {
    console.warn('[WebRTCLiveStreamWindow] Failed to set video codec preference', error);
  }
};

const createViewerPeerConnectionConfiguration = (
  iceServers: RTCIceServer[],
  attempt: WebRtcDesktopIceAttempt | null
): RTCConfiguration => {
  if (attempt === 'turn-udp' || attempt === 'turn-tcp') {
    return { iceServers, iceTransportPolicy: 'relay' };
  }
  // Direct and relay candidates race in one session; these servers are already normalized.
  if (attempt === 'direct-or-relay') {
    return { iceServers, iceTransportPolicy: 'all' };
  }
  return createWebRtcPeerConnectionConfiguration(iceServers);
};

const mapHostCursorToVideoOverlay = (
  message: WebRtcHostCursorMessage,
  video: HTMLVideoElement | null,
  surface: HTMLDivElement | null
): { x: number; y: number } | null => {
  if (!surface || !video || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return null;
  }
  const rect = video.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  const contentRect = getContainedMediaContentRect(
    {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    },
    { width: video.videoWidth, height: video.videoHeight },
    getMediaObjectPositionAlignment(video)
  );
  const bounds = message.displayBounds;
  const sourceX =
    bounds && bounds.width > 0
      ? (message.x - bounds.x) / bounds.width
      : message.x / video.videoWidth;
  const sourceY =
    bounds && bounds.height > 0
      ? (message.y - bounds.y) / bounds.height
      : message.y / video.videoHeight;
  if (!Number.isFinite(sourceX) || !Number.isFinite(sourceY) ||
      sourceX < 0 || sourceX >= 1 || sourceY < 0 || sourceY >= 1) return null;
  // The absolute overlay is a child of the input surface, not the video.
  const origin = surface.getBoundingClientRect();
  return {
    x: contentRect.left - origin.left + sourceX * contentRect.width,
    y: contentRect.top - origin.top + sourceY * contentRect.height,
  };
};

const withWebRtcTimeout = async <T>(
  request: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  requestController?: AbortController
): Promise<T> => {
  const controller = requestController ?? new AbortController();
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

const isWebRtcRequestTimeoutError = (error: unknown): boolean =>
  error instanceof Error && /^WebRTC request timed out after \d+ms$/.test(error.message);

const isMobileRecoverableOfferSubmitTimeout = (error: unknown): boolean =>
  isMobileWebRtcClient() && isWebRtcRequestTimeoutError(error);

const getWebRtcOfferSubmitTimeoutMs = (): number => {
  if (!isMobileWebRtcClient()) {
    return WEBRTC_SIGNALING_REQUEST_TIMEOUT_MS;
  }
  return Math.max(MOBILE_WEBRTC_SIGNALING_REQUEST_TIMEOUT_MS, MOBILE_WEBRTC_HANDSHAKE_TIMEOUT_MS);
};

const waitForLocalWebRtcDescription = async (
  peer: RTCPeerConnection,
  setLocalDescriptionPromise: Promise<void>,
  timeoutMs: number
): Promise<void> => {
  if (peer.localDescription?.sdp) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    let intervalId: number | null = null;
    let timeoutId: number | null = null;
    let settled = false;

    const cleanup = () => {
      if (intervalId != null) {
        window.clearInterval(intervalId);
      }
      if (timeoutId != null) {
        window.clearTimeout(timeoutId);
      }
    };
    const finish = (error?: unknown) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
    const checkLocalDescription = () => {
      if (peer.localDescription?.sdp) {
        finish();
      }
    };

    intervalId = window.setInterval(checkLocalDescription, 25);
    timeoutId = window.setTimeout(() => {
      finish(new Error(`WebRTC local description was not available after ${timeoutMs}ms`));
    }, timeoutMs);
    setLocalDescriptionPromise.then(finish).catch(error => {
      if (peer.localDescription?.sdp) {
        finish();
        return;
      }
      finish(error);
    });
    checkLocalDescription();
  });
};

const createLocalWebRtcOffer = async (
  peer: RTCPeerConnection,
  timeoutMs: number
): Promise<RTCSessionDescriptionInit> => {
  let timeoutId: number | null = null;
  try {
    return await Promise.race([
      peer.createOffer(),
      new Promise<RTCSessionDescriptionInit>((_, reject) => {
        timeoutId = window.setTimeout(() => {
          reject(new Error(`WebRTC createOffer timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId != null) {
      window.clearTimeout(timeoutId);
    }
  }
};
type NativeConnectionDetails = {
  step: string;
  peer: string | null;
  ice: string | null;
  gathering: string | null;
  signaling: string | null;
  lastHttpStatus: number | null;
  lastErrorCode: string | number | null;
};
const connectionSteps = new Set([
  'active-reconnect-requested', 'active-reconnect-skipped-stale-session', 'active-reconnect-stale-connecting',
  'after-create-offer', 'after-ice-gathering-for-offer', 'after-local-description-ready-for-offer',
  'after-offer-submit', 'after-session-create', 'after-set-local-description', 'answer-applied',
  'before-create-session', 'before-offer-submit', 'before-set-local-description',
  'cloudflare-realtime-disconnect-diagnostic', 'cloudflare-realtime-session-created', 'cloudflare-realtime-state',
  'cloudflare-realtime-video-track', 'cloudflare-realtime-viewer-handoff-claimed', 'cloudflare-realtime-viewer-handoff-parked',
  'foreground-reconnect-requested', 'foreground-reconnect-skipped', 'handshake-timeout', 'ice-candidate-error',
  'dead-stream-detected', 'ice-state-change', 'input-channel-open', 'media-progress-baseline', 'media-progress-flat',
  'media-progress-stalled-observed', 'media-progress-unmeasurable', 'offer-submit-timeout-continuing',
  'peer-state-change', 'poll-failure', 'reconnect-request-accepted', 'reconnect-request-skipped-background',
  'reconnect-request-skipped-cooldown', 'remote-ice-candidate', 'remote-track', 'signaling-events',
  'soft-reconnect-scheduled', 'start-requested', 'before-auth-check', 'after-auth-check', 'start-skipped-background', 'start-skipped-prerequisites',
  'startup-error', 'startup-transient-retry-scheduled', 'stop-viewer', 'viewer-backgrounded-hidden', 'host-error',
  'viewer-microphone-capture-failed', 'viewer-microphone-track-added',
]);
const connectionStates = {
  peer: ['new', 'connecting', 'connected', 'disconnected', 'failed', 'closed'],
  ice: ['new', 'checking', 'connected', 'completed', 'disconnected', 'failed', 'closed'],
  gathering: ['new', 'gathering', 'complete'],
  signaling: ['stable', 'have-local-offer', 'have-remote-offer', 'have-local-pranswer', 'have-remote-pranswer', 'closed'],
};
const connectionState = (value: unknown, kind: keyof typeof connectionStates): string | null =>
  typeof value === 'string' && connectionStates[kind].includes(value) ? value : null;
const connectionErrorCodes = new Set([
  'AbortError', 'NotAllowedError', 'NetworkError', 'OperationError', 'SecurityError',
  'InvalidStateError', 'NotSupportedError', 'TimeoutError', 'TypeError',
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'HTTP_ERROR',
  'registered_native_video_failed',
]);
const connectionHttpStatus = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
const connectionErrorCode = (value: unknown): string | number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 999
    ? value
    : typeof value === 'string' && connectionErrorCodes.has(value) ? value : null;
const connectionFailure = (error: unknown) => {
  const value = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  const httpStatus = connectionHttpStatus(value.status);
  return { httpStatus, errorCode: connectionErrorCode(value.code) ?? connectionErrorCode(value.name) ?? (httpStatus ? 'HTTP_ERROR' : null) };
};

export const useWebRtcLiveStreamViewer = ({
  employeeId,
  appId,
  appName,
  browserInteractionWindowId,
  browserTabId,
  deviceId,
  registeredDeviceId,
  desktopDisplayId,
  captureSpeakerAudio = true,
  viewerMicrophoneEnabled = false,
  onAudioWarning,
  onDeviceInputWarning,
  onViewerMicrophoneCaptureFailed,
  webAuthnEnabled = false,
  webAuthnGeneration = 0,
  attachWebAuthnPeer,
  restartNonce,
  remoteRuntimeAuthReady,
  sessionId,
  setRestartNonce,
  setWebRtcBootstrapping,
  setWebRtcConnected,
  setWebRtcInputReady,
  onInputSessionBinding,
  recoverInputBindingRef,
  setDesktopInputControl,
  takeDesktopInputControlRef,
  desktopControlTakenOver = false,
  cursorSurfaceRef,
  setRemoteCursorOverlay,
  onHostDisplayBounds,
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
  lastViewerInputAtRef,
  webRtcInstanceTokenRef,
  webRtcPeerRef,
  webRtcPollTimerRef,
  webRtcRestartTimerRef,
  webRtcSessionIdRef,
  webRtcSinceRef,
  webRtcSoftRetryCountRef,
  webRtcStartingRef,
  webRtcStateKey,
  webRtcUnavailableMessage,
  webRtcVideoRef,
  windowId,
  windowName,
}: UseWebRtcLiveStreamViewerOptions): {
  connectionDetails: NativeConnectionDetails | null;
  isRelayedConnection: boolean;
} => {
  const [connectionDetails, setConnectionDetails] = useState<NativeConnectionDetails | null>(null);
  const [isRelayedConnection, setIsRelayedConnection] = useState(false);
  useEffect(() => { setConnectionDetails(null); }, [sessionId, streamId]);
  useEffect(() => { setIsRelayedConnection(false); }, [sessionId, streamId, restartNonce]);
  const { isVisible: isVmDisplayVisible } = useContext(VmDisplayVisibilityContext);
  const canUseCloudflareRealtimePublicAuth =
    !webAuthnEnabled &&
    !registeredDeviceId &&
    shouldUseCloudflareRealtimeDesktopFanout({
      captureSpeakerAudio: captureSpeakerAudio === true,
      deviceId,
      streamId,
      streamType,
      viewerMicrophoneEnabled,
    });
  const viewerTransportAuthReady = isWebRtcViewerTransportAuthReady({
    canUseCloudflareRealtimePublicAuth,
    remoteRuntimeAuthReady,
  });
  const activeReconnectIntervalMs = canUseCloudflareRealtimePublicAuth
    ? CLOUDFLARE_REALTIME_ACTIVE_RECONNECT_INTERVAL_MS
    : WEBRTC_ACTIVE_RECONNECT_INTERVAL_MS;
  const stopWebRtcViewerRef = useRef<
    | ((options?: {
        terminateRemoteSession?: boolean;
        reason?: string;
        preserveRemoteStream?: boolean;
      }) => void)
    | null
  >(null);
  const webRtcStartTimerRef = useRef<number | null>(null);
  const viewerBindingKeyRef = useRef<string | null>(null);
  const viewerAudioOptionsRef = useRef({ captureSpeakerAudio, viewerMicrophoneEnabled });
  const viewerReleaseRef = useRef(new WebRtcViewerReleaseQueue());
  const viewerStartAttemptKeyRef = useRef<string | null>(null);
  const transientStartupFailureCountRef = useRef(0);
  const webRtcStaleSessionStoppedRef = useRef(false);
  const viewerMicrophoneStreamRef = useRef<MediaStream | null>(null);
  const viewerAuthPrimedSessionRef = useRef<string | null>(null);
  const viewerStartupRequestRef = useRef<AbortController | null>(null);
  const viewerSignalSubscriptionRef = useRef<AbortController | null>(null);
  const webRtcResolvedEmployeeIdRef = useRef<string | null>(null);
  const webRtcResolvedChatSessionIdRef = useRef<string | null>(null);
  const webRtcWasBackgroundedRef = useRef(false);
  const webRtcLastFocusRetryAtRef = useRef(0);
  const takeControlRequestedAtRef = useRef<number | null>(null);
  const directStandbyPeerRef = useRef<DirectDesktopStandbyPeer | null>(null);
  const webRtcDisconnectedRestartTimerRef = useRef<number | null>(null);
  const webRtcInputChannelRestartTimerRef = useRef<number | null>(null);
  const webRtcStartupRetryTimerRef = useRef<number | null>(null);
  const webRtcLastReconnectRequestAtRef = useRef(0);
  const webRtcStartAttemptStartedAtRef = useRef(0);
  const viewerQualityLastSampleRef = useRef<ViewerQualityStatsSample | null>(null);
  const viewerQualityLastProgressAtRef = useRef(0);
  const cloudflareRealtimeViewerRef = useRef<CloudflareRealtimeViewer | null>(null);
  const cloudflareRealtimeViewerHandoffKeyRef = useRef<string | null>(null);
  const webAuthnPeerCleanupRef = useRef<(() => void) | null>(null);
  const tailnetPathCleanupRef = useRef<(() => void) | null>(null);
  const nextDesktopIceAttemptRef = useRef<{ key: string; attempt: WebRtcDesktopIceAttempt } | null>(null);
  const isTerminalWebRtcHostError = useCallback(
    (payload: { message?: string; code?: string } | null): boolean => {
      const code = typeof payload?.code === 'string' ? payload.code.toLowerCase() : '';
      const message = typeof payload?.message === 'string' ? payload.message.toLowerCase() : '';
      return (
        code.includes('permission') ||
        code.includes('screen-recording') ||
        code.includes('screen_recording') ||
        message.includes('screen recording permission') ||
        message.includes('screen & system audio recording') ||
        message.includes('permission is denied')
      );
    },
    []
  );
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
      if (isCustomerHostGuestView()) {
        setConnectionDetails(previous => {
          const next: NativeConnectionDetails = {
            step: connectionSteps.has(step) ? step : 'unknown',
            peer: connectionState(webRtcPeerRef.current?.connectionState, 'peer'),
            ice: connectionState(webRtcPeerRef.current?.iceConnectionState, 'ice'),
            gathering: connectionState(webRtcPeerRef.current?.iceGatheringState, 'gathering'),
            signaling: connectionState(webRtcPeerRef.current?.signalingState, 'signaling'),
            lastHttpStatus: connectionHttpStatus(extra?.httpStatus) ?? previous?.lastHttpStatus ?? null,
            lastErrorCode: connectionErrorCode(extra?.errorCode) ?? previous?.lastErrorCode ?? null,
          };
          return previous && (Object.keys(next) as (keyof NativeConnectionDetails)[])
            .every(key => previous[key] === next[key]) ? previous : next;
        });
      }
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
  const requestRateLimitedWebRtcReconnect = useCallback(
    (
      reason: string,
      options: {
        bootstrapping?: boolean;
        clearUnavailable?: boolean;
        ignoreCooldown?: boolean;
      } = {}
    ): boolean => {
      const visibilityState =
        typeof document === 'undefined' ? undefined : document.visibilityState;
      if (
        isNativeViewerHidden() || !shouldRunWebRtcViewerReconnect({
          visibilityState,
          clientActive: webRtcClientActive,
        })
      ) {
        recordViewerDebugStep('reconnect-request-skipped-background', {
          reason,
          visibilityState: visibilityState ?? 'unknown',
        });
        return false;
      }
      const now = Date.now();
      const elapsedMs = now - webRtcLastReconnectRequestAtRef.current;
      if (
        !options.ignoreCooldown &&
        webRtcLastReconnectRequestAtRef.current > 0 &&
        elapsedMs < WEBRTC_RECONNECT_REQUEST_COOLDOWN_MS
      ) {
        recordViewerDebugStep('reconnect-request-skipped-cooldown', {
          reason,
          elapsedMs,
          cooldownMs: WEBRTC_RECONNECT_REQUEST_COOLDOWN_MS,
        });
        return false;
      }

      webRtcLastReconnectRequestAtRef.current = now;
      recordViewerDebugStep('reconnect-request-accepted', { reason });
      if (options.clearUnavailable) {
        setWebRtcUnavailableMessage(null);
      }
      if (options.bootstrapping) {
        setWebRtcBootstrapping(true);
      }
      enableWebRtcForStream(webRtcStateKey);
      clearWebRtcAttemptForStream(webRtcStateKey);
      requestWebRtcRetryForStream(webRtcStateKey);
      viewerStartAttemptKeyRef.current = null;
      setRestartNonce(version => version + 1);
      return true;
    },
    [
      recordViewerDebugStep,
      setRestartNonce,
      setWebRtcBootstrapping,
      setWebRtcUnavailableMessage,
      webRtcStateKey,
    ]
  );
  const stopWebRtcViewer = useCallback(
    (options?: {
      terminateRemoteSession?: boolean;
      reason?: string;
      preserveRemoteStream?: boolean;
    }) => {
      const nextSessionId = webRtcSessionIdRef.current;
      const webAuthnCleanup = webAuthnPeerCleanupRef.current;
      tailnetPathCleanupRef.current?.();
      tailnetPathCleanupRef.current = null;
      webAuthnPeerCleanupRef.current = null;
      webAuthnCleanup?.();
      const cloudflareRealtimeViewer = cloudflareRealtimeViewerRef.current;
      const isCloudflareRealtimeViewer = Boolean(cloudflareRealtimeViewer);
      const stopReason = options?.reason === 'viewer-unmount' && !isVmDisplayVisible()
        ? 'viewer-inactive' : options?.reason ?? 'unspecified';
      const handoffKey = cloudflareRealtimeViewerHandoffKeyRef.current;
      const directPeer = directStandbyPeerRef.current;
      directStandbyPeerRef.current = null;
      const shouldParkDirectPeer = directPeer && !options?.terminateRemoteSession &&
        webRtcConnectedRef.current && isDirectDesktopPeerHealthy(directPeer) &&
        document.visibilityState === 'visible' && readDocumentVisibility() &&
        !viewerMicrophoneStreamRef.current && !captureSpeakerAudio &&
        (stopReason === 'viewer-unmount' || stopReason === 'viewer-target-cleared' ||
          stopReason === 'viewer-target-changed' || stopReason === 'viewer-inactive');
      // A parked relay still receives media. Only keep explicit same-desktop handoffs.
      const shouldHandoffCloudflareRealtimeViewer =
        stopReason === 'viewer-unmount' &&
        !options?.terminateRemoteSession &&
        cloudflareRealtimeViewer !== null &&
        handoffKey !== null &&
        consumeCloudflareRealtimeViewerHandoffRequest(handoffKey);
      cloudflareRealtimeViewerRef.current = null;
      cloudflareRealtimeViewerHandoffKeyRef.current = null;
      if (takeDesktopInputControlRef) {
        takeDesktopInputControlRef.current = null;
      }
      takeControlRequestedAtRef.current = null;
      setDesktopInputControl?.({
        connectedEmails: [],
        hasControl: true,
        ownerEmail: null,
      });
      const shouldTerminateRemoteSession = shouldTerminateWebRtcSessionOnStop(
        stopReason,
        options?.terminateRemoteSession
      );
      // Signaling-session deletion and media continuity are separate concerns.
      // A rollout can legitimately delete the old server-side session while its
      // last decoded MediaStream is still the best visual proof available. Keep
      // that stream attached until the replacement peer produces media.
      const shouldPreserveRemoteStream = shouldPreserveWebRtcMediaDuringStop(
        options?.preserveRemoteStream,
        stopReason
      );
      if (nextSessionId || webRtcPeerRef.current || webRtcStartingRef.current) {
        logWebRtcViewerDebug('[WebRTCLiveStreamWindow] Stopping WebRTC viewer', {
          sessionId,
          streamId,
          webrtcSessionId: nextSessionId,
          stopReason,
          terminateRemoteSession: shouldTerminateRemoteSession,
          preserveRemoteStream: shouldPreserveRemoteStream,
        });
        recordViewerDebugStep('stop-viewer', {
          webrtcSessionId: nextSessionId,
          stopReason,
          terminateRemoteSession: shouldTerminateRemoteSession,
          preserveRemoteStream: shouldPreserveRemoteStream,
        });
      }
      webRtcInstanceTokenRef.current += 1;
      setRemoteCursorOverlay?.(previous => previous.visible ? { ...previous, visible: false } : previous);
      viewerStartupRequestRef.current?.abort();
      viewerStartupRequestRef.current = null;
      viewerSignalSubscriptionRef.current?.abort();
      viewerSignalSubscriptionRef.current = null;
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
        viewerStartAttemptKeyRef.current = null;
      }
      if (webRtcDisconnectedRestartTimerRef.current != null) {
        window.clearTimeout(webRtcDisconnectedRestartTimerRef.current);
        webRtcDisconnectedRestartTimerRef.current = null;
      }
      if (webRtcInputChannelRestartTimerRef.current != null) {
        window.clearTimeout(webRtcInputChannelRestartTimerRef.current);
        webRtcInputChannelRestartTimerRef.current = null;
      }
      if (webRtcStartupRetryTimerRef.current != null) {
        window.clearTimeout(webRtcStartupRetryTimerRef.current);
        webRtcStartupRetryTimerRef.current = null;
      }
      if (shouldParkDirectPeer) {
        directPeer.since = webRtcSinceRef.current;
        directPeer.peer.ondatachannel = null;
        if (directPeer.cursor) directPeer.cursor.onmessage = null;
        parkDirectDesktopPeer(directPeer);
        recordViewerDebugStep('direct-desktop-standby-requested');
      } else if (cloudflareRealtimeViewer) {
        if (shouldHandoffCloudflareRealtimeViewer && handoffKey) {
          recordViewerDebugStep('cloudflare-realtime-viewer-handoff-parked', {
            realtimeSessionId: nextSessionId,
          });
          parkCloudflareRealtimeViewer(handoffKey, cloudflareRealtimeViewer);
        } else {
          cloudflareRealtimeViewer.detachEventHandlers();
          viewerReleaseRef.current.add(() => cloudflareRealtimeViewer.close(true));
        }
      } else {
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
      }
      if (viewerMicrophoneStreamRef.current) {
        for (const track of viewerMicrophoneStreamRef.current.getTracks()) {
          try {
            track.stop();
          } catch {
            // ignore
          }
        }
        viewerMicrophoneStreamRef.current = null;
      }
      webRtcInputReliableChannelRef.current = null;
      webRtcInputVolatileChannelRef.current = null;
      setWebRtcInputReady(false);
      webRtcSessionIdRef.current = null;
      onInputSessionBinding?.(null);
      webRtcSinceRef.current = 0;
      webRtcStartAttemptStartedAtRef.current = 0;
      viewerStartAttemptKeyRef.current = null;
      // Browser viewers can rerender during healthy reconnects, so soft retries keep
      // their signaling session. Hard stops delete it so the desktop host can stop capture.
      const cleanupEmployeeId =
        webRtcResolvedEmployeeIdRef.current ??
        (typeof employeeId === 'string' && employeeId.trim().length > 0 ? employeeId.trim() : null);
      const cleanupChatSessionId = webRtcResolvedChatSessionIdRef.current ?? sessionId;
      if (
        !isCloudflareRealtimeViewer &&
        !shouldParkDirectPeer &&
        shouldTerminateRemoteSession &&
        cleanupChatSessionId &&
        nextSessionId &&
        cleanupEmployeeId
      ) {
        const cleanupAccount = getRemoteUserEmail();
        const release = () =>
          withWebRtcTimeout(
            signal => getRuntimeAPI().requestEndpoint(
              RuntimeApiEndpoint.DELETE_REMOTE_DESKTOP_WEB_RTC_SESSION,
              {
                input: {
                  sessionId: cleanupChatSessionId,
                  webrtcSessionId: nextSessionId,
                  employeeId: cleanupEmployeeId,
                },
                query: {
                  employeeId: cleanupEmployeeId,
                  ...(deviceId ? { deviceId } : {}),
                },
                keepalive: stopReason === 'page-unload',
                signal,
              }
            ),
            WEBRTC_AUTH_TIMEOUT_MS
          );
        const releaseKey = JSON.stringify([
          cleanupAccount, deviceId, cleanupEmployeeId, cleanupChatSessionId, nextSessionId,
        ]);
        viewerReleaseRef.current.add(async () => {
          if (cleanupAccount !== getRemoteUserEmail()) throw Error('Viewer account changed before cleanup');
          try {
            await release();
          } catch (error) {
            // DELETE is idempotent for the original session. Give a transient
            // relay failure one chance to recover even on the final unmount.
            if (stopReason === 'page-unload' || !isTransientWebRtcFailure(error)) throw error;
            await new Promise(resolve => window.setTimeout(resolve, WEBRTC_SOFT_RETRY_DELAY_MS));
            if (cleanupAccount !== getRemoteUserEmail() ||
                (deviceId && getRemoteDeviceId() !== deviceId)) throw error;
            await release();
          }
        }, releaseKey);
      }
      if (!shouldHandoffCloudflareRealtimeViewer && !shouldParkDirectPeer) {
        try {
          webRtcPeerRef.current?.close();
        } catch {
          // ignore
        }
      }
      webRtcPeerRef.current = null;
      webRtcConnectedRef.current = false;
      setWebRtcBootstrapping(false);
      setWebRtcConnected(false);
      if (!shouldPreserveRemoteStream) {
        setWebRtcRemoteStream(null);
      }
      // Retain failed cleanup for the next reconnect; never discard an old lease.
      void viewerReleaseRef.current.flush().catch(error => {
        console.warn('[WebRTCLiveStreamWindow] Viewer release failed', error);
      });
    },
    [
      setDesktopInputControl,
      setRemoteCursorOverlay,
      onInputSessionBinding,
      isVmDisplayVisible,
      captureSpeakerAudio,
      setWebRtcBootstrapping,
      setWebRtcConnected,
      setWebRtcRemoteStream,
      takeDesktopInputControlRef,
      cloudflareRealtimeViewerRef,
      webRtcConnectTimeoutRef,
      webRtcConnectedRef,
      webRtcInstanceTokenRef,
      webRtcPeerRef,
      webRtcPollTimerRef,
      webRtcRestartTimerRef,
      webRtcSessionIdRef,
      webRtcSinceRef,
      webRtcStartingRef,
      webRtcDisconnectedRestartTimerRef,
      sessionId,
      employeeId,
      deviceId,
      recordViewerDebugStep,
      streamType,
    ]
  );

  useEffect(() => {
    if (!registeredDeviceId || !recoverInputBindingRef) return;
    recoverInputBindingRef.current = rejectedSessionId => {
      if (rejectedSessionId !== webRtcSessionIdRef.current ||
          !requestRateLimitedWebRtcReconnect('registered-input-binding-lost', { clearUnavailable: true })) {
        return false;
      }
      // Re-admit the same target through normal signaling. Input on the
      // rejected lease must never be forwarded to the replacement peer.
      stopWebRtcViewer({ reason: 'registered-input-binding-lost', terminateRemoteSession: false, preserveRemoteStream: true });
      setWebRtcBootstrapping(true);
      return true;
    };
    return () => { recoverInputBindingRef.current = null; };
  }, [recoverInputBindingRef, registeredDeviceId, requestRateLimitedWebRtcReconnect,
    setWebRtcBootstrapping, stopWebRtcViewer, webRtcSessionIdRef]);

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

  const startWebRtcViewer = useCallback(async () => {
    const visibilityState = typeof document === 'undefined' ? undefined : document.visibilityState;
    if (
      isNativeViewerHidden() || !shouldRunWebRtcViewerReconnect({
        visibilityState,
        clientActive: webRtcClientActive,
      })
    ) {
      recordViewerDebugStep('start-skipped-background', {
        visibilityState: visibilityState ?? 'unknown',
      });
      return;
    }
    if (
      !webRtcClientActive ||
      !viewerTransportAuthReady ||
      !shouldUseDedicatedWebRtc ||
      !sessionId ||
      !streamId
    ) {
      recordViewerDebugStep('start-skipped-prerequisites');
      logWebRtcViewerDebug(
        '[WebRTCLiveStreamWindow] Skipping WebRTC viewer start because prerequisites are not met',
        {
          shouldUseDedicatedWebRtc,
          remoteRuntimeAuthReady,
          viewerTransportAuthReady,
          webRtcClientActive,
          sessionId,
          streamId,
          hasPeer: Boolean(webRtcPeerRef.current),
          hasWebRtcSessionId: Boolean(webRtcSessionIdRef.current),
          isStarting: webRtcStartingRef.current,
        }
      );
      return;
    }
    if (
      webRtcStartingRef.current ||
      webRtcPeerRef.current ||
      webRtcSessionIdRef.current ||
      cloudflareRealtimeViewerRef.current
    ) {
      logWebRtcViewerDebug(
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
    webRtcStaleSessionStoppedRef.current = false;
    webRtcStartAttemptStartedAtRef.current = Date.now();
    recordViewerDebugStep('start-requested', {
      remoteRuntimeAuthReady,
      viewerTransportAuthReady,
      shouldUseDedicatedWebRtc,
    });
    stopWebRtcViewer({ reason: 'replace-viewer-before-start' });
    const instanceToken = webRtcInstanceTokenRef.current;
    const clearHostCursor = () => {
      if (instanceToken !== webRtcInstanceTokenRef.current) return;
      setRemoteCursorOverlay?.(previous => previous.visible ? { ...previous, visible: false } : previous);
    };
    const receiveHostCursor = (cursor: unknown) => {
      if (instanceToken !== webRtcInstanceTokenRef.current || !isWebRtcHostCursorMessage(cursor)) return;
      onHostDisplayBounds?.(cursor.displayBounds ?? null);
      if (!setRemoteCursorOverlay) return;
      const mapped = mapHostCursorToVideoOverlay(cursor, webRtcVideoRef.current, cursorSurfaceRef.current);
      if (!mapped) return clearHostCursor();
      const cursorShape = isWebRtcHostCursorShape(cursor.cursorShape) ? cursor.cursorShape : 'default';
      const videoCursorFree = cursor.videoCursorFree === true;
      setRemoteCursorOverlay(previous => {
        if (previous.visible && previous.x === mapped.x && previous.y === mapped.y &&
            previous.cursorShape === cursorShape && previous.videoCursorFree === videoCursorFree) return previous;
        return { ...previous, visible: true, ...mapped, cursorShape, videoCursorFree, source: 'host' };
      });
    };
    webRtcStartingRef.current = true;
    setWebRtcBootstrapping(true);
    setWebRtcUnavailableMessage(
      transientStartupFailureCountRef.current >= WEBRTC_STARTUP_FAILURE_NOTICE_THRESHOLD
        ? WEBRTC_STARTUP_FAILURE_NOTICE
        : null
    );
    const targetEmployeeId =
      typeof employeeId === 'string' && employeeId.trim().length > 0 ? employeeId.trim() : null;
    const scopedQuery = {
      ...(deviceId ? { deviceId } : {}),
      ...(targetEmployeeId ? { employeeId: targetEmployeeId } : {}),
    };
    // stopWebRtcViewer releases the starter when it invalidates the instance.
    // An old completion must never clear the lock held by its replacement.
    const scheduleSoftReconnect = (
      reason: string,
      delayMs = WEBRTC_TRANSIENT_STARTUP_RETRY_MS,
      options: { ignoreCooldown?: boolean; clearUnavailable?: boolean } = {}
    ) => {
      recordViewerDebugStep('soft-reconnect-scheduled', { reason, delayMs });
      if (webRtcStartupRetryTimerRef.current != null) {
        window.clearTimeout(webRtcStartupRetryTimerRef.current);
      }
      webRtcStartupRetryTimerRef.current = window.setTimeout(() => {
        webRtcStartupRetryTimerRef.current = null;
        requestRateLimitedWebRtcReconnect(`soft:${reason}`, {
          bootstrapping: true,
          clearUnavailable: options.clearUnavailable,
          ignoreCooldown: options.ignoreCooldown,
        });
      }, delayMs);
    };

    try {
      const scope = useRemoteScopeStore.getState();
      // Console already verified this exact device before exposing its desktop.
      // The signed signaling request still authorizes access on the device.
      const verifiedSelectedDesktop =
        scope.authReady && scope.deviceId === deviceId &&
        scope.activeContext?.deviceId === deviceId &&
        isDeviceScopedRemoteDesktopStream({ deviceId, sessionId, streamType: streamType ?? 'desktop' });
      if (
        !verifiedSelectedDesktop &&
        !canUseCloudflareRealtimePublicAuth &&
        shouldPrimeRemoteSessionAuth({
          isScopedRemoteChat: isScopedRemoteChat(),
          primedSessionId: viewerAuthPrimedSessionRef.current,
          sessionId,
        })
      ) {
        const authController = new AbortController();
        viewerStartupRequestRef.current = authController;
        try {
          recordViewerDebugStep('before-auth-check');
          const auth = await withWebRtcTimeout(
            signal => getRuntimeAPI().checkAuth(sessionId, { signal }),
            WEBRTC_AUTH_TIMEOUT_MS,
            authController
          );
          // Device changes/unmounts can finish while auth is awaiting native
          // credentials. An old response must never create a viewer or prime
          // the new target's authentication state.
          if (instanceToken !== webRtcInstanceTokenRef.current) return;
          recordViewerDebugStep('after-auth-check');
          if (auth.authenticated === false) {
            const authMessage =
              'message' in auth && typeof auth.message === 'string' ? auth.message.trim() : '';
            throw new Error(
              authMessage || 'The selected remote session could not be authenticated.'
            );
          }
          viewerAuthPrimedSessionRef.current = sessionId;
        } catch (error) {
          if (instanceToken !== webRtcInstanceTokenRef.current) return;
          console.warn(
            '[WebRTCLiveStreamWindow] Failed to prime scoped auth before WebRTC create:',
            error
          );
          viewerAuthPrimedSessionRef.current = null;
          throw error;
        } finally {
          if (viewerStartupRequestRef.current === authController) viewerStartupRequestRef.current = null;
        }
      }
      if (instanceToken !== webRtcInstanceTokenRef.current) return;
      const createChatScopedSession = shouldCreateChatScopedWebRtcSession(sessionId);
      const createEndpoint = createChatScopedSession
        ? RuntimeApiEndpoint.CREATE_REMOTE_DESKTOP_WEB_RTC_SESSION
        : RuntimeApiEndpoint.CONNECT_REMOTE_DESKTOP_WEB_RTC_HOST;
      const createPath = createChatScopedSession
        ? `/chats/${sessionId}/remote-desktop/webrtc/sessions`
        : '/chats/remote-desktop/webrtc/connect';
      const isStreamOnlyDesktopSession = sessionId.trim().startsWith('stream-only-');
      const normalizedStreamType =
        isStreamOnlyDesktopSession && !streamType ? 'desktop' : streamType;
      const normalizedStreamId = normalizePrimaryDesktopViewerStreamId(
        isStreamOnlyDesktopSession && (!streamId || streamId === 'remote-desktop')
          ? 'display-1'
          : streamId,
        normalizedStreamType,
        desktopDisplayId
      );
      const normalizedAppId = isStreamOnlyDesktopSession && !appId ? 'desktop' : appId;
      const normalizedAppName = isStreamOnlyDesktopSession && !appName ? 'Desktop' : appName;
      const normalizedWindowId = isStreamOnlyDesktopSession && !windowId ? 'display:1' : windowId;
      const normalizedWindowName =
        isStreamOnlyDesktopSession && !windowName ? 'Desktop' : windowName;
      const normalizedDesktopDisplayId =
        isStreamOnlyDesktopSession && desktopDisplayId == null ? 1 : desktopDisplayId;
      const shouldUseCloudflareRealtimeFanout =
        !webAuthnEnabled &&
        !registeredDeviceId &&
        shouldUseCloudflareRealtimeDesktopFanout({
          captureSpeakerAudio,
          deviceId,
          streamId: normalizedStreamId,
          streamType: normalizedStreamType,
          viewerMicrophoneEnabled,
        });
      logWebRtcViewerDebug('[WebRTCLiveStreamWindow] Connecting WebRTC desktop host', {
        sessionId,
        streamId: normalizedStreamId,
        createPath,
        streamType: normalizedStreamType,
        appId: normalizedAppId ?? null,
        appName: normalizedAppName ?? null,
        windowId: normalizedWindowId ?? null,
        windowName: normalizedWindowName ?? null,
        desktopDisplayId: normalizedDesktopDisplayId ?? null,
        captureSpeakerAudio,
        viewerMicrophoneEnabled,
        transport: shouldUseCloudflareRealtimeFanout ? 'cloudflare-realtime-sfu' : 'direct-webrtc',
      });
      if (shouldUseCloudflareRealtimeFanout && deviceId && normalizedStreamId) {
        recordViewerDebugStep('before-create-session', { createPath, transport: 'cloudflare-realtime-sfu' });
        const resolvedEmployeeId = targetEmployeeId ?? 'root-agent';
        const scope = {
          employeeId: resolvedEmployeeId,
          deviceId: deviceId.trim(),
          sessionId,
          streamId: normalizedStreamId.trim(),
        };
        const viewerEmail = getRemoteUserEmail();
        const mobileControlLeaseKey = isMobileWebRtcClient()
          ? buildMobileRemoteDesktopControlLeaseKey({
              deviceId: scope.deviceId,
              streamId: scope.streamId,
              viewerEmail,
            })
          : null;
        const mobileControlLeaseStorage =
          typeof window === 'undefined' ? null : window.localStorage;
        const bindings = createDefaultCloudflareRealtimeViewerBindings(scope);
        const viewerEventHandlers: CloudflareRealtimeViewerEventHandlers = {
          onDisconnectDiagnostic: diagnostic => {
            if (instanceToken === webRtcInstanceTokenRef.current) {
              recordViewerDebugStep('cloudflare-realtime-disconnect-diagnostic', {
                ...diagnostic,
              });
            }
          },
          onCursor: receiveHostCursor,
          onPeer: peer => {
            if (instanceToken === webRtcInstanceTokenRef.current) {
              webRtcPeerRef.current = peer;
            }
          },
          onInputStateChange: ready => {
            if (instanceToken === webRtcInstanceTokenRef.current) {
              setWebRtcInputReady(ready);
            }
          },
          onInputControlState: state => {
            if (instanceToken !== webRtcInstanceTokenRef.current) {
              return;
            }
            const next = nextRemoteDesktopInputControlUiState({
              incoming: {
                connectedEmails: Array.isArray(state.connectedEmails) ? state.connectedEmails : [],
                distinctViewerCount: state.distinctViewerCount,
                connectedViewerCount:
                  typeof state.connectedViewerCount === 'number'
                    ? state.connectedViewerCount
                    : undefined,
                hasControl: state.hasControl === true,
                ownerEmail: typeof state.ownerEmail === 'string' ? state.ownerEmail : null,
                ownerViewerSessionId:
                  typeof state.ownerViewerSessionId === 'string'
                    ? state.ownerViewerSessionId
                    : state.ownerViewerSessionId === null
                      ? null
                      : undefined,
                viewerEmail: getRemoteUserEmail(),
                viewerSessionId: webRtcSessionIdRef.current,
              },
              takeControlRequestedAt: takeControlRequestedAtRef.current,
            });
            takeControlRequestedAtRef.current = next.takeControlRequestedAt;
            if (next.state.hasControl) {
              rememberMobileRemoteDesktopControlLease({
                key: mobileControlLeaseKey,
                storage: mobileControlLeaseStorage,
              });
            } else if (
              next.state.ownerEmail &&
              viewerEmail &&
              next.state.ownerEmail.toLowerCase() !== viewerEmail.toLowerCase()
            ) {
              clearMobileRemoteDesktopControlLease({
                key: mobileControlLeaseKey,
                storage: mobileControlLeaseStorage,
              });
            }
            setDesktopInputControl?.(next.state);
          },
          onSession: realtimeSessionId => {
            if (instanceToken === webRtcInstanceTokenRef.current) {
              webRtcSessionIdRef.current = realtimeSessionId;
              onInputSessionBinding?.({
                viewerStateKey: webRtcStateKey,
                webrtcSessionId: realtimeSessionId,
                chatSessionId: sessionId,
              });
              recordViewerDebugStep('cloudflare-realtime-session-created', {
                realtimeSessionId,
              });
            }
          },
          onStateChange: state => {
            if (instanceToken !== webRtcInstanceTokenRef.current) {
              return;
            }
            recordViewerDebugStep('cloudflare-realtime-state', { state });
            if (state === 'reconnecting') {
              webRtcStartingRef.current = true;
              webRtcStartAttemptStartedAtRef.current = Date.now();
              setWebRtcBootstrapping(true);
            }
            if (state === 'connected') {
              webRtcStartingRef.current = false;
              setWebRtcBootstrapping(false);
            }
          },
          onStream: remoteStream => {
            if (instanceToken !== webRtcInstanceTokenRef.current || !remoteStream) {
              return;
            }
            setWebRtcRemoteStream(remoteStream);
            if (remoteStream.getVideoTracks().length === 0) {
              return;
            }
            if (webRtcConnectTimeoutRef.current != null) {
              window.clearTimeout(webRtcConnectTimeoutRef.current);
              webRtcConnectTimeoutRef.current = null;
            }
            webRtcStartingRef.current = false;
            transientStartupFailureCountRef.current = 0;
            webRtcConnectedRef.current = true;
            webRtcSinceRef.current = Date.now();
            setWebRtcConnected(true);
            setWebRtcBootstrapping(false);
            setWebRtcUnavailableMessage(null);
            enableWebRtcForStream(webRtcStateKey);
            clearWebRtcAttemptForStream(webRtcStateKey);
            recordViewerDebugStep('cloudflare-realtime-video-track', {
              inputReadyState: webRtcInputReliableChannelRef.current?.readyState ?? null,
              videoTrackCount: remoteStream.getVideoTracks().length,
            });
            console.info('[WebRTCLiveStreamWindow] Cloudflare video connected', {
              sessionId,
              streamId,
              realtimeSessionId: webRtcSessionIdRef.current,
              inputReadyState: webRtcInputReliableChannelRef.current?.readyState ?? null,
              visibilityState: typeof document === 'undefined' ? null : document.visibilityState,
            });
          },
        };
        // Presentation routes can use a concrete chat session while the compact
        // dock uses the synthetic stream-only session. Reuse is safe only within
        // the same authenticated employee scope; the viewer retains API and source
        // bindings from its original owner while it is parked.
        const handoffKey = buildCloudflareRealtimeViewerHandoffKey({
          employeeId: scope.employeeId,
          deviceId: scope.deviceId,
          streamId: scope.streamId,
        });
        // The replacement presentation can mount before React runs the source
        // presentation's effect cleanup. Give that source a short bounded window
        // to park its live viewer instead of racing ahead with a second peer.
        const viewerAccount = getRemoteUserEmail();
        const isCurrentViewerStart = () =>
          instanceToken === webRtcInstanceTokenRef.current && viewerAccount === getRemoteUserEmail();
        const handedOffViewer = await claimPendingCloudflareRealtimeViewer(handoffKey, isCurrentViewerStart);
        if (!isCurrentViewerStart()) {
          void handedOffViewer?.close();
          return;
        }
        const viewer =
          handedOffViewer ??
          new CloudflareRealtimeViewer({
            api: bindings.api,
            correlationId: `viewer:${scope.deviceId}:${scope.streamId}:${Date.now()}`,
            getSource: () => bindings.getViewerSource(scope),
            get viewerEmail() {
              return getRemoteUserEmail();
            },
            ...viewerEventHandlers,
          });
        viewer.replaceEventHandlers(viewerEventHandlers);
        cloudflareRealtimeViewerRef.current = viewer;
        cloudflareRealtimeViewerHandoffKeyRef.current = handoffKey;
        if (takeDesktopInputControlRef) {
          takeDesktopInputControlRef.current = () => {
            takeControlRequestedAtRef.current = Date.now();
            viewer.takeControl();
          };
        }
        webRtcResolvedEmployeeIdRef.current = resolvedEmployeeId;
        webRtcResolvedChatSessionIdRef.current = sessionId;
        const realtimeInputTransport = shouldUseCloudflareRealtimeInputTransport({
          controlPlaneEnabled: CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED,
        })
          ? viewer.inputTransport
          : null;
        webRtcInputReliableChannelRef.current = realtimeInputTransport;
        webRtcInputVolatileChannelRef.current = realtimeInputTransport;
        setWebRtcInputReady(realtimeInputTransport?.readyState === 'open');
        if (handedOffViewer) {
          recordViewerDebugStep('cloudflare-realtime-viewer-handoff-claimed', {
            realtimeSessionId: webRtcSessionIdRef.current,
          });
        } else {
          await viewer.connect();
        }
        if (
          isCurrentViewerStart() &&
          typeof document !== 'undefined' &&
          document.visibilityState === 'visible' &&
          shouldRestoreMobileRemoteDesktopControlLease({
            key: mobileControlLeaseKey,
            storage: mobileControlLeaseStorage,
          })
        ) {
          takeControlRequestedAtRef.current = Date.now();
          viewer.takeControl();
        }
        return;
      }
      const standbyBinding = viewerBindingKeyRef.current;
      // Selecting a different display leaves the chat on the original computer.
      // Bind secondary peers to both the page and their own signed admission.
      const primary = scope.deviceId;
      const canPark = !captureSpeakerAudio && isRemoteBrowserContext() &&
        !registeredDeviceId && !viewerMicrophoneEnabled && !webAuthnEnabled &&
        isDeviceScopedRemoteDesktopStream({ deviceId, sessionId, streamType: normalizedStreamType });
      const secondary = canPark && primary && deviceId && deviceId !== primary &&
        scope.authReady && scope.activeContext?.deviceId === primary && getRemoteDeviceId() === primary
        ? await import('../../../api/scoped-remote-request') : null;
      if (instanceToken !== webRtcInstanceTokenRef.current) return;
      const currentStandbyKey = (admission?: object): string | null => {
        if (!canPark || !deviceId || !standbyBinding) return null;
        if (verifiedSelectedDesktop) return directDesktopStandbyKey(deviceId, standbyBinding);
        const generation = secondary?.desktopConnectionGeneration(deviceId, admission);
        return generation ? directDesktopStandbyKey(deviceId,
          JSON.stringify([primary, generation, standbyBinding])) : null;
      };
      let standbyKey = currentStandbyKey();
      let standby = standbyKey ? await takeDirectDesktopPeer(standbyKey) : null;
      if (standby && deviceId && standbyBinding) {
        const isCurrentStandby = () => {
          const current = useRemoteScopeStore.getState();
          return instanceToken === webRtcInstanceTokenRef.current &&
            viewerBindingKeyRef.current === standbyBinding &&
            document.visibilityState === 'visible' && readDocumentVisibility() &&
            current.authReady && current.deviceId === primary && current.activeContext?.deviceId === primary &&
            getRemoteDeviceId() === primary && currentStandbyKey() === standbyKey;
        };
        const closeStaleStandby = (peer: RTCPeerConnection) => {
          peer.close();
          if (instanceToken === webRtcInstanceTokenRef.current) {
            stopWebRtcViewer({ reason: 'standby-scope-changed' });
          }
        };
        if (!isCurrentStandby()) {
          closeStaleStandby(standby.peer);
          return;
        }
        const resumeController = new AbortController();
        viewerStartupRequestRef.current = resumeController;
        const unsubscribeVisibility = subscribeToDocumentVisibility(() => {
          if (document.visibilityState !== 'visible' || !readDocumentVisibility()) {
            resumeController.abort();
          }
        });
        let resumed: boolean;
        try {
          resumed = await sendDirectDesktopStandbyAction(standby.channel, 'resume', resumeController.signal);
        } finally {
          unsubscribeVisibility();
          if (viewerStartupRequestRef.current === resumeController) viewerStartupRequestRef.current = null;
        }
        if (!isCurrentStandby()) {
          closeStaleStandby(standby.peer);
          return;
        }
        if (!resumed || !isDirectDesktopPeerHealthy(standby)) {
          standby.peer.close();
          standby = null;
          recordViewerDebugStep('direct-desktop-standby-fallback');
        }
      }
      if (instanceToken !== webRtcInstanceTokenRef.current) return;
      if (!standby) recordViewerDebugStep('before-create-session', { createPath, transport: 'direct-webrtc' });
      // Fetch relay credentials alongside session setup so direct attempts never wait on them.
      const cloudTurnServersPromise = !standby && normalizedStreamType === 'desktop'
        ? fetchRemoteDesktopCloudTurnServers(deviceId) : Promise.resolve<RTCIceServer[]>([]);
      const createBody = standby ? {
        sessionId: standby.sessionId,
        chatSessionId: standby.chatSessionId,
        employeeId: standby.employeeId,
        iceServers: standby.peer.getConfiguration().iceServers,
      } : await withWebRtcTimeout(
        signal =>
          getRuntimeAPI().requestEndpoint(createEndpoint, {
            input: {
              sessionId,
              streamId: normalizedStreamId ?? undefined,
              ...(registeredDeviceId
                ? {
                    registeredDeviceId,
                    deviceId: deviceId ?? undefined,
                  }
                : {}),
              streamType: normalizedStreamType,
              ...(normalizedAppId ? { appId: normalizedAppId } : {}),
              ...(normalizedAppName ? { appName: normalizedAppName } : {}),
              ...(typeof normalizedWindowName === 'string' && normalizedWindowName.trim().length > 0
                ? { windowTitle: normalizedWindowName.trim() }
                : {}),
              ...(typeof normalizedWindowId === 'string' && normalizedWindowId.trim().length > 0
                ? { windowId: normalizedWindowId }
                : {}),
              ...(normalizedDesktopDisplayId != null
                ? { displayId: normalizedDesktopDisplayId }
                : {}),
              captureSpeakerAudio,
              sendViewerMicrophoneAudio: viewerMicrophoneEnabled,
              ...(targetEmployeeId ? { employeeId: targetEmployeeId } : {}),
            },
            query: scopedQuery,
            signal,
          }),
        isMobileWebRtcClient()
          ? MOBILE_WEBRTC_CREATE_SESSION_TIMEOUT_MS
          : WEBRTC_CREATE_SESSION_TIMEOUT_MS
      );
      if (instanceToken !== webRtcInstanceTokenRef.current) return;
      const webrtcSessionId =
        typeof createBody?.sessionId === 'string' ? createBody.sessionId : null;
      if (!webrtcSessionId) {
        throw new Error('viewer session id missing');
      }
      if (secondary && !standby) standbyKey = currentStandbyKey(createBody);
      const watchOnly = webrtcSessionId.startsWith('rdw-watch-');
      const resolvedWebRtcChatSessionId =
        typeof (createBody as any)?.chatSessionId === 'string' &&
        (createBody as any).chatSessionId.trim().length > 0
          ? (createBody as any).chatSessionId.trim()
          : isCustomerHostGuestView() ? null : sessionId;
      if (!resolvedWebRtcChatSessionId) {
        throw new Error('viewer chat session binding missing');
      }
      const resolvedWebRtcEmployeeId =
        typeof (createBody as any)?.employeeId === 'string' &&
        (createBody as any).employeeId.trim().length > 0
          ? (createBody as any).employeeId.trim()
          : (targetEmployeeId ?? 'root-agent');
      webRtcResolvedChatSessionIdRef.current = resolvedWebRtcChatSessionId;
      webRtcResolvedEmployeeIdRef.current = resolvedWebRtcEmployeeId;
      const signalingQuery = {
        ...(deviceId ? { deviceId } : {}),
        employeeId: resolvedWebRtcEmployeeId,
      };
      const tailnetOnly = (createBody as { tailnetOnly?: boolean } | null)?.tailnetOnly === true;
      const signaledIceServers = (createBody as { iceServers?: unknown }).iceServers;
      const iceServers = tailnetOnly ? [] : normalizeWebRtcIceServers(signaledIceServers);
      const cloudTurnServers = !tailnetOnly && normalizedStreamType === 'desktop'
        ? await cloudTurnServersPromise : [];
      if (instanceToken !== webRtcInstanceTokenRef.current) return;
      // Host relays reach only the host network; account relays reach NAT-isolated hosts too.
      const turnServers = !tailnetOnly && normalizedStreamType === 'desktop'
        ? [...normalizeWebRtcViewerTurnServers(signaledIceServers), ...cloudTurnServers] : [];
      const allowedIceAttempts = tailnetOnly ? ['tailnet'] as const : normalizedStreamType === 'desktop'
        ? getWebRtcDesktopIceAttempts(turnServers, cloudTurnServers) : [];
      const iceAttemptKey = JSON.stringify([webRtcStateKey, sessionId, streamId, deviceId, registeredDeviceId, targetEmployeeId]);
      const pendingAttempt = nextDesktopIceAttemptRef.current;
      nextDesktopIceAttemptRef.current = null;
      const requestedAttempt = pendingAttempt?.key === iceAttemptKey ? pendingAttempt.attempt : WEBRTC_DESKTOP_ICE_ORDER[0];
      const attemptIndex = WEBRTC_DESKTOP_ICE_ORDER.indexOf(requestedAttempt);
      const iceAttempt = allowedIceAttempts.find(attempt => WEBRTC_DESKTOP_ICE_ORDER.indexOf(attempt) >= attemptIndex) ?? null;
      const peerIceServers = iceAttempt === 'tailnet' ? [] : iceAttempt === 'turn-udp' || iceAttempt === 'turn-tcp'
        ? getWebRtcTurnServersForTransport(turnServers, iceAttempt === 'turn-udp' ? 'udp' : 'tcp')
        : iceAttempt === 'direct-or-relay' ? [...createWebRtcPeerConnectionConfiguration(iceServers).iceServers ?? [], ...cloudTurnServers]
        : iceServers;
      const requireTailnetPair = iceAttempt === 'tailnet';
      logWebRtcViewerDebug('[WebRTCLiveStreamWindow] Created WebRTC viewer session', {
        sessionId: resolvedWebRtcChatSessionId,
        streamId,
        webrtcSessionId,
        iceAttempt,
        iceServers: summarizeWebRtcIceServers(peerIceServers),
      });
      if (!standby) recordViewerDebugStep('after-session-create', { webrtcSessionId });
      // Only the admitted native response may turn a registered surface into
      // an app target. Keep this separate from viewer request props so the
      // authoritative binding cannot trigger a reconnect loop.
      const admittedTarget = (createBody as { target?: Record<string, unknown> }).target;
      webRtcSessionIdRef.current = webrtcSessionId;
      if (registeredDeviceId &&
          (admittedTarget?.registeredDeviceId !== registeredDeviceId ||
           admittedTarget.primaryLaptopDeviceId !== deviceId ||
           admittedTarget.registeredDeviceAdmitted !== true)) {
        throw new Error('The host did not admit the selected device media. Update the host and reconnect.');
      }
      const registeredAppTarget = registeredDeviceId && admittedTarget?.streamType === 'app'
        ? (() => {
            if (admittedTarget.registeredDeviceId !== registeredDeviceId ||
                typeof admittedTarget.appId !== 'string' || !admittedTarget.appId.trim() ||
                typeof admittedTarget.windowId !== 'string' || !admittedTarget.windowId.trim())
              throw Error('Registered application input binding is incomplete');
            return { registeredDeviceId, streamType: 'app' as const,
              appId: admittedTarget.appId, windowId: admittedTarget.windowId };
          })() : undefined;
      onInputSessionBinding?.({
        viewerStateKey: webRtcStateKey,
        webrtcSessionId,
        chatSessionId: resolvedWebRtcChatSessionId,
        ...(registeredAppTarget ? { registeredAppTarget } : {}),
      });
      requireDirectWebRtcMedia(createBody as { fanout?: unknown });
      if (!standby && !registeredDeviceId && typeof window !== 'undefined' && !isRemoteUserChat() && !isScopedRemoteChat()) {
        const eventDetail = {
          type: 'remote_desktop_webrtc_request',
          data: {
            streamId,
            webrtcSessionId,
            chatSessionId: resolvedWebRtcChatSessionId,
            employeeId: resolvedWebRtcEmployeeId,
            iceServers,
            tailnetOnly,
            streamType,
            ...(appId ? { appId } : {}),
            ...(appName ? { appName } : {}),
            ...(typeof windowName === 'string' && windowName.trim().length > 0
              ? { windowTitle: windowName.trim() }
              : {}),
            ...(typeof windowId === 'string' && windowId.trim().length > 0 ? { windowId } : {}),
            ...(desktopDisplayId != null ? { displayId: desktopDisplayId } : {}),
            captureSpeakerAudio,
            sendViewerMicrophoneAudio: viewerMicrophoneEnabled,
          },
          sessionId: resolvedWebRtcChatSessionId,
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

      logWebRtcViewerDebug('[WebRTCLiveStreamWindow] Creating viewer peer connection', {
        sessionId,
        streamId,
        webrtcSessionId,
        iceServers: summarizeWebRtcIceServers(iceServers),
      });
      const peer = standby?.peer ?? new RTCPeerConnection(createViewerPeerConnectionConfiguration(peerIceServers, iceAttempt));
      webRtcPeerRef.current = peer;
      if (!watchOnly && !requireTailnetPair && webAuthnEnabled && streamType === 'desktop') {
        webAuthnPeerCleanupRef.current = attachWebAuthnPeer?.(peer) ?? null;
      }
      const reliableInputChannel = watchOnly ? null : standby?.reliableInput ?? peer.createDataChannel(WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL, {
        ordered: true,
      });
      const volatileInputChannel = watchOnly ? null : standby?.volatileInput ?? peer.createDataChannel(WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL, {
        ordered: false,
        maxRetransmits: 0,
      });
      webRtcInputReliableChannelRef.current = requireTailnetPair ? null : reliableInputChannel;
      webRtcInputVolatileChannelRef.current = requireTailnetPair ? null : volatileInputChannel;
      setWebRtcInputReady(false);
      let tailnetPathVerified = false;
      const tailnetGuard = requireTailnetPair ? watchWebRtcTailnetPath(peer, verified => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) return;
        tailnetPathVerified = verified;
        for (const receiver of peer.getReceivers()) receiver.track.enabled = verified;
        for (const sender of peer.getSenders()) {
          if (sender.track) sender.track.enabled = verified;
        }
        webRtcInputReliableChannelRef.current = verified ? reliableInputChannel : null;
        webRtcInputVolatileChannelRef.current = verified ? volatileInputChannel : null;
        setWebRtcInputReady(verified && reliableInputChannel?.readyState === 'open' && volatileInputChannel?.readyState === 'open');
        if (verified) {
          if (!watchOnly && webAuthnEnabled && streamType === 'desktop') {
            webAuthnPeerCleanupRef.current = attachWebAuthnPeer?.(peer) ?? null;
          }
          markMediaConnectionReady();
        } else {
          webAuthnPeerCleanupRef.current?.();
          webAuthnPeerCleanupRef.current = null;
          webRtcConnectedRef.current = false;
          setWebRtcConnected(false);
        }
      }) : null;
      if (tailnetGuard) {
        tailnetPathCleanupRef.current = () => {
          tailnetGuard.dispose();
          reliableInputChannel?.close();
          volatileInputChannel?.close();
        };
      }
      const aggregatedRemoteStream = standby?.media ?? new MediaStream();
      if (standbyKey && !requireTailnetPair && reliableInputChannel && volatileInputChannel) {
        directStandbyPeerRef.current = {
          key: standbyKey,
          peer,
          channel: standby?.channel ?? peer.createDataChannel(DIRECT_DESKTOP_STANDBY_CHANNEL),
          reliableInput: reliableInputChannel,
          volatileInput: volatileInputChannel,
          cursor: standby?.cursor ?? null,
          media: aggregatedRemoteStream,
          sessionId: webrtcSessionId,
          chatSessionId: resolvedWebRtcChatSessionId,
          employeeId: resolvedWebRtcEmployeeId,
          since: 0,
        };
      }
      const bindCursorChannel = (channel: RTCDataChannel) => {
        if (channel.label !== WEBRTC_HOST_CURSOR_CHANNEL_LABEL) {
          return;
        }
        const directPeer = directStandbyPeerRef.current;
        if (directPeer?.peer === peer) directPeer.cursor = channel;
        channel.onmessage = messageEvent => {
          if (!isCurrentWebRtcInstance(instanceToken, peer) || (tailnetGuard && !tailnetGuard.refresh())) return;
          let parsed: unknown;
          try {
            parsed = JSON.parse(String(messageEvent.data ?? 'null'));
          } catch {
            return;
          }
          receiveHostCursor(parsed);
        };
        const clearRemoteCursor = () => {
          if (isCurrentWebRtcInstance(instanceToken, peer)) clearHostCursor();
        };
        channel.onclose = clearRemoteCursor;
        channel.onerror = clearRemoteCursor;
      };

      peer.ondatachannel = event => {
        if (watchOnly) event.channel.close();
        else bindCursorChannel(event.channel);
      };
      if (standby?.cursor) bindCursorChannel(standby.cursor);
      let hasRemoteVideoTrack = Boolean(standby?.media.getVideoTracks().length);
      const viewerIce = createViewerIceQueue({
        current: () => isCurrentWebRtcInstance(instanceToken, peer),
        connected: () => peer.connectionState === 'connected',
        retryLimit: WEBRTC_SOFT_RETRY_LIMIT,
        retryDelayMs: WEBRTC_SOFT_RETRY_DELAY_MS,
        transient: error => isTransientWebRtcFailure(error) || isWebRtcRequestTimeoutError(error),
        send: candidate => withWebRtcTimeout(
          signal => getRuntimeAPI().requestEndpoint(
            RuntimeApiEndpoint.ADD_REMOTE_DESKTOP_WEB_RTC_ICE_CANDIDATE, {
              input: {
                sessionId: resolvedWebRtcChatSessionId,
                webrtcSessionId,
                employeeId: resolvedWebRtcEmployeeId,
                from: 'viewer',
                candidate,
              },
              query: signalingQuery,
              signal,
            }
          ),
          5_000
        ),
      });
      if (standby) viewerIce.start(peer.localDescription?.sdp ?? '');

      const hasOpenInputChannel = (): boolean =>
        webRtcInputReliableChannelRef.current?.readyState === 'open';

      const hasEstablishedRemoteVideo = (): boolean => {
        if (hasRemoteVideoTrack) {
          return true;
        }
        // A recvonly transceiver has a live placeholder track before an answer.
        // It must not cancel the handshake timeout or report a blank viewer ready.
        return peer.connectionState === 'connected' && peer.currentRemoteDescription !== null &&
          peer.getReceivers().some(receiver => receiver.track?.kind === 'video' &&
            receiver.track.readyState !== 'ended' && !receiver.track.muted);
      };

      const markInteractiveConnectionReady = (): void => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        if ((tailnetGuard && !tailnetPathVerified) || !hasEstablishedRemoteVideo()) {
          return;
        }
        if (webRtcConnectTimeoutRef.current != null) {
          window.clearTimeout(webRtcConnectTimeoutRef.current);
          webRtcConnectTimeoutRef.current = null;
        }
        webRtcStartingRef.current = false;
        transientStartupFailureCountRef.current = 0;
        webRtcConnectedRef.current = true;
        setWebRtcConnected(true);
        setWebRtcBootstrapping(false);
        setWebRtcUnavailableMessage(null);
      };

      const markMediaConnectionReady = (): void => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        if ((tailnetGuard && !tailnetPathVerified) || !hasEstablishedRemoteVideo()) {
          return;
        }
        if (webRtcConnectTimeoutRef.current != null) {
          window.clearTimeout(webRtcConnectTimeoutRef.current);
          webRtcConnectTimeoutRef.current = null;
        }
        webRtcStartingRef.current = false;
        transientStartupFailureCountRef.current = 0;
        webRtcConnectedRef.current = true;
        setWebRtcConnected(true);
        setWebRtcBootstrapping(false);
        setWebRtcUnavailableMessage(null);
      };

      const advanceDesktopIceAttempt = (reason: string): boolean => {
        if (!iceAttempt || !peer.currentRemoteDescription || webRtcConnectedRef.current ||
            !isCurrentWebRtcInstance(instanceToken, peer)) return false;
        const nextAttempt = allowedIceAttempts[allowedIceAttempts.findIndex(attempt => attempt === iceAttempt) + 1];
        if (!nextAttempt) return false;
        recordViewerDebugStep('ice-fallback', { reason, from: iceAttempt, to: nextAttempt });
        nextDesktopIceAttemptRef.current = { key: iceAttemptKey, attempt: nextAttempt };
        stopWebRtcViewer({ reason, terminateRemoteSession: true, preserveRemoteStream: true });
        requestRateLimitedWebRtcReconnect(reason, { bootstrapping: true, clearUnavailable: true, ignoreCooldown: true });
        return true;
      };

      const stopFailedPeer = (
        reason: string,
        options?: {
          terminateRemoteSession?: boolean;
          preserveRemoteStream?: boolean;
        }
      ): void => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        console.warn('[WebRTCLiveStreamWindow] Stopping failed WebRTC viewer', {
          sessionId,
          streamId,
          webrtcSessionId,
          reason,
          iceConnectionState: peer.iceConnectionState,
          connectionState: peer.connectionState,
        });
        webRtcStartingRef.current = false;
        setWebRtcBootstrapping(false);
        stopWebRtcViewer({
          reason: 'peer-connection-failed',
          terminateRemoteSession: options?.terminateRemoteSession,
          preserveRemoteStream: options?.preserveRemoteStream,
        });
      };

      const scheduleDisconnectedPeerRestart = (reason: string): void => {
        if (webRtcDisconnectedRestartTimerRef.current != null) {
          return;
        }
        const restartGraceMs =
          isMobileWebRtcClient() && !hasEstablishedRemoteVideo()
            ? MOBILE_WEBRTC_STARTUP_DISCONNECTED_RESTART_GRACE_MS
            : typeof document !== 'undefined' && document.visibilityState === 'visible'
              ? WEBRTC_FOCUSED_DISCONNECTED_RESTART_GRACE_MS
              : WEBRTC_DISCONNECTED_RESTART_GRACE_MS;
        webRtcDisconnectedRestartTimerRef.current = window.setTimeout(() => {
          webRtcDisconnectedRestartTimerRef.current = null;
          if (!isCurrentWebRtcInstance(instanceToken, peer)) {
            return;
          }
          // The aggregate peer state can remain connected after ICE loses its
          // selected pair (for example while the native host is restarting).
          // Only cancel recovery when neither transport still says disconnected.
          const stillDisconnected =
            peer.connectionState === 'disconnected' || peer.iceConnectionState === 'disconnected';
          if (stillDisconnected) {
            console.warn(
              '[WebRTCLiveStreamWindow] Restarting stale disconnected WebRTC viewer',
              formatWebRtcDebugPayload({
                sessionId,
                streamId,
                webrtcSessionId,
                reason,
                restartGraceMs,
                documentVisibility:
                  typeof document !== 'undefined' ? document.visibilityState : 'unknown',
                iceConnectionState: peer.iceConnectionState,
                connectionState: peer.connectionState,
              })
            );
            stopFailedPeer(reason, {
              terminateRemoteSession: false,
              preserveRemoteStream: true,
            });
            enableWebRtcForStream(webRtcStateKey);
            clearWebRtcAttemptForStream(webRtcStateKey);
            requestWebRtcRetryForStream(webRtcStateKey);
            viewerStartAttemptKeyRef.current = null;
            setRestartNonce(version => version + 1);
          }
        }, restartGraceMs);
      };

      let consecutiveSubscriptionFailures = 0;
      const scheduleInputChannelRestart = (reason: string): void => {
        if (webRtcInputChannelRestartTimerRef.current != null) {
          return;
        }
        webRtcInputChannelRestartTimerRef.current = window.setTimeout(() => {
          webRtcInputChannelRestartTimerRef.current = null;
          if (!isCurrentWebRtcInstance(instanceToken, peer)) {
            return;
          }
          const reliableChannelState = webRtcInputReliableChannelRef.current?.readyState ?? null;
          const volatileChannelState = webRtcInputVolatileChannelRef.current?.readyState ?? null;
          if (
            !shouldReconnectWebRtcAfterInputChannelLoss({
              peerConnectionState: peer.connectionState,
              reliableChannelState,
              volatileChannelState,
            })
          ) {
            return;
          }
          const mediaStillUsable =
            peer.connectionState === 'connected' ||
            peer.iceConnectionState === 'connected' ||
            peer.iceConnectionState === 'completed';
          if (mediaStillUsable && consecutiveSubscriptionFailures > 0) {
            console.warn(
            '[WebRTCLiveStreamWindow] Deferring input recovery while signaling is unavailable and media is connected',
              formatWebRtcDebugPayload({
                sessionId,
                streamId,
                webrtcSessionId,
                reason,
                reliableInputReadyState: webRtcInputReliableChannelRef.current?.readyState ?? null,
                volatileInputReadyState: webRtcInputVolatileChannelRef.current?.readyState ?? null,
                iceConnectionState: peer.iceConnectionState,
                connectionState: peer.connectionState,
              })
            );
            return;
          }
          console.warn(
            '[WebRTCLiveStreamWindow] Restarting WebRTC viewer after input channel loss',
            formatWebRtcDebugPayload({
              sessionId,
              streamId,
              webrtcSessionId,
              reason,
              reliableInputReadyState: reliableChannelState,
              volatileInputReadyState: volatileChannelState,
              iceConnectionState: peer.iceConnectionState,
              connectionState: peer.connectionState,
            })
          );
          stopFailedPeer(reason, {
            terminateRemoteSession: false,
            preserveRemoteStream: true,
          });
          enableWebRtcForStream(webRtcStateKey);
          clearWebRtcAttemptForStream(webRtcStateKey);
          requestWebRtcRetryForStream(webRtcStateKey);
          viewerStartAttemptKeyRef.current = null;
          setRestartNonce(version => version + 1);
        }, 750);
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
          logWebRtcViewerDebug('[WebRTCLiveStreamWindow] Input data channel opened', {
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
          setWebRtcInputReady(
            webRtcInputReliableChannelRef.current?.readyState === 'open' &&
              webRtcInputVolatileChannelRef.current?.readyState === 'open'
          );
        };
        channel.onclose = () => {
          if (!isCurrentWebRtcInstance(instanceToken, peer)) {
            return;
          }
          setWebRtcInputReady(false);
          console.warn('[WebRTCLiveStreamWindow] Input data channel closed', {
            label,
            kind,
            sessionId,
            streamId,
            webrtcSessionId,
            iceConnectionState: peer.iceConnectionState,
            connectionState: peer.connectionState,
          });
          if (
            (kind === 'reliable' ? webRtcInputReliableChannelRef : webRtcInputVolatileChannelRef)
              .current === channel
          ) {
            (kind === 'reliable'
              ? webRtcInputReliableChannelRef
              : webRtcInputVolatileChannelRef
            ).current = null;
          }
          scheduleInputChannelRestart(`${kind}-input-channel-closed`);
        };
        channel.onerror = error => {
          if (!isCurrentWebRtcInstance(instanceToken, peer)) {
            return;
          }
          setWebRtcInputReady(false);
          console.warn('[WebRTCLiveStreamWindow] Input data channel error', {
            label,
            kind,
            sessionId,
            streamId,
            webrtcSessionId,
            readyState: channel.readyState,
            bufferedAmount: channel.bufferedAmount,
            iceConnectionState: peer.iceConnectionState,
            connectionState: peer.connectionState,
            error,
          });
          scheduleInputChannelRestart(`${kind}-input-channel-error`);
        };
      };
      if (reliableInputChannel) {
        installInputChannelDiagnostics(WEBRTC_INPUT_RELIABLE_CHANNEL_LABEL, reliableInputChannel, 'reliable');
      }
      if (volatileInputChannel) {
        installInputChannelDiagnostics(WEBRTC_INPUT_VOLATILE_CHANNEL_LABEL, volatileInputChannel, 'volatile');
      }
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

      // A resumed peer already owns its negotiated transceivers.
      if (!standby) {
        const videoTransceiver = peer.addTransceiver('video', { direction: 'recvonly' });
        preferScreenRenderableVideoCodecs(videoTransceiver, Boolean(registeredDeviceId && registeredDeviceId !== deviceId));
        peer.addTransceiver('audio', { direction: 'recvonly' });
      }
      if (!watchOnly && viewerMicrophoneEnabled) {
        let microphoneStream: MediaStream | null = null;
        try {
          microphoneStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
            video: false,
          });
          // Permission can resolve after a toggle, target switch or unmount.
          // A stale capture must never replace the current viewer's microphone.
          if (!isCurrentWebRtcInstance(instanceToken, peer)) {
            microphoneStream.getTracks().forEach(track => track.stop());
            return;
          }
          if (microphoneStream.getAudioTracks().length === 0) {
            throw new Error('Microphone capture returned no audio track.');
          }
          for (const track of microphoneStream.getAudioTracks()) {
            if (tailnetGuard) track.enabled = tailnetPathVerified;
            peer.addTrack(track, microphoneStream);
          }
          viewerMicrophoneStreamRef.current = microphoneStream;
          const capturedMicrophoneStream = microphoneStream;
          for (const track of microphoneStream.getAudioTracks()) {
            track.addEventListener('ended', () => {
              if (
                !isCurrentWebRtcInstance(instanceToken, peer) ||
                viewerMicrophoneStreamRef.current !== capturedMicrophoneStream
              ) {
                return;
              }
              viewerMicrophoneStreamRef.current = null;
              capturedMicrophoneStream.getTracks().forEach(capturedTrack => capturedTrack.stop());
              onAudioWarning?.('microphone', 'Microphone capture stopped. Turn it on again to reconnect.');
              onViewerMicrophoneCaptureFailed?.();
            }, { once: true });
          }
          recordViewerDebugStep('viewer-microphone-track-added', {
            webrtcSessionId,
            audioTrackCount: microphoneStream.getAudioTracks().length,
          });
        } catch (error) {
          microphoneStream?.getTracks().forEach(track => track.stop());
          if (!isCurrentWebRtcInstance(instanceToken, peer)) {
            return;
          }
          console.warn('[WebRTCLiveStreamWindow] Failed to capture viewer microphone:', error);
          recordViewerDebugStep('viewer-microphone-capture-failed', {
            webrtcSessionId,
            error: error instanceof Error ? error.message : String(error),
          });
          onAudioWarning?.(
            'microphone',
            'Microphone unavailable. Check the input device and allow microphone access in this browser or app, then try again.'
          );
          onViewerMicrophoneCaptureFailed?.();
        }
      }

      peer.onicegatheringstatechange = () => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        logWebRtcViewerDebug('[WebRTCLiveStreamWindow] ICE gathering state changed', {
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

      const recoverTerminalDesktopPeer = (): boolean => {
        if (
          normalizedStreamType !== 'desktop' ||
          instanceToken !== webRtcInstanceTokenRef.current ||
          peer !== webRtcPeerRef.current ||
          !shouldImmediatelyReconnectTerminalWebRtcPeer(peer)
        ) {
          return false;
        }
        if (
          (peer.connectionState === 'failed' || peer.iceConnectionState === 'failed') &&
          advanceDesktopIceAttempt('desktop-peer-attempt-failed')
        ) {
          return true;
        }
        recordViewerDebugStep('terminal-peer-reconnect', {
          webrtcSessionId,
          connectionState: peer.connectionState,
          iceConnectionState: peer.iceConnectionState,
        });
        stopWebRtcViewer({
          reason: 'peer-connection-failed',
          terminateRemoteSession: true,
          preserveRemoteStream: true,
        });
        requestRateLimitedWebRtcReconnect('terminal-peer-state', {
          bootstrapping: true,
          clearUnavailable: true,
          ignoreCooldown: true,
        });
        return true;
      };

      peer.oniceconnectionstatechange = () => {
        if (recoverTerminalDesktopPeer()) return;
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        if (
          (peer.iceConnectionState === 'connected' || peer.iceConnectionState === 'completed') &&
          hasEstablishedRemoteVideo()
        ) {
          if (webRtcDisconnectedRestartTimerRef.current != null) {
            window.clearTimeout(webRtcDisconnectedRestartTimerRef.current);
            webRtcDisconnectedRestartTimerRef.current = null;
          }
          markMediaConnectionReady();
          if (hasOpenInputChannel()) {
            markInteractiveConnectionReady();
          }
        }
        if (peer.iceConnectionState === 'failed' || peer.iceConnectionState === 'closed') {
          if (peer.iceConnectionState === 'failed' && advanceDesktopIceAttempt('ice-attempt-failed')) return;
          webRtcConnectedRef.current = false;
          setWebRtcConnected(false);
          stopFailedPeer(`ice connection ${peer.iceConnectionState}`);
        } else if (peer.iceConnectionState === 'disconnected') {
          scheduleDisconnectedPeerRestart('ice connection disconnected');
        }
        logWebRtcViewerDebug('[WebRTCLiveStreamWindow] ICE connection state changed', {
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
        if (recoverTerminalDesktopPeer()) return;
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        if (peer.connectionState === 'failed' && advanceDesktopIceAttempt('peer-attempt-failed')) return;
        if (peer.connectionState === 'connected') {
          if (webRtcDisconnectedRestartTimerRef.current != null) {
            window.clearTimeout(webRtcDisconnectedRestartTimerRef.current);
            webRtcDisconnectedRestartTimerRef.current = null;
          }
          if (hasEstablishedRemoteVideo()) {
            markMediaConnectionReady();
            if (hasOpenInputChannel()) {
              markInteractiveConnectionReady();
            }
          }
        } else if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
          webRtcConnectedRef.current = false;
          setWebRtcConnected(false);
        } else if (peer.connectionState === 'disconnected') {
          scheduleDisconnectedPeerRestart('peer connection disconnected');
        }
        logWebRtcViewerDebug('[WebRTCLiveStreamWindow] Peer connection state changed', {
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
          shouldImmediatelyReconnectTerminalWebRtcPeer({
            connectionState: peer.connectionState,
            iceConnectionState: peer.iceConnectionState,
          })
        ) {
          webRtcStartingRef.current = false;
          setWebRtcBootstrapping(false);
          stopWebRtcViewer({
            reason: 'peer-connection-failed',
            terminateRemoteSession: true,
            preserveRemoteStream: true,
          });
          requestRateLimitedWebRtcReconnect('terminal-peer-state', {
            bootstrapping: true,
            clearUnavailable: true,
            ignoreCooldown: true,
          });
        }
      };

      peer.ontrack = event => {
        if (instanceToken !== webRtcInstanceTokenRef.current) {
          return;
        }
        if (event.track.kind === 'video') {
          // Interactive desktop: render each frame as soon as it decodes instead of
          // letting the jitter buffer grow for smoothness.
          const receiver = event.receiver as unknown as {
            jitterBufferTarget?: number | null;
            playoutDelayHint?: number | null;
          };
          try {
            if ('jitterBufferTarget' in event.receiver) receiver.jitterBufferTarget = 0;
            else if ('playoutDelayHint' in event.receiver) receiver.playoutDelayHint = 0;
          } catch {
            // Older engines without a writable jitter target keep their default.
          }
        }
        const [remoteStream] = event.streams;
        if (remoteStream) {
          remoteStream.getTracks().forEach(track => {
            if (
              !aggregatedRemoteStream
                .getTracks()
                .some(existingTrack => existingTrack.id === track.id)
            ) {
              aggregatedRemoteStream.addTrack(track);
            }
          });
        } else if (
          event.track &&
          !aggregatedRemoteStream
            .getTracks()
            .some(existingTrack => existingTrack.id === event.track.id)
        ) {
          aggregatedRemoteStream.addTrack(event.track);
        }
        const stream = aggregatedRemoteStream;
        if (tailnetGuard) {
          for (const track of stream.getTracks()) track.enabled = tailnetPathVerified;
          tailnetGuard.refresh();
        }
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
        logWebRtcViewerDebug('[WebRTCLiveStreamWindow] Received remote media track', {
          sessionId,
          streamId,
          webrtcSessionId,
          trackKind: event.track?.kind ?? null,
          streamCount: Array.isArray(event.streams) ? event.streams.length : 0,
          streamTrackCount: stream.getTracks?.().length ?? 0,
          audioTrackCount: stream.getAudioTracks?.().length ?? 0,
          videoTrackCount: stream.getVideoTracks?.().length ?? 0,
        });
        recordViewerDebugStep('remote-track', {
          webrtcSessionId,
          trackKind: event.track?.kind ?? null,
          streamCount: Array.isArray(event.streams) ? event.streams.length : 0,
          streamTrackCount: stream.getTracks?.().length ?? 0,
          audioTrackCount: stream.getAudioTracks?.().length ?? 0,
          videoTrackCount: stream.getVideoTracks?.().length ?? 0,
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

      const applyIceCandidatePolicy = (candidate: RTCIceCandidateInit, side: 'viewer' | 'host') =>
        !iceAttempt || filterWebRtcDesktopIceCandidate(candidate.candidate ?? '', iceAttempt, side) ? candidate : null;
      const applyIceSdpPolicy = (sdp: string, side: 'viewer' | 'host') =>
        iceAttempt ? filterWebRtcDesktopIceSdp(sdp, iceAttempt, side) : sdp;
      peer.onicecandidate = event => {
        if (!isCurrentWebRtcInstance(instanceToken, peer)) {
          return;
        }
        if (!event.candidate || !webRtcSessionIdRef.current) {
          if (!event.candidate) {
            logWebRtcViewerDebug(
              '[WebRTCLiveStreamWindow] Finished emitting viewer ICE candidates',
              {
                sessionId,
                streamId,
                webrtcSessionId: webRtcSessionIdRef.current,
                viewerCandidateCount,
              }
            );
          }
          return;
        }
        viewerCandidateCount += 1;
        logWebRtcViewerDebug('[WebRTCLiveStreamWindow] Emitting viewer ICE candidate', {
          sessionId,
          streamId,
          webrtcSessionId: webRtcSessionIdRef.current,
          viewerCandidateCount,
          candidate: summarizeWebRtcIceCandidate(event.candidate),
        });
        const rawCandidate = event.candidate.toJSON();
        const candidate = applyIceCandidatePolicy(rawCandidate, 'viewer');
        if (!candidate) return;
        viewerIce.add(candidate);
      };

      let offerSdp: string | null = null;
      if (!standby) {
        const offer = await createLocalWebRtcOffer(peer, WEBRTC_CREATE_OFFER_TIMEOUT_MS);
        const enhancedOffer: RTCSessionDescriptionInit = {
          type: offer.type,
          sdp: enhanceScreenContentOfferSdp(offer.sdp ?? '', normalizedStreamType,
            Boolean(registeredDeviceId && registeredDeviceId !== deviceId)),
        };
        recordViewerDebugStep('after-create-offer', {
          webrtcSessionId,
          hasOfferSdp: Boolean(enhancedOffer.sdp),
        });
        if (!isUsablePeerConnection(peer)) return;
        logWebRtcViewerDebug('[WebRTCLiveStreamWindow] Setting local WebRTC offer', {
          sessionId,
          streamId,
          webrtcSessionId,
        });
        recordViewerDebugStep('before-set-local-description', { webrtcSessionId });
        const setLocalDescriptionPromise = peer.setLocalDescription(enhancedOffer);
        await waitForLocalWebRtcDescription(peer, setLocalDescriptionPromise, 2_000);
        setLocalDescriptionPromise.catch(error => {
          if (peer.localDescription?.sdp) {
            console.warn(
              '[WebRTCLiveStreamWindow] setLocalDescription settled after local SDP was available:',
              error
            );
          }
        });
        recordViewerDebugStep('after-set-local-description', {
          webrtcSessionId,
          hasLocalDescription: Boolean(peer.localDescription?.sdp),
        });
        if (!isUsablePeerConnection(peer)) return;
        recordViewerDebugStep('after-local-description-ready-for-offer', {
          webrtcSessionId,
          iceGatheringState: peer.iceGatheringState,
          hasLocalDescription: Boolean(peer.localDescription?.sdp),
        });
        await waitForIceGatheringComplete(peer, {
          // Direct UDP can send later candidates through the existing trickle path.
          timeoutMs: isMobileWebRtcClient() && iceAttempt !== 'direct-udp' && iceAttempt !== 'direct-or-relay'
            ? MOBILE_WEBRTC_INITIAL_ICE_GATHERING_TIMEOUT_MS : 350,
          resolveOnFirstCandidate: true,
          candidateGatheringWindowMs: 120,
          sessionId,
          streamId,
          webrtcSessionId,
        });
        recordViewerDebugStep('after-ice-gathering-for-offer', {
          webrtcSessionId,
          iceGatheringState: peer.iceGatheringState,
          hasLocalDescription: Boolean(peer.localDescription?.sdp),
        });
        if (!isUsablePeerConnection(peer)) return;
        const localOffer = peer.localDescription;
        const localOfferSdp = enhanceScreenContentOfferSdp(
          localOffer?.sdp ?? enhancedOffer.sdp ?? '',
          normalizedStreamType,
          Boolean(registeredDeviceId && registeredDeviceId !== deviceId)
        );
        const filteredOfferSdp = applyIceSdpPolicy(localOfferSdp, 'viewer');
        // Plain direct ICE works with older hosts without requesting their
        // legacy direct-UDP filter that removed VPN candidates altogether.
        // The combined attempt is untagged too: hosts then apply no candidate filter,
        // so released hosts accept the viewer's relay candidates.
        offerSdp = iceAttempt && iceAttempt !== 'direct-udp' && iceAttempt !== 'direct-or-relay'
          ? addWebRtcDesktopIceAttemptToOffer(filteredOfferSdp, iceAttempt)
          : filteredOfferSdp;
        if (!offerSdp) {
          throw new Error('Failed to create WebRTC offer SDP');
        }
      }

      const flushPendingViewerIceCandidates = () => viewerIce.start(offerSdp ?? '');

      const submitOffer = async () => {
        if (!offerSdp) throw new Error('Failed to create WebRTC offer SDP');
        const offerController = new AbortController();
        viewerStartupRequestRef.current = offerController;
        logWebRtcViewerDebug('[WebRTCLiveStreamWindow] Submitting local WebRTC offer', {
          sessionId,
          streamId,
          webrtcSessionId,
          hasLocalDescription: Boolean(offerSdp),
        });
        recordViewerDebugStep('before-offer-submit', {
          webrtcSessionId,
          hasLocalDescription: Boolean(offerSdp),
        });
        try {
          await withWebRtcTimeout(
            signal =>
              getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.SET_REMOTE_DESKTOP_WEB_RTC_OFFER, {
                input: {
                  sessionId: resolvedWebRtcChatSessionId,
                  webrtcSessionId,
                  employeeId: resolvedWebRtcEmployeeId,
                  from: 'viewer',
                  sdp: offerSdp,
                },
                query: signalingQuery,
                signal,
              }),
            getWebRtcOfferSubmitTimeoutMs(),
            offerController
          );
          if (!isCurrentWebRtcInstance(instanceToken, peer)) return;
          recordViewerDebugStep('after-offer-submit', { webrtcSessionId });
        } catch (error) {
          if (!isCurrentWebRtcInstance(instanceToken, peer)) return;
          // An answer applied on this peer proves the offer reached the host,
          // even if the HTTP acknowledgement stalled while ICE was connecting.
          const answered = peer.currentRemoteDescription?.type === 'answer';
          if (!isMobileRecoverableOfferSubmitTimeout(error) &&
              !((answered || webRtcConnectedRef.current) && isWebRtcRequestTimeoutError(error))) {
            throw error;
          }
          console.warn(
            '[WebRTCLiveStreamWindow] WebRTC offer acknowledgement timed out; continuing with existing session',
            {
              sessionId: resolvedWebRtcChatSessionId,
              streamId,
              webrtcSessionId,
              timeoutMs: getWebRtcOfferSubmitTimeoutMs(),
            }
          );
          recordViewerDebugStep('offer-submit-timeout-continuing', {
            webrtcSessionId,
            timeoutMs: getWebRtcOfferSubmitTimeoutMs(),
          });
        } finally {
          if (viewerStartupRequestRef.current === offerController) viewerStartupRequestRef.current = null;
        }
        flushPendingViewerIceCandidates();
      };

      webRtcSinceRef.current = standby?.since ?? 0;
      const listenForEvents = async (): Promise<void> => {
        if (recoverTerminalDesktopPeer()) return;
        if (
          !isCurrentWebRtcInstance(instanceToken, peer) ||
          !webRtcSessionIdRef.current ||
          !webRtcPeerRef.current
        ) {
          return;
        }
        const activeWebRtcSessionId = webRtcSessionIdRef.current;
        let shouldReconnectSubscription = true;
        let subscriptionRetryMs = WEBRTC_SIGNALING_RECONNECT_MS;
        const subscription = new AbortController();
        viewerSignalSubscriptionRef.current = subscription;
        try {
          for await (const { events } of subscribeWebRtcSignaling({
            sessionId: resolvedWebRtcChatSessionId,
            webRtcSessionId: activeWebRtcSessionId,
            employeeId: resolvedWebRtcEmployeeId,
            deviceId,
            role: 'viewer',
            since: webRtcSinceRef.current,
            signal: subscription.signal,
          })) {
            if (!isCurrentWebRtcInstance(instanceToken, peer)) return;
            const signalingRecovered = consecutiveSubscriptionFailures > 0;
            consecutiveSubscriptionFailures = 0;
            if (signalingRecovered) scheduleInputChannelRestart('signaling-recovered');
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
              if (!isCurrentWebRtcInstance(instanceToken, peer)) {
                return;
              }
              const ts =
                typeof (signalEvent as any)?.timestamp === 'number'
                  ? (signalEvent as any).timestamp
                  : webRtcSinceRef.current;
              webRtcSinceRef.current = Math.max(webRtcSinceRef.current, ts);

              if (signalEvent.type === 'input-warning') {
                if (signalEvent.payload === 'unconfirmed' || signalEvent.payload === 'iphone-approval-required') {
                  onDeviceInputWarning?.(signalEvent.payload);
                }
                continue;
              }

              if (
                (signalEvent as any)?.type === 'answer' &&
                (signalEvent as any)?.payload?.sdp &&
                !peer.currentRemoteDescription &&
                isCurrentWebRtcInstance(instanceToken, peer)
              ) {
                const rawSdp = String((signalEvent as any).payload.sdp);
                logWebRtcViewerDebug(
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
                  sdp: sanitizeRemoteAnswerSdp(applyIceSdpPolicy(rawSdp, 'host')),
                });
                // The host has the offer even if the submission response is still pending.
                flushPendingViewerIceCandidates();
                recordViewerDebugStep('answer-applied', {
                  webrtcSessionId,
                  signalingState: peer.signalingState,
                  iceConnectionState: peer.iceConnectionState,
                  connectionState: peer.connectionState,
                });
                logWebRtcViewerDebug(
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
                const rawCandidate = (signalEvent as any).payload.candidate as RTCIceCandidateInit;
                const candidate = applyIceCandidatePolicy(rawCandidate, 'host');
                if (!candidate) continue;
                remoteCandidateCount += 1;
                logWebRtcViewerDebug('[WebRTCLiveStreamWindow] Applying remote ICE candidate', {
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
                        code?: string;
                        recoverable?: boolean;
                      })
                    : null;
                const message =
                  typeof payload?.message === 'string' && payload.message.trim().length > 0
                    ? payload.message.trim()
                    : 'Live stream unavailable.';
                recordViewerDebugStep('host-error', { errorCode: payload?.code });
                console.warn('[WebRTCLiveStreamWindow] Received host WebRTC error event', JSON.stringify({
                  sessionId,
                  streamId,
                  webrtcSessionId: webRtcSessionIdRef.current,
                  message,
                  code: payload?.code ?? null,
                  recoverable: payload?.recoverable ?? null,
                }));
                if (
                  payload?.code === 'viewer-microphone-unavailable' ||
                  payload?.code === 'speaker-audio-unavailable'
                ) {
                  if (payload.code === 'viewer-microphone-unavailable') {
                    viewerMicrophoneStreamRef.current?.getTracks().forEach(track => track.stop());
                    viewerMicrophoneStreamRef.current = null;
                    onViewerMicrophoneCaptureFailed?.();
                    onAudioWarning?.('microphone', message);
                  } else {
                    onAudioWarning?.('speaker', message);
                  }
                  // Audio capability failures do not invalidate desktop video/input.
                  continue;
                }
                shouldReconnectSubscription = false;
                webRtcStartingRef.current = false;
                setWebRtcBootstrapping(false);
                if (payload?.recoverable === true && !isTerminalWebRtcHostError(payload)) {
                  console.warn('[WebRTCLiveStreamWindow] Recoverable host WebRTC error reported', {
                    message,
                    code: payload?.code ?? null,
                  });
                  setWebRtcUnavailableMessage(
                    registeredDeviceId
                      ? 'Device stream unavailable. Check that the phone is connected or the simulator is running. Retrying…'
                      : 'Desktop stream temporarily unavailable. Reconnecting...'
                  );
                  stopWebRtcViewer({
                    reason: 'recoverable-host-error',
                    terminateRemoteSession: false,
                    preserveRemoteStream: true,
                  });
                  scheduleSoftReconnect('recoverable-host-error', WEBRTC_TRANSIENT_STARTUP_RETRY_MS);
                  return;
                }
                setWebRtcUnavailableMessage(message);
                stopWebRtcViewer({ reason: 'host-error' });
                return;
              }
            }

          }
          throw new DOMException('WebRTC signaling stream disconnected', 'NetworkError');
        } catch (error) {
          // Closing the old subscription must never restart its replacement.
          if (!isCurrentWebRtcInstance(instanceToken, peer)) {
            return;
          }
          consecutiveSubscriptionFailures += 1;
          const staleSessionFailure = isStaleWebRtcSessionFailure(error);
          const updateRequired = connectionFailure(error).httpStatus === 426;
          const hardFailure = updateRequired || isHardWebRtcPollingFailure(error);
          const transientFailure = isTransientWebRtcFailure(error);
          const exceededFailureLimit = consecutiveSubscriptionFailures >= WEBRTC_POLL_FAILURE_LIMIT;
          const connectionEstablished =
            webRtcConnectedRef.current ||
            peer.connectionState === 'connected' ||
            peer.iceConnectionState === 'connected' ||
            peer.iceConnectionState === 'completed';
          const keepConnectedDesktopStaleSession = shouldKeepConnectedDesktopStaleWebRtcSession({
            staleSessionFailure,
            streamType,
            connectionEstablished,
          });
          if (connectionEstablished && !staleSessionFailure && !hardFailure) {
            const retryDelayMs = Math.min(
              WEBRTC_SIGNALING_MAX_RECONNECT_MS,
              WEBRTC_SIGNALING_RECONNECT_MS +
                WEBRTC_SIGNALING_RECONNECT_BACKOFF_MS * consecutiveSubscriptionFailures
            );
            subscriptionRetryMs = retryDelayMs;
            console.warn(
              '[WebRTCLiveStreamWindow] WebRTC signaling disconnected after connection; keeping peer alive and retrying:',
              {
                error: getWebRtcErrorMessage(error) || error,
                sessionId,
                streamId,
                webrtcSessionId: webRtcSessionIdRef.current,
                consecutiveSubscriptionFailures,
                retryDelayMs,
                connectionState: peer.connectionState,
                iceConnectionState: peer.iceConnectionState,
              }
            );
            return;
          }
          if (staleSessionFailure || hardFailure || exceededFailureLimit) {
            shouldReconnectSubscription = false;
            webRtcStartingRef.current = false;
            setWebRtcBootstrapping(false);
            const terminateRemoteSession = keepConnectedDesktopStaleSession
              ? false
              : shouldTerminateWebRtcSessionAfterPollingFailure({
                  staleSessionFailure,
                  transientFailure,
                  exceededFailureLimit,
                  hardFailure,
                });
            console.warn('[WebRTCLiveStreamWindow] Stopping WebRTC viewer after signaling failure:', {
              error: getWebRtcErrorMessage(error) || error,
              staleSessionFailure,
              hardFailure,
              transientFailure,
              exceededFailureLimit,
              keepConnectedDesktopStaleSession,
              terminateRemoteSession,
            });
            if (staleSessionFailure) {
              setWebRtcUnavailableMessage(null);
            } else {
              setWebRtcUnavailableMessage(
                getWebRtcErrorMessage(error) || 'Could not connect to the live stream.'
              );
            }
            recordViewerDebugStep('poll-failure', {
              ...connectionFailure(error),
              webrtcSessionId: webRtcSessionIdRef.current,
              staleSessionFailure,
              hardFailure,
              transientFailure,
              exceededFailureLimit,
              consecutiveSubscriptionFailures,
              keepConnectedDesktopStaleSession,
              terminateRemoteSession,
            });
            if (updateRequired || (staleSessionFailure && streamType !== 'desktop')) {
              webRtcStaleSessionStoppedRef.current = true;
            }
            stopWebRtcViewer({
              reason:
                staleSessionFailure && streamType === 'desktop'
                  ? 'poll-failure-stale-desktop-session'
                  : 'poll-failure',
              terminateRemoteSession,
              preserveRemoteStream:
                (staleSessionFailure && streamType === 'desktop') ||
                keepConnectedDesktopStaleSession ||
                transientFailure,
            });
            if (staleSessionFailure && streamType === 'desktop') {
              webRtcStaleSessionStoppedRef.current = false;
              requestRateLimitedWebRtcReconnect('poll-failure-stale-desktop-session', {
                bootstrapping: true,
                clearUnavailable: true,
                ignoreCooldown: true,
              });
            }
            if (
              shouldScheduleWebRtcPollingFailureReconnect({
                staleSessionFailure,
                transientFailure,
                exceededFailureLimit,
                hardFailure,
              })
            ) {
              scheduleSoftReconnect(
                exceededFailureLimit ? 'poll-failure-limit' : 'poll-failure-transient',
                1_500
              );
            }
            return;
          }
          console.warn('[WebRTCLiveStreamWindow] WebRTC signaling subscription failed:', error);
        } finally {
          if (viewerSignalSubscriptionRef.current === subscription) viewerSignalSubscriptionRef.current = null;
          if (
            shouldReconnectSubscription &&
            instanceToken === webRtcInstanceTokenRef.current &&
            webRtcPeerRef.current &&
            webRtcSessionIdRef.current
          ) {
            webRtcPollTimerRef.current = window.setTimeout(() => {
              void listenForEvents();
            }, subscriptionRetryMs);
          }
        }
      };
      if (standby) {
        setWebRtcRemoteStream(aggregatedRemoteStream);
        markInteractiveConnectionReady();
        setWebRtcInputReady(reliableInputChannel?.readyState === 'open' && volatileInputChannel?.readyState === 'open');
        recordViewerDebugStep('direct-desktop-standby-resumed', { webrtcSessionId });
        void listenForEvents();
        return;
      }
      // The session already exists. Listen for its answer while the signed
      // offer is in flight, so a delayed acknowledgement cannot hold up media.
      const offerSubmission = submitOffer();
      void listenForEvents();
      await offerSubmission;
      if (!isCurrentWebRtcInstance(instanceToken, peer) || webRtcConnectedRef.current) return;
      const handshakeTimeoutMs = getWebRtcHandshakeTimeoutMs(
        Boolean(registeredDeviceId && registeredDeviceId !== deviceId)
      );
      webRtcConnectTimeoutRef.current = window.setTimeout(() => {
        if (instanceToken !== webRtcInstanceTokenRef.current) {
          return;
        }
        if (peer.connectionState === 'connected' && (!tailnetGuard || tailnetGuard.refresh()) && hasEstablishedRemoteVideo()) {
          markInteractiveConnectionReady();
          return;
        }
        if (advanceDesktopIceAttempt('ice-attempt-timeout')) return;
        if (!webRtcConnectedRef.current) {
          webRtcStartingRef.current = false;
          setWebRtcBootstrapping(false);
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
          setWebRtcUnavailableMessage('Could not connect to the live stream. Retrying shortly.');
          stopWebRtcViewer({
            reason: 'handshake-timeout',
            terminateRemoteSession: false,
            preserveRemoteStream: true,
          });
          scheduleSoftReconnect('handshake-timeout', WEBRTC_TRANSIENT_STARTUP_RETRY_MS);
        }
      }, handshakeTimeoutMs);
    } catch (error) {
      if (instanceToken !== webRtcInstanceTokenRef.current) {
        return;
      }
      recordViewerDebugStep('startup-error', {
        ...connectionFailure(error),
        error:
          error instanceof Error
            ? { name: error.name, message: error.message }
            : { message: String(error) },
      });
      const transientStartupFailure = isTransientWebRtcFailure(error);
      webRtcStartingRef.current = false;
      console.warn('[WebRTCLiveStreamWindow] Failed to start WebRTC viewer:', error);
      if (transientStartupFailure) {
        stopWebRtcViewer({
          reason: 'startup-transient-failure',
          preserveRemoteStream: true,
          terminateRemoteSession: false,
        });
        // Brief recovery stays quiet, but repeated failures must not look like
        // a healthy connection still starting. Keep retrying without exposing
        // raw server errors, credentials or tunnel URLs in the stream overlay.
        transientStartupFailureCountRef.current += 1;
        setWebRtcUnavailableMessage(
          transientStartupFailureCountRef.current >= WEBRTC_STARTUP_FAILURE_NOTICE_THRESHOLD
            ? WEBRTC_STARTUP_FAILURE_NOTICE
            : null
        );
        setWebRtcBootstrapping(true);
        enableWebRtcForStream(webRtcStateKey);
        clearWebRtcAttemptForStream(webRtcStateKey);
        viewerStartAttemptKeyRef.current = null;
        if (webRtcStartupRetryTimerRef.current != null) {
          window.clearTimeout(webRtcStartupRetryTimerRef.current);
        }
        const retryDelayMs = Math.min(
          WEBRTC_TRANSIENT_STARTUP_RETRY_MS,
          WEBRTC_TRANSIENT_STARTUP_RETRY_MIN_MS *
            2 ** Math.min(transientStartupFailureCountRef.current - 1, 3)
        );
        recordViewerDebugStep('startup-transient-retry-scheduled', {
          retryDelayMs,
          failureCount: transientStartupFailureCountRef.current,
        });
        webRtcStartupRetryTimerRef.current = window.setTimeout(() => {
          webRtcStartupRetryTimerRef.current = null;
          requestRateLimitedWebRtcReconnect('startup-transient-failure', {
            bootstrapping: true,
            clearUnavailable:
              transientStartupFailureCountRef.current < WEBRTC_STARTUP_FAILURE_NOTICE_THRESHOLD,
            ignoreCooldown: true,
          });
        }, retryDelayMs);
        return;
      }
      setWebRtcBootstrapping(false);
      setWebRtcUnavailableMessage(
        getWebRtcErrorMessage(error) || 'Could not connect to the live stream.'
      );
      stopWebRtcViewer({ reason: 'startup-error' });
    }
  }, [
    employeeId,
    appId,
    appName,
    browserInteractionWindowId,
    browserTabId,
    deviceId,
    registeredDeviceId,
    desktopDisplayId,
    captureSpeakerAudio,
    viewerMicrophoneEnabled,
    onAudioWarning,
    onDeviceInputWarning,
    onViewerMicrophoneCaptureFailed,
    isCurrentWebRtcInstance,
    isTerminalWebRtcHostError,
    webAuthnEnabled,
    webAuthnGeneration,
    attachWebAuthnPeer,
    restartNonce,
    remoteRuntimeAuthReady,
    canUseCloudflareRealtimePublicAuth,
    sessionId,
    setRestartNonce,
    cursorSurfaceRef,
    onHostDisplayBounds,
    onInputSessionBinding,
    setRemoteCursorOverlay,
    setWebRtcBootstrapping,
    setWebRtcConnected,
    setWebRtcRemoteStream,
    setWebRtcUnavailableMessage,
    shouldUseDedicatedWebRtc,
    stopWebRtcViewer,
    streamId,
    streamType,
    viewerTransportAuthReady,
    webRtcConnectTimeoutRef,
    webRtcClientActive,
    webRtcConnectedRef,
    webRtcInputReliableChannelRef,
    webRtcInputVolatileChannelRef,
    webRtcInstanceTokenRef,
    webRtcPeerRef,
    webRtcPollTimerRef,
    webRtcSessionIdRef,
    webRtcSinceRef,
    recordViewerDebugStep,
    requestRateLimitedWebRtcReconnect,
    webRtcStartingRef,
    webRtcStateKey,
    windowId,
    windowName,
  ]);

  useEffect(() => {
    stopWebRtcViewerRef.current = stopWebRtcViewer;
    const stopOnPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) {
        stopWebRtcViewer({ reason: 'page-unload', terminateRemoteSession: true });
      }
    };
    window.addEventListener('pagehide', stopOnPageHide);
    return () => window.removeEventListener('pagehide', stopOnPageHide);
  }, [stopWebRtcViewer]);

  useEffect(() => {
    // React effects can be deferred until the WebView wakes. Close the peer
    // during the lifecycle event, even when the host still reports visible.
    let released = false;
    const syncNativeViewer = () => {
      if (isNativeViewerHidden()) {
        if (released) return;
        released = true;
        stopWebRtcViewerRef.current?.({ reason: 'viewer-inactive', terminateRemoteSession: true });
      } else if (released) {
        released = false;
        // A quick hide/show can batch the active state back to its old value.
        setRestartNonce(version => version + 1);
      }
    };
    const unsubscribe = subscribeToDocumentVisibility(syncNativeViewer);
    syncNativeViewer();
    return unsubscribe;
  }, [setRestartNonce]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    if (!webRtcClientActive || !shouldUseDedicatedWebRtc) {
      return;
    }

    const markBackgrounded = () => {
      webRtcWasBackgroundedRef.current = true;
    };

    const requestForegroundReconnect = (reason: string) => {
      if (
        !webRtcClientActive ||
        !viewerTransportAuthReady ||
        !shouldUseDedicatedWebRtc ||
        !sessionId ||
        !streamId
      ) {
        return;
      }
      const peer = webRtcPeerRef.current;
      const missingViewer = !peer && !webRtcSessionIdRef.current && !webRtcStartingRef.current;
      const brokenViewer =
        peer?.connectionState === 'failed' ||
        peer?.connectionState === 'closed' ||
        peer?.iceConnectionState === 'failed' ||
        peer?.iceConnectionState === 'closed';
      const transientDisconnectedViewer =
        peer?.connectionState === 'disconnected' || peer?.iceConnectionState === 'disconnected';
      const hasUnavailableState = Boolean(webRtcUnavailableMessage);
      const returnedFromBackground =
        reason === 'visibilitychange' || reason === 'pageshow' || reason === 'focus';
      const disconnectedAfterBackground = returnedFromBackground && transientDisconnectedViewer;
      // A previous failure notice stays visible while an automatic retry runs.
      // Focus must not cancel that retry and start another negotiation.
      if (webRtcStartingRef.current && !brokenViewer && !disconnectedAfterBackground) return;
      const shouldRebuild = shouldRebuildWebRtcViewerOnForeground({
        missingViewer,
        brokenViewer,
        disconnectedAfterBackground,
        hasUnavailableState,
      });
      if (!shouldRebuild) {
        if (hasUnavailableState) {
          setWebRtcUnavailableMessage(null);
        }
        cloudflareRealtimeViewerRef.current?.nudgeInputHandshake();
        recordViewerDebugStep('foreground-reconnect-skipped', {
          reason,
          hasUnavailableState,
          inputReadyState: webRtcInputReliableChannelRef.current?.readyState ?? null,
          connectionState: peer?.connectionState ?? null,
          iceConnectionState: peer?.iceConnectionState ?? null,
        });
        return;
      }
      const now = Date.now();
      if (now - webRtcLastFocusRetryAtRef.current < WEBRTC_FOCUS_RETRY_COOLDOWN_MS) {
        return;
      }
      webRtcLastFocusRetryAtRef.current = now;
      console.warn('[WebRTCLiveStreamWindow] Reconnecting WebRTC viewer after foreground focus', {
        reason,
        sessionId,
        streamId,
        hasUnavailableState,
        connectionState: peer?.connectionState ?? null,
        iceConnectionState: peer?.iceConnectionState ?? null,
      });
      recordViewerDebugStep('foreground-reconnect-requested', {
        reason,
        hasUnavailableState,
        hadPeer: Boolean(peer),
        hadWebRtcSessionId: Boolean(webRtcSessionIdRef.current),
        connectionState: peer?.connectionState ?? null,
        iceConnectionState: peer?.iceConnectionState ?? null,
      });
      viewerStartAttemptKeyRef.current = null;
      enableWebRtcForStream(webRtcStateKey);
      clearWebRtcAttemptForStream(webRtcStateKey);
      requestWebRtcRetryForStream(webRtcStateKey);
      setWebRtcUnavailableMessage(null);
      if (brokenViewer || peer || webRtcSessionIdRef.current || hasUnavailableState) {
        stopWebRtcViewer({
          reason: `foreground-reconnect:${reason}`,
          preserveRemoteStream: true,
          terminateRemoteSession: false,
        });
      }
      setRestartNonce(version => version + 1);
    };

    const markForegrounded = (reason = 'focus') => {
      const isVisible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
      if (!isVisible) {
        webRtcWasBackgroundedRef.current = true;
        return;
      }
      const wasBackgrounded = webRtcWasBackgroundedRef.current;
      webRtcWasBackgroundedRef.current = false;
      requestForegroundReconnect(wasBackgrounded ? reason : `${reason}:already-visible`);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        markBackgrounded();
        recordViewerDebugStep('viewer-backgrounded-hidden', {
          hadPeer: Boolean(webRtcPeerRef.current),
          inputReadyState: webRtcInputReliableChannelRef.current?.readyState ?? null,
        });
        // useWebRtcViewerState keeps an established peer active while its browser tab is hidden,
        // but pauses a never-connected/failed peer and native mobile background viewers. Tearing
        // down here would bypass that policy and turn every ordinary tab switch into a reconnect.
        console.info('[WebRTCLiveStreamWindow] Preserving connected hidden-tab viewer', {
          sessionId,
          streamId,
          connectionState: webRtcPeerRef.current?.connectionState ?? null,
          inputReadyState: webRtcInputReliableChannelRef.current?.readyState ?? null,
        });
        return;
      }
      markForegrounded('visibilitychange');
    };
    const handleWindowFocus = () => markForegrounded('focus');
    const handlePageShow = () => markForegrounded('pageshow');

    window.addEventListener('blur', markBackgrounded);
    window.addEventListener('focus', handleWindowFocus);
    window.addEventListener('pageshow', handlePageShow);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('blur', markBackgrounded);
      window.removeEventListener('focus', handleWindowFocus);
      window.removeEventListener('pageshow', handlePageShow);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [
    viewerTransportAuthReady,
    sessionId,
    setRestartNonce,
    setWebRtcUnavailableMessage,
    shouldUseDedicatedWebRtc,
    stopWebRtcViewer,
    streamId,
    webRtcClientActive,
    webRtcPeerRef,
    webRtcSessionIdRef,
    webRtcStartingRef,
    webRtcStateKey,
    webRtcUnavailableMessage,
    recordViewerDebugStep,
    webRtcInputReliableChannelRef,
  ]);

  useEffect(() => {
    const audioOptionsChanged =
      viewerAudioOptionsRef.current.captureSpeakerAudio !== captureSpeakerAudio ||
      viewerAudioOptionsRef.current.viewerMicrophoneEnabled !== viewerMicrophoneEnabled;
    viewerAudioOptionsRef.current = { captureSpeakerAudio, viewerMicrophoneEnabled };
    const nextTargetKey = buildWebRtcViewerBindingKey({
      webAuthnEnabled,
      webAuthnGeneration,
      employeeId,
      browserInteractionWindowId,
      browserTabId,
      deviceId,
      registeredDeviceId,
      desktopDisplayId,
      captureSpeakerAudio,
      viewerMicrophoneEnabled,
      sessionId,
      shouldUseDedicatedWebRtc,
      streamId,
      streamType,
      windowId,
    });
    const previousTargetKey = viewerBindingKeyRef.current;
    if (!previousTargetKey) {
      viewerBindingKeyRef.current = nextTargetKey;
      webRtcStaleSessionStoppedRef.current = false;
      return;
    }
    if (!nextTargetKey) {
      transientStartupFailureCountRef.current = 0;
      viewerBindingKeyRef.current = null;
      viewerStartAttemptKeyRef.current = null;
      webRtcStaleSessionStoppedRef.current = false;
      stopWebRtcViewer({ reason: 'viewer-target-cleared' });
      return;
    }
    if (previousTargetKey === nextTargetKey) {
      return;
    }
    viewerBindingKeyRef.current = nextTargetKey;
    transientStartupFailureCountRef.current = 0;
    viewerStartAttemptKeyRef.current = null;
    webRtcStaleSessionStoppedRef.current = false;
    stopWebRtcViewer({
      reason: 'viewer-target-changed',
      ...(audioOptionsChanged ? { terminateRemoteSession: true, preserveRemoteStream: true } : {}),
    });
  }, [
    webAuthnEnabled,
    webAuthnGeneration,
    employeeId,
    browserInteractionWindowId,
    browserTabId,
    deviceId,
    registeredDeviceId,
    desktopDisplayId,
    captureSpeakerAudio,
    viewerMicrophoneEnabled,
    sessionId,
    shouldUseDedicatedWebRtc,
    stopWebRtcViewer,
    streamId,
    streamType,
    windowId,
  ]);

  useEffect(() => {
    if (!webRtcClientActive) {
      setWebRtcBootstrapping(false);
      // A booted viewer must leave the host now: never park its peer for a later handoff.
      stopWebRtcViewer(
        desktopControlTakenOver
          ? { reason: 'control-taken-over', terminateRemoteSession: true }
          : { reason: 'viewer-inactive' }
      );
      return;
    }
    if (!viewerTransportAuthReady) {
      setWebRtcBootstrapping(true);
      return;
    }
    if (!shouldUseDedicatedWebRtc) {
      stopWebRtcViewer({
        reason: 'viewer-disabled',
      });
      return;
    }
    const attemptTargetKey = buildWebRtcViewerBindingKey({
      webAuthnEnabled,
      webAuthnGeneration,
      employeeId,
      browserInteractionWindowId,
      browserTabId,
      deviceId,
      registeredDeviceId,
      desktopDisplayId,
      captureSpeakerAudio,
      viewerMicrophoneEnabled,
      sessionId,
      shouldUseDedicatedWebRtc,
      streamId,
      streamType,
      windowId,
    });
    const attemptKey = attemptTargetKey ? `${attemptTargetKey}::${restartNonce}` : null;
    if (attemptKey && viewerStartAttemptKeyRef.current === attemptKey) {
      return;
    }
    logWebRtcViewerDebug('[WebRTCLiveStreamWindow] Requesting WebRTC viewer start from effect', {
      shouldUseDedicatedWebRtc,
      remoteRuntimeAuthReady,
      viewerTransportAuthReady,
      sessionId,
      streamId,
      viewerMicrophoneEnabled,
    });
    return scheduleWebRtcViewerStart(
      attemptKey,
      viewerStartAttemptKeyRef,
      webRtcStartTimerRef,
      () => {
        void startWebRtcViewer();
      }
    );
  }, [
    webAuthnEnabled,
    webAuthnGeneration,
    employeeId,
    sessionId,
    webRtcClientActive,
    desktopControlTakenOver,
    browserInteractionWindowId,
    browserTabId,
    deviceId,
    registeredDeviceId,
    desktopDisplayId,
    captureSpeakerAudio,
    viewerMicrophoneEnabled,
    setWebRtcBootstrapping,
    setWebRtcUnavailableMessage,
    restartNonce,
    viewerTransportAuthReady,
    shouldUseDedicatedWebRtc,
    startWebRtcViewer,
    stopWebRtcViewer,
    streamId,
    streamType,
    windowId,
    webRtcStartTimerRef,
  ]);

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      !webRtcConnected ||
      !webRtcClientActive ||
      !shouldUseDedicatedWebRtc
    ) {
      return;
    }

    let progressTimer: number | null = null;
    let progressInterval: number | null = null;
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

    const reportStalledMedia = (sample: WebRtcVideoProgressSample, reason: string) => {
      if (stalledReported) {
        return;
      }
      recordViewerDebugStep('media-progress-stalled-observed', {
        reason,
        currentTime: sample.currentTime,
        decodedFrames: sample.decodedFrames,
        readyState: sample.readyState,
        videoWidth: sample.videoWidth,
        videoHeight: sample.videoHeight,
        connectionState: webRtcPeerRef.current?.connectionState ?? null,
        iceConnectionState: webRtcPeerRef.current?.iceConnectionState ?? null,
      });
      const peerConnectionState = webRtcPeerRef.current?.connectionState ?? null;
      const videoElement = webRtcVideoRef.current;
      const attachedStream =
        videoElement?.srcObject instanceof MediaStream ? videoElement.srcObject : null;
      const mediaTrackReadyState = attachedStream?.getVideoTracks()[0]?.readyState ?? null;
      const lastTransportProgressAt = viewerQualityLastProgressAtRef.current;
      const mediaTransportStalled =
        lastTransportProgressAt === 0 ||
        Date.now() - lastTransportProgressAt >= WEBRTC_MEDIA_TRANSPORT_STALL_MS;
      if (
        !shouldReconnectWebRtcAfterMediaStall({
          connectionState: peerConnectionState,
          mediaTransportStalled,
          mediaTrackReadyState,
        })
      ) {
        // A static desktop is allowed to stop producing decodable frames while the
        // peer and its screen track remain healthy. Reconnecting here caused the
        // visible stream to tear down every few seconds on an idle screen.
        console.info(
          '[WebRTCLiveStreamWindow] Desktop media is idle with a healthy live track; keeping the connection',
          {
            reason,
            sessionId,
            streamId,
            currentTime: sample.currentTime,
            decodedFrames: sample.decodedFrames,
            lastTransportProgressAt,
          }
        );
        // The first flat-video threshold can arrive before the independent
        // transport-stall grace period expires. Keep sampling so a genuinely
        // frozen rollout track is reclassified once that grace elapses.
        stalledSampleCount = 0;
        lastProgressSample = sample;
        return;
      }
      stalledReported = true;
      clearProgressTimers();
      console.warn('[WebRTCLiveStreamWindow] Native desktop WebRTC capture stalled; reconnecting', {
        reason,
        sessionId,
        streamId,
        currentTime: sample.currentTime,
        decodedFrames: sample.decodedFrames,
        readyState: sample.readyState,
        videoWidth: sample.videoWidth,
        videoHeight: sample.videoHeight,
        lastTransportProgressAt,
      });
      webRtcStartingRef.current = false;
      webRtcConnectedRef.current = false;
      setWebRtcBootstrapping(false);
      setWebRtcConnected(false);
      setWebRtcUnavailableMessage('Live connection stalled. Reconnecting to the desktop stream.');
      stopWebRtcViewer({
        reason: `media-progress-stalled:${reason}`,
        terminateRemoteSession: false,
        preserveRemoteStream: true,
      });
      requestRateLimitedWebRtcReconnect(`media-progress-stalled:${reason}`);
    };

    const checkMediaProgress = () => {
      if (
        !shouldMonitorWebRtcMediaProgress(
          typeof document === 'undefined' ? undefined : document.visibilityState
        )
      ) {
        stalledSampleCount = 0;
        lastProgressSample = null;
        return;
      }
      if (!webRtcConnectedRef.current || !isUsablePeerConnection(webRtcPeerRef.current)) {
        return;
      }

      const sample = getWebRtcVideoProgressSample(webRtcVideoRef.current);
      if (!sample) {
        stalledSampleCount = 0;
        lastProgressSample = null;
        return;
      }

      if (!isWebRtcVideoProgressMeasurable(sample)) {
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
            reportStalledMedia(sample, 'unmeasurable-video');
          }
          return;
        }
        stalledSampleCount = 0;
        lastProgressSample = null;
        return;
      }

      if (!lastProgressSample) {
        lastProgressSample = sample;
        stalledSampleCount = 0;
        recordViewerDebugStep('media-progress-baseline', {
          currentTime: sample.currentTime,
          decodedFrames: sample.decodedFrames,
          readyState: sample.readyState,
          videoWidth: sample.videoWidth,
          videoHeight: sample.videoHeight,
        });
        return;
      }

      if (hasWebRtcVideoProgressAdvanced(lastProgressSample, sample)) {
        lastProgressSample = sample;
        stalledSampleCount = 0;
        return;
      }

      const flatReason =
        getFlatWebRtcVideoProgressReason(lastProgressSample, sample) ?? 'flat-video-progress';
      stalledSampleCount += 1;
      recordViewerDebugStep('media-progress-flat', {
        stalledSampleCount,
        flatReason,
        currentTime: sample.currentTime,
        decodedFrames: sample.decodedFrames,
        readyState: sample.readyState,
        videoWidth: sample.videoWidth,
        videoHeight: sample.videoHeight,
        connectionState: webRtcPeerRef.current?.connectionState ?? null,
        iceConnectionState: webRtcPeerRef.current?.iceConnectionState ?? null,
      });
      if (stalledSampleCount >= WEBRTC_MEDIA_STALLED_SAMPLE_LIMIT) {
        reportStalledMedia(sample, flatReason);
      }
    };

    progressTimer = window.setTimeout(() => {
      checkMediaProgress();
      progressInterval = window.setInterval(checkMediaProgress, WEBRTC_MEDIA_PROGRESS_POLL_MS);
    }, WEBRTC_MEDIA_PROGRESS_GRACE_MS);

    return clearProgressTimers;
  }, [
    recordViewerDebugStep,
    requestRateLimitedWebRtcReconnect,
    setWebRtcConnected,
    setWebRtcUnavailableMessage,
    shouldUseDedicatedWebRtc,
    stopWebRtcViewer,
    streamId,
    sessionId,
    webRtcClientActive,
    webRtcConnected,
    webRtcConnectedRef,
    webRtcPeerRef,
    webRtcStartingRef,
    webRtcVideoRef,
  ]);

  // Dead-stream watchdog. Media RTP alone is not a liveness signal: a host with
  // a still screen and no speaker audio sends no RTP at all (measured: flat for
  // 39 s on a healthy Chromium sender). The selected candidate pair also counts
  // the host's RTCP reports, which arrive about every second while the host is
  // alive (longest gap 1 s). So once bytes have flowed on this peer,
  // WEBRTC_DEAD_TRANSPORT_MS with no inbound bytes on the selected pair, or an
  // ended video track, means the stream is dead even while the peer still says
  // connected. The slower media-progress watchdog above keeps judging flat video.
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      !webRtcConnected ||
      !webRtcClientActive ||
      !shouldUseDedicatedWebRtc
    ) {
      return;
    }
    const peer = webRtcPeerRef.current;
    if (!peer) return;
    let lastBytes: number | null = null;
    let lastChangeAt = Date.now();
    let reported = false;
    let sampling = false;

    const reportDead = (reason: string, detail: Record<string, unknown>) => {
      if (reported || webRtcPeerRef.current !== peer) return;
      reported = true;
      window.clearInterval(intervalId);
      recordViewerDebugStep('dead-stream-detected', { reason, ...detail });
      console.warn('[WebRTCLiveStreamWindow] Desktop stream is dead; reconnecting', {
        reason, sessionId, streamId, ...detail,
      });
      webRtcStartingRef.current = false;
      webRtcConnectedRef.current = false;
      setWebRtcBootstrapping(false);
      setWebRtcConnected(false);
      setWebRtcUnavailableMessage('Reconnecting…');
      stopWebRtcViewer({
        reason: `dead-stream:${reason}`,
        terminateRemoteSession: false,
        preserveRemoteStream: true,
      });
      requestRateLimitedWebRtcReconnect(`dead-stream:${reason}`, { ignoreCooldown: true });
    };

    const check = async () => {
      if (sampling || reported) return;
      if (!shouldMonitorWebRtcMediaProgress(typeof document === 'undefined' ? undefined : document.visibilityState)) {
        lastBytes = null;
        lastChangeAt = Date.now();
        return;
      }
      if (webRtcPeerRef.current !== peer || peer.connectionState === 'closed') return;
      const video = webRtcVideoRef.current;
      const attached = video?.srcObject instanceof MediaStream ? video.srcObject : null;
      if (attached?.getVideoTracks()[0]?.readyState === 'ended') {
        reportDead('video-track-ended', { connectionState: peer.connectionState });
        return;
      }
      sampling = true;
      let bytes = 0;
      try {
        const stats = await peer.getStats();
        // Transport-level bytes (RTP, RTCP and data channels) on the selected pair.
        for (const pair of getWebRtcSelectedCandidatePairs(stats)) {
          const received = (pair as { bytesReceived?: unknown }).bytesReceived;
          if (typeof received === 'number') bytes += received;
        }
      } catch {
        return;
      } finally {
        sampling = false;
      }
      if (webRtcPeerRef.current !== peer || reported) return;
      const now = Date.now();
      if (lastBytes === null || bytes !== lastBytes) {
        // Arm only after this peer has received media.
        if (lastBytes !== null || bytes > 0) lastChangeAt = now;
        lastBytes = bytes > 0 ? bytes : null;
        return;
      }
      if (now - lastChangeAt >= WEBRTC_DEAD_TRANSPORT_MS) {
        reportDead('no-inbound-transport', {
          silentMs: now - lastChangeAt,
          connectionState: peer.connectionState,
          iceConnectionState: peer.iceConnectionState,
        });
      }
    };

    const intervalId = window.setInterval(() => void check(), WEBRTC_DEAD_TRANSPORT_POLL_MS);
    return () => window.clearInterval(intervalId);
  }, [
    recordViewerDebugStep,
    requestRateLimitedWebRtcReconnect,
    setWebRtcBootstrapping,
    setWebRtcConnected,
    setWebRtcUnavailableMessage,
    shouldUseDedicatedWebRtc,
    stopWebRtcViewer,
    streamId,
    sessionId,
    webRtcClientActive,
    webRtcConnected,
    webRtcConnectedRef,
    webRtcPeerRef,
    webRtcStartingRef,
    webRtcVideoRef,
  ]);

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      !webRtcClientActive ||
      !shouldUseDedicatedWebRtc ||
      streamType !== 'desktop'
    ) {
      viewerQualityLastSampleRef.current = null;
      viewerQualityLastProgressAtRef.current = 0;
      setIsRelayedConnection(false);
      return;
    }

    const collectViewerQualityStats = async () => {
      const peer = webRtcPeerRef.current;
      const video = webRtcVideoRef.current;
      if (!peer || peer.connectionState === 'closed') {
        viewerQualityLastSampleRef.current = null;
        viewerQualityLastProgressAtRef.current = 0;
        setIsRelayedConnection(false);
        return;
      }

      let stats: RTCStatsReport;
      try {
        stats = await peer.getStats();
      } catch (error) {
        console.warn('[WebRTCLiveStreamWindow][Quality] Failed to read viewer stats', {
          sessionId,
          streamId,
          error,
        });
        return;
      }
      // A completed sample from a retired peer must not describe its successor.
      if (webRtcPeerRef.current !== peer || peer.signalingState === 'closed') return;

      let inboundVideo: any | null = null;
      const [selectedCandidatePair] = getWebRtcSelectedCandidatePairs(stats);
      let inboundVideoCodec: any | null = null;
      let localCandidate: any | null = null;
      let remoteCandidate: any | null = null;
      let inputMessagesSent = 0;
      const inputLabels = new Set([
        webRtcInputReliableChannelRef.current?.label,
        webRtcInputVolatileChannelRef.current?.label,
      ].filter(Boolean));
      stats.forEach(report => {
        const next = report as any;
        if (next.type === 'data-channel' && inputLabels.has(next.label)) {
          inputMessagesSent += getFiniteNumber(next.messagesSent) ?? 0;
        }
        if (next.type === 'inbound-rtp' && (next.kind === 'video' || next.mediaType === 'video')) {
          inboundVideo = next;
        }
      });
      if (inboundVideo?.codecId) {
        inboundVideoCodec = stats.get(inboundVideo.codecId) ?? null;
      }
      if (selectedCandidatePair) {
        localCandidate = stats.get(selectedCandidatePair.localCandidateId) ?? null;
        remoteCandidate = stats.get(selectedCandidatePair.remoteCandidateId) ?? null;
      }
      const route = classifyWebRtcCandidatePair(localCandidate, remoteCandidate);
      setIsRelayedConnection(route === 'host-relay');

      const now = Date.now();
      const sample: ViewerQualityStatsSample = {
        sampledAt: now,
        inputMessagesSent,
        framesDecoded: getFiniteNumber(inboundVideo?.framesDecoded),
        framesDropped: getFiniteNumber(inboundVideo?.framesDropped),
        bytesReceived: getFiniteNumber(inboundVideo?.bytesReceived),
        qpSum: getFiniteNumber(inboundVideo?.qpSum),
      };
      const previous = viewerQualityLastSampleRef.current;
      const elapsedSeconds =
        previous && now > previous.sampledAt ? (now - previous.sampledAt) / 1000 : undefined;
      const decodedFrameDelta =
        previous && sample.framesDecoded !== undefined && previous.framesDecoded !== undefined
          ? sample.framesDecoded - previous.framesDecoded
          : undefined;
      const droppedFrameDelta =
        previous && sample.framesDropped !== undefined && previous.framesDropped !== undefined
          ? sample.framesDropped - previous.framesDropped
          : undefined;
      const byteDelta =
        previous && sample.bytesReceived !== undefined && previous.bytesReceived !== undefined
          ? sample.bytesReceived - previous.bytesReceived
          : undefined;
      const qpDelta =
        previous && sample.qpSum !== undefined && previous.qpSum !== undefined
          ? sample.qpSum - previous.qpSum
          : undefined;
      if (
        !previous ||
        (decodedFrameDelta !== undefined && decodedFrameDelta > 0) ||
        (byteDelta !== undefined && byteDelta > 0)
      ) {
        viewerQualityLastProgressAtRef.current = now;
        // Media from this computer is a live answer: presence must not call it offline.
        if (previous) markDeviceReachable(registeredDeviceId || deviceId);
      }
      const rect = video?.getBoundingClientRect();
      const inboundFrameWidth = getFiniteNumber(inboundVideo?.frameWidth);
      const inboundFrameHeight = getFiniteNumber(inboundVideo?.frameHeight);
      const videoWidth = video?.videoWidth;
      const videoHeight = video?.videoHeight;
      const renderedWidth = rect && rect.width > 0 ? Math.round(rect.width) : undefined;
      const renderedHeight = rect && rect.height > 0 ? Math.round(rect.height) : undefined;
      const renderScaleX =
        videoWidth && renderedWidth ? roundNumber(renderedWidth / videoWidth, 3) : undefined;
      const renderScaleY =
        videoHeight && renderedHeight ? roundNumber(renderedHeight / videoHeight, 3) : undefined;
      const bitrateKbps =
        elapsedSeconds && byteDelta !== undefined
          ? roundNumber((byteDelta * 8) / elapsedSeconds / 1000, 1)
          : undefined;
      const decodedFps =
        elapsedSeconds && decodedFrameDelta !== undefined
          ? roundNumber(decodedFrameDelta / elapsedSeconds, 1)
          : undefined;
      const droppedFps =
        elapsedSeconds && droppedFrameDelta !== undefined
          ? roundNumber(droppedFrameDelta / elapsedSeconds, 1)
          : undefined;
      const avgQp =
        qpDelta !== undefined && decodedFrameDelta && decodedFrameDelta > 0
          ? roundNumber(qpDelta / decodedFrameDelta, 1)
          : undefined;
      const qualityPayload = {
        sessionId,
        streamId,
        webrtcSessionId: webRtcSessionIdRef.current,
        peerConnectionState: peer.connectionState,
        iceConnectionState: peer.iceConnectionState,
        audio: collectWebRtcAudioQualityStats(peer, stats),
        inbound: {
          frameWidth: inboundFrameWidth,
          frameHeight: inboundFrameHeight,
          framesDecoded: sample.framesDecoded,
          framesDropped: sample.framesDropped,
          bitrateKbps,
          decodedFps,
          droppedFps,
          avgQp,
          jitter: getFiniteNumber(inboundVideo?.jitter),
          packetsLost: getFiniteNumber(inboundVideo?.packetsLost),
          packetsReceived: getFiniteNumber(inboundVideo?.packetsReceived),
          bytesReceived: sample.bytesReceived,
          decoderImplementation: inboundVideo?.decoderImplementation,
          codec: inboundVideoCodec
            ? {
                mimeType: inboundVideoCodec.mimeType,
                clockRate: inboundVideoCodec.clockRate,
                sdpFmtpLine: inboundVideoCodec.sdpFmtpLine,
              }
            : null,
        },
        videoElement: {
          videoWidth,
          videoHeight,
          readyState: video?.readyState,
          currentTime: video?.currentTime,
          renderedWidth,
          renderedHeight,
          renderScaleX,
          renderScaleY,
        },
        selectedCandidatePair: selectedCandidatePair
          ? {
              route,
              state: selectedCandidatePair.state,
              currentRoundTripTime: roundNumber(
                getFiniteNumber(selectedCandidatePair.currentRoundTripTime),
                3
              ),
              availableIncomingBitrate: getFiniteNumber(
                selectedCandidatePair.availableIncomingBitrate
              ),
              bytesReceived: getFiniteNumber(selectedCandidatePair.bytesReceived),
              bytesSent: getFiniteNumber(selectedCandidatePair.bytesSent),
              localCandidateType: localCandidate?.candidateType,
              localProtocol: localCandidate?.protocol,
              remoteCandidateType: remoteCandidate?.candidateType,
              remoteProtocol: remoteCandidate?.protocol,
            }
          : null,
      };
      publishWebRtcQualityDebugState('viewer', qualityPayload);
      const inputActive = Boolean(previous && (lastViewerInputAtRef?.current ?? 0) >= previous.sampledAt);
      const screenActive = (decodedFps ?? 0) + (droppedFps ?? 0) >= 2;
      const reasons = {
        lowBitrate: (screenActive || inputActive) && bitrateKbps !== undefined && bitrateKbps < 2_500,
        lowFps: (screenActive || inputActive) && decodedFps !== undefined && decodedFps < 2,
        highQp: avgQp !== undefined && avgQp >= 38,
        droppingFrames: droppedFps !== undefined && droppedFps > 1,
        browserDownscaled:
          (renderScaleX !== undefined && Math.abs(renderScaleX - 1) > 0.02) ||
          (renderScaleY !== undefined && Math.abs(renderScaleY - 1) > 0.02),
      };

      if (Object.values(reasons).some(Boolean)) {
        console.warn('[WebRTCLiveStreamWindow][Quality] Poor desktop viewer quality sample', {
          ...qualityPayload,
          reasons,
        });
      } else {
        console.info(
          '[WebRTCLiveStreamWindow][Quality] Desktop viewer quality sample',
          qualityPayload
        );
      }
      viewerQualityLastSampleRef.current = sample;
    };

    void collectViewerQualityStats();
    const intervalId = window.setInterval(
      () => void collectViewerQualityStats(),
      WEBRTC_VIEWER_QUALITY_LOG_INTERVAL_MS
    );
    return () => {
      window.clearInterval(intervalId);
      viewerQualityLastSampleRef.current = null;
    };
  }, [
    deviceId,
    registeredDeviceId,
    sessionId,
    shouldUseDedicatedWebRtc,
    streamId,
    streamType,
    webRtcClientActive,
    webRtcPeerRef,
    webRtcSessionIdRef,
    webRtcVideoRef,
  ]);

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      !webRtcClientActive ||
      !viewerTransportAuthReady ||
      !shouldUseDedicatedWebRtc ||
      !webRtcStateKey
    ) {
      return;
    }

    const timer = window.setInterval(() => {
      const visibilityState = document.visibilityState;
      if (
        isNativeViewerHidden() || !shouldRunWebRtcViewerReconnect({
          visibilityState,
        })
      ) {
        return;
      }
      if (webRtcStaleSessionStoppedRef.current) {
        recordViewerDebugStep('active-reconnect-skipped-stale-session', {
          hasPeer: Boolean(webRtcPeerRef.current),
          hasWebRtcSessionId: Boolean(webRtcSessionIdRef.current),
        });
        return;
      }
      const peer = webRtcPeerRef.current;
      const staleConnectingStartedAt = webRtcStartAttemptStartedAtRef.current;
      const connectedViewer =
        webRtcConnectedRef.current ||
        peer?.connectionState === 'connected' ||
        peer?.iceConnectionState === 'connected' ||
        peer?.iceConnectionState === 'completed';
      const waitingForStartup =
        staleConnectingStartedAt > 0 &&
        !connectedViewer &&
        (webRtcStartingRef.current || Boolean(peer) || Boolean(webRtcSessionIdRef.current));
      const staleConnectingGraceMs = isMobileWebRtcClient()
        ? MOBILE_WEBRTC_STALE_CONNECTING_RESTART_GRACE_MS
        : WEBRTC_STALE_CONNECTING_RESTART_GRACE_MS;
      if (waitingForStartup && Date.now() - staleConnectingStartedAt > staleConnectingGraceMs) {
        recordViewerDebugStep('active-reconnect-stale-connecting', {
          staleConnectingGraceMs,
          hasPeer: Boolean(peer),
          hasWebRtcSessionId: Boolean(webRtcSessionIdRef.current),
          connectionState: peer?.connectionState ?? null,
          iceConnectionState: peer?.iceConnectionState ?? null,
        });
        stopWebRtcViewer({
          reason: 'active-reconnect-stale-connecting',
          terminateRemoteSession: false,
          preserveRemoteStream: true,
        });
        requestRateLimitedWebRtcReconnect('active-reconnect-stale-connecting', {
          bootstrapping: true,
          clearUnavailable: true,
          ignoreCooldown: true,
        });
        return;
      }
      if (
        connectedViewer ||
        webRtcStartingRef.current ||
        webRtcRestartTimerRef.current != null ||
        webRtcConnectTimeoutRef.current != null
      ) {
        return;
      }
      if (!webRtcUnavailableMessage && peer) {
        return;
      }
      recordViewerDebugStep('active-reconnect-requested', {
        hasUnavailableState: Boolean(webRtcUnavailableMessage),
        hasPeer: Boolean(peer),
        hasWebRtcSessionId: Boolean(webRtcSessionIdRef.current),
      });
      requestRateLimitedWebRtcReconnect('active-reconnect', {
        bootstrapping: true,
        clearUnavailable: true,
        ignoreCooldown: shouldBypassWebRtcActiveReconnectCooldown({
          hasPeer: Boolean(peer),
          hasSessionId: Boolean(webRtcSessionIdRef.current),
        }),
      });
    }, activeReconnectIntervalMs);

    return () => {
      window.clearInterval(timer);
    };
  }, [
    activeReconnectIntervalMs,
    viewerTransportAuthReady,
    recordViewerDebugStep,
    requestRateLimitedWebRtcReconnect,
    shouldUseDedicatedWebRtc,
    stopWebRtcViewer,
    webRtcClientActive,
    webRtcConnectTimeoutRef,
    webRtcConnectedRef,
    webRtcInputReliableChannelRef,
    webRtcPeerRef,
    webRtcRestartTimerRef,
    webRtcSessionIdRef,
    webRtcSinceRef,
    webRtcStartingRef,
    webRtcUnavailableMessage,
  ]);

  useEffect(() => {
    return () => {
      stopWebRtcViewerRef.current?.({ reason: 'viewer-unmount' });
    };
  }, []);
  return { connectionDetails, isRelayedConnection };
};
