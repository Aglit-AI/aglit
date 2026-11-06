import { isProviderMediaFanoutEnabled } from '../../../../../desktop-app/shared/remote-media/remote-media-transport-policy';
import { isDeviceScopedRemoteDesktopStream } from '../remoteDesktopSessionIds';
import type { VisualStreamType } from './useVisualStreamInteraction';
import type { LocalCursorOverlayState } from './useWebRtcLiveStreamInteractions';
import type { RemoteDesktopInputTransport } from './cloudflareRealtimeProtocol';
import type { RemoteDesktopInputControlUiState } from './remoteDesktopInputControl';
import type { WebRtcHostCursorMessage } from './webRtcLiveStreamShared';

export const WEBRTC_IDLE_STOP_GRACE_MS = 90_000;

export { normalizePrimaryDesktopStreamId as normalizePrimaryDesktopViewerStreamId } from '../../../../../desktop-app/shared/remote-media/remote-desktop-stream-identity';

/** A canceled deferred start must remain eligible on the next effect pass. */
export const scheduleWebRtcViewerStart = (
  attemptKey: string | null,
  attemptKeyRef: { current: string | null },
  timerRef: { current: number | null },
  start: () => void
): (() => void) | undefined => {
  if (attemptKey && attemptKeyRef.current === attemptKey) return;
  attemptKeyRef.current = attemptKey;
  if (timerRef.current != null) window.clearTimeout(timerRef.current);
  const timer = window.setTimeout(() => {
    timerRef.current = null;
    start();
  }, 0);
  timerRef.current = timer;
  return () => {
    // A stale cleanup must not cancel a replacement viewer's start.
    if (timerRef.current !== timer) return;
    window.clearTimeout(timer);
    timerRef.current = null;
    if (attemptKeyRef.current === attemptKey) attemptKeyRef.current = null;
  };
};

export type WebRtcInputSessionBinding = {
  viewerStateKey: string | null;
  webrtcSessionId: string;
  chatSessionId: string;
  registeredAppTarget?: { registeredDeviceId: string; streamType: 'app'; appId: string; windowId: string };
};

export type WebRtcAudioWarningKind = 'speaker' | 'microphone';

export type UseWebRtcLiveStreamViewerOptions = {
  employeeId?: string | null;
  appId?: string | null;
  appName?: string | null;
  browserInteractionWindowId?: string | null;
  browserTabId?: string | number | null;
  deviceId?: string | null;
  registeredDeviceId?: string | null;
  desktopDisplayId?: number | null;
  captureSpeakerAudio?: boolean;
  viewerMicrophoneEnabled?: boolean;
  onAudioWarning?: (kind: WebRtcAudioWarningKind, message: string | null) => void;
  onViewerMicrophoneCaptureFailed?: () => void;
  webAuthnEnabled?: boolean;
  webAuthnGeneration?: number;
  attachWebAuthnPeer?: (peer: RTCPeerConnection) => () => void;
  restartNonce: number;
  remoteRuntimeAuthReady: boolean;
  sessionId?: string | null;
  setRestartNonce: React.Dispatch<React.SetStateAction<number>>;
  setWebRtcBootstrapping: React.Dispatch<React.SetStateAction<boolean>>;
  setWebRtcConnected: React.Dispatch<React.SetStateAction<boolean>>;
  setWebRtcInputReady: React.Dispatch<React.SetStateAction<boolean>>;
  onInputSessionBinding?: (binding: WebRtcInputSessionBinding | null) => void;
  setDesktopInputControl?: React.Dispatch<React.SetStateAction<RemoteDesktopInputControlUiState>>;
  takeDesktopInputControlRef?: React.MutableRefObject<(() => void) | null>;
  setRemoteCursorOverlay?: React.Dispatch<React.SetStateAction<LocalCursorOverlayState>>;
  onHostDisplayBounds?: (bounds: WebRtcHostCursorMessage['displayBounds']) => void;
  webRtcRemoteStream?: MediaStream | null;
  setWebRtcRemoteStream: React.Dispatch<React.SetStateAction<MediaStream | null>>;
  setWebRtcUnavailableMessage: React.Dispatch<React.SetStateAction<string | null>>;
  shouldUseDedicatedWebRtc: boolean;
  streamId?: string | null;
  streamType: VisualStreamType;
  webRtcConnectTimeoutRef: React.MutableRefObject<number | null>;
  webRtcClientActive: boolean;
  webRtcConnected: boolean;
  webRtcConnectedRef: React.MutableRefObject<boolean>;
  webRtcInputReliableChannelRef: React.MutableRefObject<RemoteDesktopInputTransport | null>;
  webRtcInputVolatileChannelRef: React.MutableRefObject<RemoteDesktopInputTransport | null>;
  webRtcInstanceTokenRef: React.MutableRefObject<number>;
  webRtcPeerRef: React.MutableRefObject<RTCPeerConnection | null>;
  webRtcPollTimerRef: React.MutableRefObject<number | null>;
  webRtcRestartTimerRef: React.MutableRefObject<number | null>;
  webRtcSessionIdRef: React.MutableRefObject<string | null>;
  webRtcSinceRef: React.MutableRefObject<number>;
  webRtcSoftRetryCountRef: React.MutableRefObject<number>;
  webRtcStartingRef: React.MutableRefObject<boolean>;
  webRtcStateKey: string | null;
  webRtcUnavailableMessage: string | null;
  webRtcVideoRef: React.RefObject<HTMLVideoElement | null>;
  windowId?: string | null;
  windowName?: string | null;
};

export const appendScopedEmployeeIdToPath = (path: string, scopedEmployeeId: string): string => {
  if (typeof window === 'undefined') {
    return path;
  }

  const normalizedEmployeeId = scopedEmployeeId.trim();
  if (!normalizedEmployeeId) {
    return path;
  }

  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  if (!pathname.startsWith('/devices/')) {
    return path;
  }

  try {
    const url = new URL(path, 'http://localhost');
    if (!url.searchParams.has('employeeId')) {
      url.searchParams.set('employeeId', normalizedEmployeeId);
    }
    return `${url.pathname}${url.search}`;
  } catch {
    return path;
  }
};

export const getWebRtcViewerStopDelay = (reason: string): number => {
  switch (reason) {
    case 'viewer-disabled':
    case 'viewer-target-cleared':
      return WEBRTC_IDLE_STOP_GRACE_MS;
    default:
      return 0;
  }
};

export const shouldRunWebRtcViewerReconnect = ({
  visibilityState,
  clientActive,
}: {
  visibilityState: DocumentVisibilityState | undefined;
  clientActive?: boolean;
}): boolean => clientActive ?? visibilityState !== 'hidden';

// Browsers may suspend HTMLVideoElement progress and decoded-frame counters in a background tab
// while the underlying WebRTC peer remains healthy. Never let that presentation-level pause feed
// the media-stall watchdog; foregrounding establishes a fresh baseline on the next sample.
export const shouldMonitorWebRtcMediaProgress = (
  visibilityState: DocumentVisibilityState | undefined
): boolean => visibilityState !== 'hidden';

/**
 * The Cloudflare Realtime poll can run every second. Skipping the 30s cooldown
 * when the peer is already gone reconnects web/mobile viewers in a visible loop.
 * Torn-down viewers still recover on the next allowed tick.
 */
export const shouldBypassWebRtcActiveReconnectCooldown = (_state: {
  hasPeer: boolean;
  hasSessionId: boolean;
}): boolean => false;

export const shouldKeepWebRtcViewerActive = ({
  mobileState,
  visibilityState,
}: {
  mobileState: string | undefined;
  visibilityState: DocumentVisibilityState | undefined;
}): boolean => visibilityState !== 'hidden' && mobileState !== 'background';

export const shouldReconnectWebRtcAfterMediaStall = ({
  connectionState,
  mediaTransportStalled: _mediaTransportStalled,
  mediaTrackReadyState,
}: {
  connectionState: RTCPeerConnectionState | null | undefined;
  mediaTransportStalled?: boolean;
  mediaTrackReadyState: MediaStreamTrackState | null | undefined;
}): boolean => connectionState !== 'connected' || mediaTrackReadyState !== 'live';

export const shouldReconnectWebRtcAfterInputChannelLoss = ({
  peerConnectionState,
  reliableChannelState,
  volatileChannelState,
}: {
  peerConnectionState: RTCPeerConnectionState | null | undefined;
  reliableChannelState: RTCDataChannelState | null | undefined;
  volatileChannelState: RTCDataChannelState | null | undefined;
}): boolean =>
  peerConnectionState !== 'closed' &&
  (reliableChannelState !== 'open' || volatileChannelState !== 'open');

export const WEBRTC_CONNECTED_INPUT_STALL_GRACE_MS = 5_000;
export const WEBRTC_INPUT_HOST_SILENCE_GRACE_MS = 6_000;

export const shouldReconnectWebRtcOnForegroundDespiteConnectedVideo = (_input: {
  inputReadyState: RTCDataChannelState | null | undefined;
  hostSilentForMs?: number | null;
}): boolean => false;

export const shouldRebuildWebRtcViewerOnForeground = ({
  brokenViewer,
  disconnectedAfterBackground,
  hasUnavailableState,
  missingViewer,
}: {
  brokenViewer: boolean;
  disconnectedAfterBackground: boolean;
  hasUnavailableState: boolean;
  inputDeadDespiteVideo?: boolean;
  missingViewer: boolean;
}): boolean => missingViewer || brokenViewer || disconnectedAfterBackground || hasUnavailableState;

export const shouldReconnectWebRtcAfterConnectedInputStall = (_input: {
  connected: boolean;
  inputReadyState: RTCDataChannelState | null | undefined;
  connectedForMs: number;
  hostSilentForMs?: number | null;
  graceMs?: number;
  hostSilenceGraceMs?: number;
}): boolean => false;

export const shouldUseCloudflareRealtimeDesktopFanout = ({
  captureSpeakerAudio,
  deviceId,
  streamId,
  streamType,
  viewerMicrophoneEnabled,
}: {
  captureSpeakerAudio: boolean;
  deviceId?: string | null;
  streamId?: string | null;
  streamType: VisualStreamType;
  viewerMicrophoneEnabled: boolean;
}): boolean =>
  isProviderMediaFanoutEnabled() &&
  Boolean(deviceId?.trim() && streamId?.trim()) &&
  streamType === 'desktop' &&
  !captureSpeakerAudio &&
  !viewerMicrophoneEnabled;

export const shouldUseCloudflareRealtimeInputTransport = ({
  controlPlaneEnabled,
}: {
  controlPlaneEnabled: boolean;
}): boolean => isProviderMediaFanoutEnabled() && controlPlaneEnabled;

export const isWebRtcViewerTransportAuthReady = ({
  remoteRuntimeAuthReady,
}: {
  canUseCloudflareRealtimePublicAuth: boolean;
  remoteRuntimeAuthReady: boolean;
}): boolean => remoteRuntimeAuthReady;

export const shouldPrimeRemoteSessionAuth = ({
  isScopedRemoteChat,
  primedSessionId,
  sessionId,
}: {
  isScopedRemoteChat: boolean;
  primedSessionId: string | null;
  sessionId: string;
}): boolean => isScopedRemoteChat && primedSessionId !== sessionId;

export const buildWebRtcViewerTargetKey = ({
  employeeId,
  browserInteractionWindowId,
  browserTabId,
  deviceId,
  registeredDeviceId,
  desktopDisplayId,
  captureSpeakerAudio = true,
  viewerMicrophoneEnabled,
  sessionId,
  shouldUseDedicatedWebRtc,
  streamId,
  streamType,
  windowId,
}: {
  employeeId?: string | null;
  browserInteractionWindowId?: string | null;
  browserTabId?: string | number | null;
  deviceId?: string | null;
  registeredDeviceId?: string | null;
  desktopDisplayId?: number | null;
  captureSpeakerAudio?: boolean;
  viewerMicrophoneEnabled?: boolean;
  sessionId?: string | null;
  shouldUseDedicatedWebRtc: boolean;
  streamId?: string | null;
  streamType: VisualStreamType;
  windowId?: string | null;
}): string | null => {
  if (!shouldUseDedicatedWebRtc || !sessionId || !streamId) {
    return null;
  }

  // Key the viewer to the remote stream and its capture capabilities. Client
  // playback mute is intentionally independent of capture and peer ownership.
  // Browser/window metadata can settle later during bootstrap and must not
  // tear down an in-flight viewer for the same stream.
  void browserInteractionWindowId;
  void browserTabId;
  void windowId;
  return [
    isDeviceScopedRemoteDesktopStream({ deviceId, sessionId, streamType })
      ? ''
      : (employeeId ?? ''),
    deviceId ?? '',
    registeredDeviceId && registeredDeviceId !== deviceId ? registeredDeviceId : '',
    sessionId,
    streamId,
    streamType,
    desktopDisplayId != null ? String(desktopDisplayId) : '',
    captureSpeakerAudio ? 'system-audio:on' : 'system-audio:off',
    viewerMicrophoneEnabled ? 'viewer-mic:on' : 'viewer-mic:off',
  ].join('::');
};

/** Shared media can survive an owner change; its authorized viewer session cannot. */
export const buildWebRtcViewerBindingKey = (
  scope: Parameters<typeof buildWebRtcViewerTargetKey>[0] & { webAuthnEnabled?: boolean; webAuthnGeneration?: number }
): string | null => {
  const targetKey = buildWebRtcViewerTargetKey(scope);
  return targetKey
    ? JSON.stringify([targetKey, scope.employeeId?.trim() || null, scope.webAuthnEnabled === true, scope.webAuthnEnabled ? scope.webAuthnGeneration ?? 0 : 0])
    : null;
};
