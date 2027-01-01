import { RelayDesktopPreview } from './RelayDesktopPreview';
import { appControlInterface, phoneControlInterface } from '@aglit-ai/types/device-control';
import { isFloatingChatViewport } from '../../../constants/responsiveLayout';
import { isHostDesktopStream } from './hostDesktopStream';
import { readDeviceViewLaunchIntent, updateDeviceViewSelection } from '../../../utils/deviceViewLaunchIntent';
import { isElectronDesktopContext, isRemoteBrowserContext } from '../../../config/app-execution-context';
import { recordNativeInputStage } from './nativeInputDiagnostics';
import { nativeBrowserUi as p1_browserTools, nativeComputerUi as p1_desktopTools } from '../../../utils/native-control-ui';
/* eslint-disable max-lines */
import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChatSurfaceVisibleContext, useStreamDocumentVisibility, VmDisplayVisibilityContext,
} from './VmDisplayVisibilityContext';

import {
  type LiveStream,
  RuntimeApiEndpoint,
  type ToolAnnotation,
  type VisualFrame,
  WELL_KNOWN_APP_IDS,
} from '@aglit-ai/types';

import { customerHostConfiguredEmployeeId, isCustomerHostGuestView } from '../../../api/customer-host-transport';
import { isMobileNativeRuntimeView, isPrivateNativeRuntimeView } from '../../../api/private-native-runtime';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { getRemoteRuntime } from '../../../config/remote-runtime';
import { p1_computer_useTools } from '../../../generated/tool-client';
import { readDocumentVisibility, useDocumentVisibility } from '../../../hooks/useDocumentVisibility';

import { useAttachmentStorageKey, useAttachmentStore } from '../../../stores/attachmentStore';
import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { useDesktopSourceDevice } from './useDesktopSourceDevice';
import { DESKTOP_VIDEO_DEMAND, isLocalDesktop, observeChatActivity } from './desktopVideoDemand';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { detectMobileEmbed, hasMobileRemoteRequestAuthMaterial } from '../../../utils/mobileEmbed';
import { reportRemoteDeviceReachable } from '../../../utils/remoteDeviceHealth';
import { isDeviceScopedRemoteDesktopStream } from '../remoteDesktopSessionIds';
import {
  AppControlPickerDialog,
  type AppControlTarget,
  DESKTOP_CONTROL_APP_ID,
} from './AppControlPickerDialog';
import { PREVIEW_FOOTER_HEIGHT } from './LiveStreamWindowFooter';
import { WebRTCLiveStreamPlayer } from './WebRTCLiveStreamPlayer';
import { FullscreenDeviceSelector } from './FullscreenDeviceSelector';
import { registerVoiceDesktop } from '../../../utils/voiceDesktop';
import { StreamCollaborationOverlay, useStreamCollaboration } from './StreamCollaborationOverlay';
import { observeNativeDesktopPreview, useMobilePreviewKey, useNativeDesktopPreviewKey } from './nativeDesktopPreviewFrame';
import { WebRtcLiveStreamHeaderControls } from './WebRtcLiveStreamHeaderControls';
import { useDesktopWebAuthnViewer } from './useDesktopWebAuthnViewer';
import {
  PREVIEW_HEIGHT_BORDERLESS,
  PREVIEW_HEIGHT_SIDE,
  PREVIEW_HEIGHT_SIDE_COMPACT,
  type VisualStreamWindowProps,
} from './live-stream-props';
import {
  type RemoteDesktopInputControlUiState,
  canDispatchRemoteDesktopInput,
} from './remoteDesktopInputControl';
import {
  AssignedStreamDeviceSelector,
  useAssignedStreamDevices,
  useDeviceDesktopEmployeeId,
} from './useAssignedStreamDevices';
import { getVisualStreamType } from './useVisualStreamInteraction';
import {
  type LocalCursorOverlayState,
  useWebRtcLiveStreamInteractions,
} from './useWebRtcLiveStreamInteractions';
import { useWebRtcLiveStreamViewer } from './useWebRtcLiveStreamViewer';
import type {
  WebRtcAudioWarningKind,
  WebRtcInputSessionBinding,
} from './useWebRtcLiveStreamViewerHelpers';
import { useWebRtcViewerState } from './useWebRtcViewerState';
import { selectFilteredVisualFrames } from './visualFrameFilter';
import {
  hasVisualStreamInteractionContext,
  resolveBrowserStreamTarget,
  resolveDesktopDisplayId,
  shouldUseDedicatedWebRtcVisualStream,
} from './visualStreamIdentity';
import { resolveWebRtcSignalingSessionId } from './webRtcLiveStreamSessionScope';
import {
  formatFooterText,
  getLatestAnnotation,
  getVisualFrames,
  isLowLevelInteractionAnnotation,
  isScopedRemoteChat,
} from './webRtcLiveStreamShared';
import {
  claimWebRtcViewerForStream,
  releaseWebRtcViewerForStream,
  subscribeWebRtcViewerAvailability,
} from './webRtcLiveStreamState';

const buildActionFrameMap = (
  visualFrames: ReturnType<typeof getVisualFrames>,
  annotations: ToolAnnotation[] | undefined
): Map<number, ToolAnnotation> => {
  const map = new Map<number, ToolAnnotation>();
  if (visualFrames.length === 0 || !annotations?.length) {
    return map;
  }

  const findClosestFrameIndex = (targetTimestamp: number): number => {
    let low = 0;
    let high = visualFrames.length - 1;

    if (targetTimestamp <= visualFrames[0].timestamp) {
      return 0;
    }
    if (targetTimestamp >= visualFrames[visualFrames.length - 1].timestamp) {
      return visualFrames.length - 1;
    }

    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      if (visualFrames[mid].timestamp === targetTimestamp) {
        return mid;
      }
      if (visualFrames[mid].timestamp < targetTimestamp) {
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    const lower = Math.max(0, high);
    const upper = Math.min(visualFrames.length - 1, low);
    const diffLower = Math.abs(targetTimestamp - visualFrames[lower].timestamp);
    const diffUpper = Math.abs(targetTimestamp - visualFrames[upper].timestamp);
    return diffLower <= diffUpper ? lower : upper;
  };

  annotations.forEach(annotation => {
    const actionTimestamp = annotation.timestamp;
    if (!Number.isFinite(actionTimestamp)) {
      return;
    }
    const closestFrameIndex = findClosestFrameIndex(actionTimestamp);
    const frame = visualFrames[closestFrameIndex];
    if (!frame) {
      return;
    }
    if (Math.abs(actionTimestamp - frame.timestamp) < 10_000) {
      map.set(closestFrameIndex, annotation);
    }
  });

  return map;
};

type DesktopDisplayBounds = { x?: number; y?: number; width: number; height: number };

const normalizeDesktopDisplayBounds = (value: unknown): DesktopDisplayBounds | undefined => {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const width =
    typeof record.width === 'number' && Number.isFinite(record.width) ? record.width : 0;
  const height =
    typeof record.height === 'number' && Number.isFinite(record.height) ? record.height : 0;
  if (width <= 0 || height <= 0) {
    return undefined;
  }
  return {
    ...(typeof record.x === 'number' && Number.isFinite(record.x) ? { x: record.x } : {}),
    ...(typeof record.y === 'number' && Number.isFinite(record.y) ? { y: record.y } : {}),
    width,
    height,
  };
};

export type WebRTCLiveStreamWindowProps = VisualStreamWindowProps;

export const WebRTCLiveStreamWindow = memo(function WebRTCLiveStreamWindow(
  props: WebRTCLiveStreamWindowProps
) {
  const { visible } = useContext(VmDisplayVisibilityContext);
  const surfaceVisible = useContext(ChatSurfaceVisibleContext);
  const documentVisible = useStreamDocumentVisibility();
  return visible && surfaceVisible && documentVisible ? <VisibleWebRTCLiveStreamWindow {...props} /> : null;
});

const VisibleWebRTCLiveStreamWindow = memo(function VisibleWebRTCLiveStreamWindow(
  props: WebRTCLiveStreamWindowProps
) {
  const {
    event,
    allowPreviewWebRtc = false,
    interactionBlocked = false,
    suppressInteractionBlockedNotice = false,
    variant = 'full',
    fitPreviewToContent = false,
    showControls = true,
    showAuditFramesByDefault = false,
    className,
    onChangeStartFrame,
    zIndex,
    compact,
    borderless = false,
    onBack,
    showFooter = true,
    forceWindowChrome = false,
    suppressInternalLandscapeRotation = false,
    suppressStatusOverlay = false,
    onOpenStream,
    allowOpenChatButton = false,
    onOpenChat,
    onOpenComputer,
    onOpenTerminal,
    onToggleFullscreen,
    isFullscreenOverride,
    fullBleed = false,
    showDesktopActionControls = true,
    showAppPickerControl = true,
    showDeviceSelector = true,
    lockStreamTarget = false,
    isDemoComputer = false,
    onAskMillyAboutHiring,
    deviceId: suppliedDeviceId,
    onRetryConnection,
    attachmentSessionId,
    attachmentStorageKey,
    signalingSessionId,
  } = props;
  const {
    streamId,
    sessionId,
    employeeId: suppliedEmployeeId,
    appId,
    appName,
    windowId,
    tabId,
    windowName,
    frames,
    annotations,
    status,
  } = event;
  const { t } = useTypedTranslation();

  const isPreview = variant === 'preview';
  const supportsAudio = !isMobileNativeRuntimeView();
  const [framesVisible, setFramesVisible] = useState(showAuditFramesByDefault);
  const [appControlPickerOpen, setAppControlPickerOpen] = useState(false);
  // Audio playback is opt-in so reopening a stream cannot create feedback.
  const [speakerAudioEnabled, setSpeakerAudioEnabled] = useState(false);
  const [viewerMicrophoneEnabled, setViewerMicrophoneEnabled] = useState(false);
  const [webRtcAudioWarnings, setWebRtcAudioWarnings] = useState<
    Partial<Record<WebRtcAudioWarningKind, string>>
  >({});
  const handleAudioWarning = useCallback((kind: WebRtcAudioWarningKind, message: string | null) => {
    setWebRtcAudioWarnings(previous => ({
      ...previous,
      [kind]: message ?? undefined,
    }));
  }, []);
  const handleViewerMicrophoneCaptureFailed = useCallback(() => {
    setViewerMicrophoneEnabled(false);
  }, []);
  const handleAudioPlaybackBlocked = useCallback(() => {
    setSpeakerAudioEnabled(false);
    // Autoplay denial is a normal browser state. The muted speaker control
    // lets the viewer enable audio with a user gesture.
    handleAudioWarning('speaker', null);
  }, [handleAudioWarning]);
  useEffect(() => {
    setWebRtcAudioWarnings({});
  }, [suppliedDeviceId, sessionId, streamId]);
  const [streamRotationEnabled, setStreamRotationEnabled] = useState(false);
  const [keyboardPanelHost, setKeyboardPanelHost] = useState<HTMLDivElement | null>(null);
  const sideHeight = compact ? PREVIEW_HEIGHT_SIDE_COMPACT : PREVIEW_HEIGHT_SIDE;
  const basePreviewHeight = sideHeight;
  const previewHeight = borderless ? PREVIEW_HEIGHT_BORDERLESS : basePreviewHeight;
  const webRtcSignalingSessionId = resolveWebRtcSignalingSessionId(signalingSessionId, sessionId);
  const containerHeight = previewHeight - 10;
  const previewBodyHeight = borderless ? containerHeight : containerHeight - PREVIEW_FOOTER_HEIGHT;

  const streamType = useMemo(() => getVisualStreamType(appId, event.type), [appId, event.type]);
  const deviceDesktop = isDeviceScopedRemoteDesktopStream({
    deviceId: suppliedDeviceId,
    sessionId: webRtcSignalingSessionId,
    streamType,
  });
  const deviceOwnerEmployeeId = useDeviceDesktopEmployeeId({ deviceId: suppliedDeviceId }) ??
    (isPrivateNativeRuntimeView() ? suppliedEmployeeId : null);
  const assignedDevices = useAssignedStreamDevices({
    enabled: streamType === 'desktop' && (!deviceDesktop || Boolean(deviceOwnerEmployeeId)),
    sessionId: webRtcSignalingSessionId,
    // A device-only session must use the owner resolved for that exact device.
    // During a switch the stream event can still carry the previous employee.
    employeeId: deviceDesktop ? deviceOwnerEmployeeId : suppliedEmployeeId,
    deviceId: suppliedDeviceId,
    initialDeviceId: (!lockStreamTarget ? readDeviceViewLaunchIntent({
      employeeId: suppliedEmployeeId,
      deviceId: suppliedDeviceId,
    }).registeredDeviceId : null) ?? event.registeredDeviceId,
  });
  const employeeId = deviceDesktop
    ? (assignedDevices.ownerEmployeeId ?? deviceOwnerEmployeeId ?? undefined)
    : suppliedEmployeeId;
  const deviceId = suppliedDeviceId ?? assignedDevices.primaryLaptopDeviceId;
  const registeredDeviceId = lockStreamTarget ? (event.registeredDeviceId ?? null) :
    assignedDevices.selectedId && assignedDevices.selectedId !== deviceId
      ? assignedDevices.selectedId
      : null;
  const webrtcStreamId = registeredDeviceId ? `device:${registeredDeviceId}` : streamId;
  const isDeviceScopedDesktop = isDeviceScopedRemoteDesktopStream({
    deviceId,
    sessionId: webRtcSignalingSessionId,
    streamType,
  });
  const mediaScopeKey = JSON.stringify([
    isDeviceScopedDesktop ? null : employeeId,
    webRtcSignalingSessionId,
    deviceId,
    registeredDeviceId ?? deviceId,
  ]);
  // Silent Console desktops can park the peer without keeping audio capture alive.
  // Once requested, retain audio for this target so subsequent mute clicks are local.
  const [speakerCaptureScope, setSpeakerCaptureScope] = useState<string | null>(null);
  const deferSpeakerCapture = isDeviceScopedDesktop && isRemoteBrowserContext() && !registeredDeviceId;
  const usesAssignedDeviceMedia = Boolean(registeredDeviceId && registeredDeviceId !== deviceId);
  const selectedMediaEvent = useMemo(
    () =>
      usesAssignedDeviceMedia && registeredDeviceId !== event.registeredDeviceId
        ? { ...event, frames: [], displayBounds: undefined }
        : event,
    [event, usesAssignedDeviceMedia, registeredDeviceId]
  );
  const selectedPeripheral = Boolean(
    registeredDeviceId && assignedDevices.selected?.kind !== 'laptop'
  );
  const selectedDeviceInterface = selectedPeripheral && assignedDevices.selected
    ? assignedDevices.selected.controlInterface ?? (['ios', 'android'].includes(assignedDevices.selected.platform ?? '')
      ? phoneControlInterface(assignedDevices.selected.platform === 'android' ? 'android' : 'ios',
          assignedDevices.selected.capabilities)
      : appControlInterface(assignedDevices.selected.capabilities))
    : undefined;
  const desktopWebAuthn = useDesktopWebAuthnViewer(JSON.stringify([
    mediaScopeKey, webrtcStreamId, employeeId, streamType, selectedPeripheral,
  ]), streamType === 'desktop' && !registeredDeviceId);
  useEffect(() => {
    setStreamRotationEnabled(false);
  }, [streamId, registeredDeviceId]);
  useEffect(() => {
    if (!isFullscreenOverride) {
      setStreamRotationEnabled(false);
    }
  }, [isFullscreenOverride]);
  const visualFrames = useMemo(() => getVisualFrames(frames), [frames]);
  const frameToActionMap = useMemo(
    () => buildActionFrameMap(visualFrames, annotations),
    [visualFrames, annotations]
  );
  const auditFrames = useMemo(
    () =>
      frameToActionMap.size > 0
        ? selectFilteredVisualFrames(visualFrames, frameToActionMap, annotations, false)
        : [],
    [annotations, visualFrames, frameToActionMap]
  );
  const timelineFrames = useMemo(
    () =>
      showAuditFramesByDefault
        ? selectFilteredVisualFrames(visualFrames, frameToActionMap, annotations, false)
        : auditFrames,
    [annotations, auditFrames, frameToActionMap, showAuditFramesByDefault, visualFrames]
  );
  const currentFrame = visualFrames[visualFrames.length - 1] ?? null;
  const [liveDesktopDisplayBounds, setLiveDesktopDisplayBounds] =
    useState<DesktopDisplayBounds | null>(null);
  useEffect(() => {
    setLiveDesktopDisplayBounds(null);
  }, [sessionId, streamId]);
  const handleHostDisplayBounds = useCallback((value: unknown) => {
    const next = normalizeDesktopDisplayBounds(value);
    if (!next) {
      return;
    }
    setLiveDesktopDisplayBounds(previous =>
      previous?.x === next.x &&
      previous?.y === next.y &&
      previous?.width === next.width &&
      previous?.height === next.height
        ? previous
        : next
    );
  }, []);
  const desktopMetadataFrame = useMemo<VisualFrame | null>(() => {
    if (streamType !== 'desktop' || currentFrame) {
      return null;
    }
    const displayBounds = normalizeDesktopDisplayBounds(
      (event as LiveStream & { displayBounds?: unknown }).displayBounds
    );
    if (!displayBounds) {
      return null;
    }
    return {
      type: 'visual',
      path: '',
      timestamp: event.updatedAt ?? event.timestamp ?? Date.now(),
      viewportWidth: displayBounds.width,
      viewportHeight: displayBounds.height,
      captureWidth: displayBounds.width,
      captureHeight: displayBounds.height,
      displayBounds,
      devicePixelRatio: 1,
    };
  }, [currentFrame, event, streamType]);
  const currentInteractionFrame = useMemo<VisualFrame | null>(() => {
    const base = currentFrame ?? desktopMetadataFrame;
    if (streamType !== 'desktop' || !liveDesktopDisplayBounds) {
      return base;
    }
    return {
      ...(base ?? {
        type: 'visual',
        path: '',
        timestamp: Date.now(),
        devicePixelRatio: 1,
      }),
      viewportWidth: liveDesktopDisplayBounds.width,
      viewportHeight: liveDesktopDisplayBounds.height,
      displayBounds: liveDesktopDisplayBounds,
    };
  }, [currentFrame, desktopMetadataFrame, liveDesktopDisplayBounds, streamType]);
  const latestAnnotation = useMemo(() => getLatestAnnotation(annotations), [annotations]);
  const filteredLatestAnnotation = useMemo(() => {
    if (!isScopedRemoteChat() || !isLowLevelInteractionAnnotation(latestAnnotation)) {
      return latestAnnotation;
    }
    return null;
  }, [latestAnnotation]);
  const footerText = useMemo(
    () => formatFooterText(filteredLatestAnnotation),
    [filteredLatestAnnotation]
  );
  const normalizedStreamStatus = typeof status === 'string' ? status.trim().toLowerCase() : '';
  const isDeadStreamStatus =
    normalizedStreamStatus === 'ended' ||
    normalizedStreamStatus === 'stopped' ||
    normalizedStreamStatus === 'completed' ||
    normalizedStreamStatus === 'error';
  const shouldUseDedicatedWebRtc = shouldUseDedicatedWebRtcVisualStream({
    appId,
    allowPreviewWebRtc,
    variant,
    status,
    sessionId,
    streamId,
    streamType,
    windowId,
    latestActivityTimestamp: currentFrame?.timestamp ?? event.updatedAt ?? event.timestamp ?? null,
  });
  const shouldReconnectScopedRemoteDesktop =
    isScopedRemoteChat() &&
    (streamType === 'desktop' || streamType === 'app' || streamType === 'browser') &&
    Boolean(sessionId) &&
    Boolean(streamId);
  const remoteRuntimeState = getRemoteRuntime();
  const canAttachDedicatedWebRtcViewer =
    remoteRuntimeState.enabled || isPrivateNativeRuntimeView() || isElectronDesktopContext() || shouldReconnectScopedRemoteDesktop;
  const desktopTarget = streamType === 'desktop' && !usesAssignedDeviceMedia;
  const sourceDevice = useDesktopSourceDevice(
    desktopTarget && isScopedRemoteChat() && !isPrivateNativeRuntimeView() && !isElectronDesktopContext()
  );
  const [isNativePlayerFullscreen, setIsNativePlayerFullscreen] = useState(false);
  const isDeviceExpanded = Boolean(isFullscreenOverride) || isNativePlayerFullscreen;
  const selfView = desktopTarget && isLocalDesktop(sourceDevice, deviceId);
  const shouldAttachDedicatedWebRtc =
    !selfView &&
    canAttachDedicatedWebRtcViewer &&
    shouldUseDedicatedWebRtc &&
    (!isDeadStreamStatus || shouldReconnectScopedRemoteDesktop);
  const remoteScopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  useRemoteScopeStore(state => state.authReady);
  const remoteCacheEpoch = useRemoteScopeStore(state => state.cacheEpoch);
  const remoteAccountEmail = useRemoteScopeStore(state => state.activeContext?.authenticatedEmail);
  const expectedMobileRemoteDeviceId = deviceId?.trim() || remoteScopeDeviceId?.trim() || null;
  const remoteRuntimeAuthReady =
    isPrivateNativeRuntimeView() ||
    !remoteRuntimeState.enabled ||
    remoteRuntimeState.authReady ||
    (detectMobileEmbed() && hasMobileRemoteRequestAuthMaterial(expectedMobileRemoteDeviceId));
  const { browserTabId, browserInteractionWindowId } = useMemo(
    () =>
      resolveBrowserStreamTarget({
        appId,
        streamId,
        windowId,
        tabId,
        streamType,
      }),
    [appId, streamId, streamType, windowId, tabId]
  );
  const desktopDisplayId = useMemo(
    () =>
      resolveDesktopDisplayId({
        streamId,
        streamType,
        windowId,
      }),
    [streamId, streamType, windowId]
  );
  const hasInteractionContext = useMemo(
    () =>
      hasVisualStreamInteractionContext({
        sessionId,
        employeeId,
        streamType,
        appId,
        browserInteractionWindowId,
        browserTabId,
      }),
    [employeeId, appId, browserInteractionWindowId, browserTabId, sessionId, streamType]
  );

  const canToggleFramesVisible =
    !isPreview && timelineFrames.length > 1 && typeof onChangeStartFrame === 'function';
  const showTimeline = canToggleFramesVisible && framesVisible;

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const debugState = {
      component: 'WebRTCLiveStreamWindow',
      sessionId: sessionId ?? null,
      streamId: streamId ?? null,
      desktopDisplayId: desktopDisplayId ?? null,
      appId: appId ?? null,
      streamType,
      status,
      allowPreviewWebRtc,
      shouldUseDedicatedWebRtc,
      canAttachDedicatedWebRtcViewer,
      shouldAttachDedicatedWebRtc,
      isDeadStreamStatus,
      shouldReconnectScopedRemoteDesktop,
      visualFrameCount: visualFrames.length,
      auditFrameCount: auditFrames.length,
      actionAnnotationCount: frameToActionMap.size,
    };
    const nextDebugState = {
      ...((window as any).__aglitRemoteDesktopWebRtcDebugState ?? {}),
      window: debugState,
    };
    (window as any).__aglitRemoteDesktopWebRtcDebugState = nextDebugState;
    (window as any).__AGLIT_REMOTE_DESKTOP_WEBRTC_DEBUG__ = nextDebugState;
    const nodeId = 'aglit-remote-desktop-viewer-debug';
    let node = document.getElementById(nodeId) as HTMLScriptElement | null;
    if (!node) {
      node = document.createElement('script');
      node.id = nodeId;
      node.type = 'application/json';
      document.body.appendChild(node);
    }
    node.textContent = JSON.stringify(debugState);
    if ((window as any).__AGLIT_DEBUG_WEBRTC__ === true) {
      console.log('[WebRTCLiveStreamWindow] Dedicated viewer state', debugState);
    }
  }, [
    appId,
    allowPreviewWebRtc,
    desktopDisplayId,
    isDeadStreamStatus,
    canAttachDedicatedWebRtcViewer,
    shouldReconnectScopedRemoteDesktop,
    sessionId,
    shouldAttachDedicatedWebRtc,
    shouldUseDedicatedWebRtc,
    status,
    streamId,
    streamType,
    auditFrames.length,
    frameToActionMap.size,
    visualFrames.length,
  ]);
  const {
    desktopControlTakenOver,
    reconnectAfterDesktopControlTakeover,
    takeDesktopControlOnConnectRef,
    restartNonce,
    setRestartNonce,
    setWebRtcBootstrapping,
    setWebRtcConnected,
    setWebRtcRemoteStream,
    setWebRtcUnavailableMessage,
    webRtcBootstrapping,
    webRtcClientActive,
    webRtcConnectTimeoutRef,
    webRtcConnected,
    webRtcConnectedRef,
    webRtcInputReliableChannelRef,
    webRtcInputVolatileChannelRef,
    webRtcInstanceTokenRef,
    webRtcPeerRef,
    webRtcPollTimerRef,
    webRtcRemoteStream,
    webRtcRestartTimerRef,
    webRtcSessionId,
    webRtcSessionIdRef,
    webRtcSinceRef,
    webRtcSoftRetryCountRef,
    webRtcStartingRef,
    webRtcStateKey,
    webRtcUnavailableMessage,
    webRtcVideoRef,
  } = useWebRtcViewerState({
    registeredDeviceId,
    sessionId,
    streamId: webrtcStreamId,
  });
  const [remoteCursorOverlay, setRemoteCursorOverlay] = useState<LocalCursorOverlayState>({
    visible: false,
    x: 0,
    y: 0,
    pressed: false,
    pulseKey: 0,
    cursorShape: 'default',
    source: 'host',
  });
  const webRtcViewerOwnerTokenRef = useRef(Symbol('WebRTC live stream viewer'));
  const documentVisible = useDocumentVisibility();
  const automaticRepairAttemptRef = useRef(0);
  const retryScopeRef = useRef(mediaScopeKey);
  retryScopeRef.current = mediaScopeKey;
  const retryInFlightRef = useRef<string | null>(null);
  useEffect(() => {
    automaticRepairAttemptRef.current = 0;
  }, [documentVisible, mediaScopeKey]);
  const [webRtcViewerClaimed, setWebRtcViewerClaimed] = useState(false);
  const [webRtcInputReady, setWebRtcInputReady] = useState(false);
  const [webRtcInputSessionBinding, setWebRtcInputSessionBinding] =
    useState<WebRtcInputSessionBinding | null>(null);
  const watchOnly = webRtcInputSessionBinding && webRtcInputSessionBinding.viewerStateKey === webRtcStateKey &&
    webRtcInputSessionBinding.webrtcSessionId === webRtcSessionIdRef.current &&
    webRtcInputSessionBinding.webrtcSessionId.startsWith('rdw-watch-');
  // Keep admission scoped to this mounted viewer across ICE retries. Stopping
  // the peer clears its input binding, so the preview needs its own scope.
  const previewScope = deviceId && remoteAccountEmail && remoteRuntimeAuthReady &&
    streamType === 'desktop' && !registeredDeviceId && !selectedPeripheral &&
    !isPreview && (desktopDisplayId ?? 1) === 1 && !isCustomerHostGuestView()
    ? JSON.stringify([remoteCacheEpoch, remoteAccountEmail, deviceId, mediaScopeKey, webRtcStateKey])
    : null;
  const [admittedPreview, setAdmittedPreview] = useState<string | null>(null);
  const bindViewer = useCallback((binding: WebRtcInputSessionBinding | null) => {
    setWebRtcInputSessionBinding(binding);
    if (binding) {
      setAdmittedPreview(binding.viewerStateKey === webRtcStateKey &&
        binding.webrtcSessionId.startsWith('rdw-watch-') ? previewScope : null);
    }
  }, [previewScope, webRtcStateKey]);
  useEffect(() => {
    setAdmittedPreview(scope => scope === previewScope ? scope : null);
  }, [previewScope]);
  const [relayScope, setRelayScope] = useState<string | null>(null);
  useEffect(() => {
    if (!previewScope || admittedPreview !== previewScope || webRtcConnected) {
      setRelayScope(null);
      return;
    }
    const timer = window.setTimeout(() => setRelayScope(previewScope), 9000);
    return () => window.clearTimeout(timer);
  }, [admittedPreview, previewScope, webRtcConnected]);
  const relayPreview = Boolean(previewScope && relayScope === previewScope && admittedPreview === previewScope && !webRtcConnected);
  // Native presentation IDs are not the server-owned chat lease used for input.
  // A changed target or peer must wait for its own resolved binding.
  const inputSessionId =
    webRtcInputSessionBinding?.viewerStateKey === webRtcStateKey &&
    webRtcInputSessionBinding?.webrtcSessionId === webRtcSessionId &&
    webRtcInputSessionBinding?.webrtcSessionId === webRtcSessionIdRef.current
      ? webRtcInputSessionBinding.chatSessionId
      : isPrivateNativeRuntimeView()
        ? null
        : sessionId;
  const registeredAppInputTarget =
    webRtcInputSessionBinding?.viewerStateKey === webRtcStateKey &&
    webRtcInputSessionBinding.webrtcSessionId === webRtcSessionId &&
    webRtcInputSessionBinding.webrtcSessionId === webRtcSessionIdRef.current &&
    webRtcInputSessionBinding.registeredAppTarget?.registeredDeviceId === registeredDeviceId
      ? webRtcInputSessionBinding.registeredAppTarget : undefined;
  // Native default desktop signaling intentionally omits a device selector.
  // Its admitted original guest uses this same presentation selector in cards.
  const nativeOriginalAgent = streamType === 'desktop' && inputSessionId && webRtcConnected && webRtcRemoteStream &&
    !registeredDeviceId && !deviceId && isCustomerHostGuestView()
    ? customerHostConfiguredEmployeeId() : null;
  const nativePreviewDeviceId = registeredDeviceId ?? deviceId ??
    (nativeOriginalAgent ? `agent:${nativeOriginalAgent}` : null);
  const mobilePreviewKey = useMobilePreviewKey(deviceId, registeredDeviceId);
  const nativeDesktopPreviewKey = useNativeDesktopPreviewKey(nativePreviewDeviceId) ?? mobilePreviewKey;
  useEffect(() => {
    observeNativeDesktopPreview('publisher', nativeDesktopPreviewKey, {
      device: !nativePreviewDeviceId ? 'missing' : nativePreviewDeviceId.startsWith('agent:') ? 'presentation' : 'device',
      binding: streamType === 'desktop' && Boolean(inputSessionId && webRtcConnected && webRtcRemoteStream),
    });
  }, [nativeDesktopPreviewKey, nativePreviewDeviceId, streamType, inputSessionId, webRtcConnected, webRtcRemoteStream]);

  const toggleDesktopFullscreen = useCallback(() => {
    if (isNativePlayerFullscreen && document.fullscreenElement) {
      void document.exitFullscreen().catch(error => {
        console.warn('[WebRTCLiveStreamWindow] Could not exit browser fullscreen', error);
      });
      if (!isFullscreenOverride) return;
    }
    onToggleFullscreen?.();
  }, [isNativePlayerFullscreen, isFullscreenOverride, onToggleFullscreen]);
  useEffect(() => {
    if (isPreview || !isDeviceExpanded || streamType !== 'desktop') return;
    let exitKeyPressed = false;
    const handleExitShortcut = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.type === 'keydown' && !event.repeat) {
        exitKeyPressed = event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey;
      }
      if (!exitKeyPressed) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === 'keyup') {
        exitKeyPressed = false;
        toggleDesktopFullscreen();
      }
    };
    window.addEventListener('keydown', handleExitShortcut, true);
    window.addEventListener('keyup', handleExitShortcut, true);
    return () => {
      window.removeEventListener('keydown', handleExitShortcut, true);
      window.removeEventListener('keyup', handleExitShortcut, true);
    };
  }, [isDeviceExpanded, isPreview, streamType, toggleDesktopFullscreen]);
  const [embeddedDesktopInputAvailable, setEmbeddedDesktopInputAvailable] = useState(false);
  useEffect(() => {
    const update = () => setEmbeddedDesktopInputAvailable(
      isFloatingChatViewport(window) || (!selectedPeripheral && detectMobileEmbed()),
    );
    update();
    window.addEventListener('resize', update);
    window.addEventListener('aglitMobileBridgeReady', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('aglitMobileBridgeReady', update);
    };
  }, [selectedPeripheral]);
  const canUseEmbeddedDesktopInput = streamType === 'desktop' && !isPreview && embeddedDesktopInputAvailable;
  const canUseInputSurface = isDeviceExpanded || canUseEmbeddedDesktopInput;
  const [desktopInputControl, setDesktopInputControl] = useState<RemoteDesktopInputControlUiState>({
    connectedEmails: [],
    hasControl: false,
    ownerEmail: null,
  });
  const takeDesktopInputControlRef = useRef<(() => void) | null>(null);
  const collaboration = useStreamCollaboration(webRtcInputReliableChannelRef.current, webRtcConnected, setDesktopInputControl);
  const voiceChannel = webRtcInputReliableChannelRef.current;
  useEffect(() => {
    if (streamType !== 'desktop' || !webRtcConnected || !collaboration.state?.roomVoice ||
        !voiceChannel || !('addEventListener' in voiceChannel) || !webRtcRemoteStream ||
        !employeeId || !inputSessionId || inputSessionId.startsWith('stream-only-')) return;
    return registerVoiceDesktop({
      employeeId, sessionId: inputSessionId, deviceId,
      channel: voiceChannel as RTCDataChannel, stream: webRtcRemoteStream,
    });
  }, [streamType, webRtcConnected, collaboration.state?.roomVoice, collaboration.state?.selfId,
    voiceChannel, webRtcRemoteStream, employeeId, inputSessionId, deviceId]);
  const collaborationConnected = Boolean(collaboration.state);
  const sendCollaborationPacket = collaboration.send;
  useEffect(() => {
    // Reconnect after a takeover on the direct host path takes control back once the room answers.
    if (!collaborationConnected || !takeDesktopControlOnConnectRef.current) return;
    takeDesktopControlOnConnectRef.current = false;
    sendCollaborationPacket({ type: 'takeControl' });
  }, [collaborationConnected, sendCollaborationPacket, takeDesktopControlOnConnectRef]);
  const desktopControlTakenOverMessage = desktopControlTakenOver
    ? `Someone else took control${
        desktopControlTakenOver.takenByEmail ? ` (${desktopControlTakenOver.takenByEmail})` : ''
      }. Reconnect to take it back.`
    : null;
  const handleToggleSpeakerAudio = useCallback(() => {
    const nextValue = !speakerAudioEnabled;
    if (nextValue && deferSpeakerCapture) setSpeakerCaptureScope(mediaScopeKey);
    setWebRtcAudioWarnings(previous => ({ ...previous, speaker: undefined }));
    const video = webRtcVideoRef.current;
    if (video) {
      video.muted = !nextValue;
      video.defaultMuted = !nextValue;
      video.volume = nextValue ? 1 : 0;
    }
    if (nextValue && video) {
      // Unlock audible playback while this click still has browser activation.
      try {
        void video.play().catch(error => {
          if (!video.muted && error instanceof Error && error.name === 'NotAllowedError') {
            handleAudioPlaybackBlocked();
          }
        });
      } catch {
        handleAudioPlaybackBlocked();
      }
    }
    setSpeakerAudioEnabled(nextValue);
  }, [deferSpeakerCapture, handleAudioPlaybackBlocked, mediaScopeKey, speakerAudioEnabled, webRtcVideoRef]);
  const handleToggleViewerMicrophone = useCallback(() => {
    handleAudioWarning('microphone', null);
    setViewerMicrophoneEnabled(value => !value);
  }, [handleAudioWarning]);
  // A viewer booted by Take control is inactive but keeps its claim, so the window stays
  // mounted to show the takeover notice and its Reconnect action.
  const webRtcViewerClaimActive = webRtcClientActive || desktopControlTakenOver !== null;
  useEffect(() => {
    if (!webRtcViewerClaimActive || !shouldAttachDedicatedWebRtc || !webRtcStateKey) {
      setWebRtcViewerClaimed(false);
      return;
    }

    const ownerToken = webRtcViewerOwnerTokenRef.current;
    let disposed = false;
    let reportedWaiting = false;
    const claimViewer = () => {
      if (disposed) {
        return;
      }
      const claimed = claimWebRtcViewerForStream(webRtcStateKey, ownerToken);
      setWebRtcViewerClaimed(claimed);
      if (!claimed && !reportedWaiting) {
        reportedWaiting = true;
        console.info('[WebRTCLiveStreamWindow] Waiting for existing viewer handoff', {
          sessionId,
          streamId,
          webRtcStateKey,
        });
      }
    };

    // Subscribe before the first claim so an overlapping minimized/fullscreen handoff cannot
    // release ownership in the gap between a failed claim and listener registration.
    const unsubscribe = subscribeWebRtcViewerAvailability(webRtcStateKey, claimViewer);
    claimViewer();

    return () => {
      disposed = true;
      unsubscribe();
      releaseWebRtcViewerForStream(webRtcStateKey, ownerToken);
    };
  }, [sessionId, shouldAttachDedicatedWebRtc, streamId, webRtcStateKey, webRtcViewerClaimActive]);
  const shouldAttachOwnedDedicatedWebRtc = shouldAttachDedicatedWebRtc && webRtcViewerClaimed;
  const textInputSupported = !registeredDeviceId ||
    assignedDevices.selected?.capabilities.includes('text_input') === true;
  const pointerInputSupported = !registeredDeviceId ||
    assignedDevices.selected?.capabilities.includes('pointer_input') === true;
  const canDispatchDesktopInput = collaboration.state ? desktopInputControl.hasControl : canDispatchRemoteDesktopInput({
    streamType,
    control: desktopInputControl,
    isRegisteredPeripheral: selectedPeripheral,
  });
  const isRtcInteractive =
    !watchOnly &&
    shouldAttachOwnedDedicatedWebRtc &&
    (!deviceDesktop || Boolean(employeeId)) &&
    !interactionBlocked &&
    canUseInputSurface &&
    hasInteractionContext &&
    webRtcConnected &&
    (!registeredDeviceId || assignedDevices.selected?.capabilities.some(capability =>
      ['pointer_input', 'text_input', 'hardware_buttons'].includes(capability)) === true) &&
    canDispatchDesktopInput;
  const canProxyPointerInput = isRtcInteractive && pointerInputSupported && !appControlPickerOpen && !collaboration.drawing;
  useEffect(() => {
    recordNativeInputStage('surface', {
      interactive: isRtcInteractive, control: canDispatchDesktopInput,
      bound: Boolean(inputSessionId), connected: webRtcConnected,
      reliable: webRtcInputReliableChannelRef.current?.readyState === 'open',
    });
  }, [isRtcInteractive, canDispatchDesktopInput, inputSessionId, webRtcConnected, webRtcInputReady]);

  // Viewer input time, so stream quality warnings judge activity by real input.
  const lastViewerInputAtRef = useRef(0);
  const {
    handleClick,
    handleContextMenu,
    handleDoubleClick,
    handleFileDrop,
    handleFixedKey,
    handleDeviceButton,
    handleKeyboardCaptureInput,
    handleKeyDown,
    handleNativeKeyboardKeyDown,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handlePointerDown,
    handlePointerEnter,
    handlePointerLeave,
    handleLostPointerCapture,
    handlePointerMove,
    handlePointerCancel,
    handlePointerUp,
    handlePlatformShortcut,
    handleRemoteControlCopyShortcut,
    handleRemoteCopyShortcut,
    handleRemotePasteShortcut,
    handleReturnKeySubmit,
    handleSearchShortcut,
    handleTouchCancel,
    handleTouchEnd,
    handleTouchMove,
    handleTouchStart,
    handleTypeSubmit,
    handlePasswordSubmit,
    notifyDeviceInputWarning,
    handleVideoLoadedMetadata,
    handleWheel,
    interactiveContainerRef,
    keyboardCaptureInputRef,
    keyPanelRows,
    localCursorOverlay,
    modifierPanelRows,
    pendingModifier,
    panOffset,
    pointerMode,
    setPointerMode,
    setShowTypePanel,
    setTypeInput,
    showTypePanel,
    typeInput,
    typeInputRef,
    zoom,
  } = useWebRtcLiveStreamInteractions({
    lastViewerInputAtRef,
    registeredDeviceId,
    supportedInputs: selectedDeviceInterface?.inputs,
    employeeId,
    appId: registeredAppInputTarget?.appId ?? appId,
    browserInteractionWindowId: registeredAppInputTarget?.windowId ?? browserInteractionWindowId,
    browserTabId,
    currentFrame: usesAssignedDeviceMedia ? null : currentInteractionFrame,
    desktopDisplayId: usesAssignedDeviceMedia ? null : desktopDisplayId,
    deviceId,
    hasInteractionContext,
    isPreview,
    // Media readiness makes the surface interactive. The input handshake only
    // selects DataChannel vs authenticated HTTP fallback; it must not disable input.
    isInteractive: isRtcInteractive && Boolean(inputSessionId),
    remotePlatform: event.desktopPlatform ?? null,
    sessionId: inputSessionId,
    streamId: webrtcStreamId,
    // Every input packet must bind to the live peer lease, including the
    // primary desktop. The chat session identifies the conversation only.
    webrtcSessionId: webRtcSessionId ?? webRtcSessionIdRef.current,
    streamType: registeredAppInputTarget?.streamType ?? streamType,
    webRtcInputReliableChannelRef,
    webRtcInputVolatileChannelRef,
    webRtcInputReady,
    webRtcVideoRef,
  });

  useEffect(() => {
    if (!desktopTarget || !webRtcConnected || !webRtcInputReady || !voiceChannel) return;
    return observeChatActivity(reduced => {
      if (voiceChannel.readyState !== 'open') return;
      try { voiceChannel.send(JSON.stringify({ type: DESKTOP_VIDEO_DEMAND, reduced })); }
      catch { /* A replacement peer starts with the interactive profile. */ }
    }, interactiveContainerRef);
  }, [desktopTarget, interactiveContainerRef, voiceChannel, webRtcConnected, webRtcInputReady]);

  useEffect(() => {
    if (isDeviceExpanded) return;
    setShowTypePanel(false);
    setAppControlPickerOpen(false);
    setViewerMicrophoneEnabled(false);
    setSpeakerAudioEnabled(false);
  }, [isDeviceExpanded, setShowTypePanel]);

  const defaultAttachmentStorageKey = useAttachmentStorageKey(attachmentSessionId ?? sessionId ?? '', deviceId);
  const storageKey = attachmentStorageKey ?? defaultAttachmentStorageKey;
  const addPendingAttachments = useAttachmentStore(state => state.addPendingAttachments);

  const handleDropFilesForStream = useCallback(
    (files: File[], clientX: number, clientY: number) => {
      const normalizedAttachmentSessionId =
        typeof attachmentSessionId === 'string' && attachmentSessionId.trim().length > 0
          ? attachmentSessionId.trim()
          : null;

      if (normalizedAttachmentSessionId && files.length > 0) {
        const pendingAttachments = files.map(f => ({
          file: f,
          previewUrl: URL.createObjectURL(f),
          name: f.name,
          mimeType: f.type || 'application/octet-stream',
          size: f.size || 0,
          source: 'webrtc-live-stream-drop',
          windowName: (event as any)?.title || (event as any)?.appName || undefined,
        }));
        addPendingAttachments(storageKey, pendingAttachments as any);
      }

      // Deliver the file(s) to the remote device too, so drops both attach to chat
      // and land in ~/Desktop/Aglit-Transfers on the guest as focused app input.
      if (handleFileDrop) {
        void handleFileDrop(files, clientX, clientY);
      }
    },
    [addPendingAttachments, attachmentSessionId, storageKey, event, handleFileDrop]
  );

  const formatTimestamp = useCallback((ts: number) => {
    const date = new Date(ts);
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');
    const ms = String(date.getMilliseconds()).padStart(3, '0')[0];
    return `${hours}:${minutes}:${seconds}.${ms}`;
  }, []);

  const { connectionDetails, showNetworkHelp } = useWebRtcLiveStreamViewer({
    lastViewerInputAtRef,
    registeredDeviceId,
    employeeId,
    appId,
    appName,
    browserInteractionWindowId,
    browserTabId,
    deviceId,
    desktopDisplayId,
    captureSpeakerAudio: !selectedPeripheral && supportsAudio && (!deferSpeakerCapture || speakerCaptureScope === mediaScopeKey),
    viewerMicrophoneEnabled: selectedPeripheral || !supportsAudio ? false : viewerMicrophoneEnabled,
    onAudioWarning: handleAudioWarning,
    onDeviceInputWarning: notifyDeviceInputWarning,
    onViewerMicrophoneCaptureFailed: handleViewerMicrophoneCaptureFailed,
    webAuthnEnabled: streamType === 'desktop' && !registeredDeviceId && desktopWebAuthn.enabled,
    webAuthnGeneration: desktopWebAuthn.generation,
    attachWebAuthnPeer: desktopWebAuthn.attachPeer,
    restartNonce,
    remoteRuntimeAuthReady,
    sessionId: webRtcSignalingSessionId,
    setRestartNonce,
    setWebRtcBootstrapping,
    setWebRtcConnected,
    setWebRtcInputReady,
    onInputSessionBinding: bindViewer,
    setDesktopInputControl,
    takeDesktopInputControlRef,
    desktopControlTakenOver: desktopControlTakenOver !== null,
    onHostDisplayBounds: handleHostDisplayBounds,
    cursorSurfaceRef: interactiveContainerRef,
    setRemoteCursorOverlay,
    setWebRtcRemoteStream,
    setWebRtcUnavailableMessage,
    shouldUseDedicatedWebRtc:
      !relayPreview && shouldAttachOwnedDedicatedWebRtc && (!deviceDesktop || Boolean(employeeId)) &&
      (!registeredDeviceId || Boolean(deviceId)),
    streamId: webrtcStreamId,
    streamType,
    webRtcConnectTimeoutRef,
    webRtcClientActive,
    webRtcConnected,
    webRtcConnectedRef,
    webRtcInputReliableChannelRef,
    webRtcInputVolatileChannelRef,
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
  });

  const handleRenderableWebRtcVideo = useCallback(() => {
    automaticRepairAttemptRef.current = 0;
    props.onPreviewFrameReady?.();
    if (!shouldAttachOwnedDedicatedWebRtc) {
      return;
    }
    reportRemoteDeviceReachable({
      deviceId: deviceId?.trim() || null,
      source: 'desktop-video',
    });
    if (webRtcConnectTimeoutRef.current != null) {
      window.clearTimeout(webRtcConnectTimeoutRef.current);
      webRtcConnectTimeoutRef.current = null;
    }
    webRtcStartingRef.current = false;
    if (!webRtcConnectedRef.current) {
      webRtcConnectedRef.current = true;
      setWebRtcConnected(true);
    }
    setWebRtcBootstrapping(false);
    setWebRtcUnavailableMessage(null);
  }, [
    props.onPreviewFrameReady,
    setWebRtcBootstrapping,
    setWebRtcConnected,
    setWebRtcUnavailableMessage,
    shouldAttachOwnedDedicatedWebRtc,
    deviceId,
    webRtcConnectTimeoutRef,
    webRtcConnectedRef,
    webRtcStartingRef,
  ]);

  const handleRetryWebRtcConnection = useCallback(async () => {
    if (retryInFlightRef.current === mediaScopeKey) return;
    retryInFlightRef.current = mediaScopeKey;
    setWebRtcUnavailableMessage(null);
    setWebRtcBootstrapping(true);
    try {
      if (!isDeviceScopedDesktop && isScopedRemoteChat() && webRtcSignalingSessionId) {
        const auth = await getRuntimeAPI().checkAuth(
          webRtcSignalingSessionId,
          { signal: AbortSignal.timeout(12_000) }
        );
        if (auth.authenticated === false) {
          const authMessage =
            'message' in auth && typeof auth.message === 'string' ? auth.message : null;
          throw new Error(authMessage || 'The selected device session could not be refreshed.');
        }
      }
      if (retryScopeRef.current !== mediaScopeKey) return;
      await onRetryConnection?.();
      if (retryScopeRef.current === mediaScopeKey) {
        setRestartNonce(value => value + 1);
      }
    } catch (error) {
      if (retryScopeRef.current !== mediaScopeKey) return;
      setWebRtcBootstrapping(false);
      setWebRtcUnavailableMessage(
        error instanceof Error ? error.message : 'Unable to refresh the selected stream session.'
      );
    } finally {
      if (retryInFlightRef.current === mediaScopeKey) {
        retryInFlightRef.current = null;
      }
    }
  }, [
    isDeviceScopedDesktop,
    mediaScopeKey,
    onRetryConnection,
    setRestartNonce,
    setWebRtcBootstrapping,
    setWebRtcUnavailableMessage,
    webRtcSignalingSessionId,
  ]);

  useEffect(() => {
    if (
      !documentVisible ||
      !shouldAttachOwnedDedicatedWebRtc ||
      !webRtcClientActive ||
      !webRtcUnavailableMessage ||
      webRtcConnected ||
      webRtcBootstrapping ||
      automaticRepairAttemptRef.current >= 2
    ) {
      return;
    }
    const delayMs = 1_000 * 2 ** automaticRepairAttemptRef.current;
    const timer = window.setTimeout(() => {
      if (!readDocumentVisibility()) return;
      automaticRepairAttemptRef.current += 1;
      void handleRetryWebRtcConnection();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [
    documentVisible,
    handleRetryWebRtcConnection,
    shouldAttachOwnedDedicatedWebRtc,
    webRtcBootstrapping,
    webRtcClientActive,
    webRtcConnected,
    webRtcUnavailableMessage,
  ]);

  const pendingModifierLabel = useMemo(() => {
    if (!pendingModifier) return null;
    return keyPanelRows.find(item => item.key === pendingModifier)?.label ?? pendingModifier;
  }, [keyPanelRows, pendingModifier]);
  const sendPreviewLabel = useMemo(() => {
    if (!pendingModifierLabel) return t('common.action.send');
    return t('liveStream.visualWindow.sendWithModifier', {
      modifier: pendingModifierLabel,
      text: typeInput || '...',
    });
  }, [pendingModifierLabel, t, typeInput]);
  const publishSelectedControlStream = useCallback(
    (stream: LiveStream) => {
      if (!sessionId || !employeeId) {
        return;
      }
      useLiveStreamStore.getState().updateStream(sessionId, stream, employeeId);
      onOpenStream?.(sessionId, stream.streamId, 'app_control_picker_direct_webrtc');
      window.setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent(`aglit-session-event-${sessionId}`, {
            detail: {
              type: 'live_stream_expand',
              streamId: stream.streamId,
            },
          })
        );
      }, 50);
    },
    [employeeId, onOpenStream, sessionId]
  );
  const keepDesktopStreamPrimary = useCallback(() => {
    const desktopStream =
      (isHostDesktopStream(event) ? event : null) ??
      props.availableVisualStreams?.find(isHostDesktopStream);
    if (sessionId && desktopStream?.streamId) {
      onOpenStream?.(sessionId, desktopStream.streamId, 'app_control_picker_focus_desktop');
    }
  }, [event, onOpenStream, props.availableVisualStreams, sessionId, streamType]);

  const handleSelectAppControlTarget = useCallback(
    async (target: AppControlTarget) => {
      if (!sessionId || !employeeId) {
        throw new Error('A live session is required to control an app.');
      }
      if (target.type === 'app') {
        const focused = await p1_computer_useTools.computer(
          { action: 'focus_window', app_id: target.app.appId, window_id: target.window.id },
          'Focus selected app window from Console',
          { employeeId, sessionId, deviceId: deviceId ?? undefined, source: 'user', userHidden: true, userInitiated: true }
        );
        if (!focused.success) throw new Error(focused.error || `Failed to focus ${target.app.name}.`);
        keepDesktopStreamPrimary();
        return;
      }
      const now = Date.now();
      if (getRemoteRuntime().enabled) {
        if (target.type === 'desktop') {
          const displayId = desktopDisplayId ?? 1;
          const result = await getRuntimeAPI().requestEndpoint(
            RuntimeApiEndpoint.START_DESKTOP_LIVE_STREAM,
            {
              input: {
                sessionId,
                displayId,
                streamTransport: 'webrtc',
                reason: 'Control desktop from live stream app picker from Console',
                employeeId,
              },
            }
          );
          if (!result?.success) {
            throw new Error(result?.error || 'Failed to start desktop control.');
          }
          const streamId =
            typeof result.streamId === 'string' && result.streamId.trim().length > 0
              ? result.streamId.trim()
              : `display-${displayId}`;
          const displayBounds = normalizeDesktopDisplayBounds(result.displayBounds);
          publishSelectedControlStream({
            streamId,
            appId: WELL_KNOWN_APP_IDS.DESKTOP,
            appName: 'Desktop',
            appIcon: null,
            windowId: `display:${displayId}`,
            windowName: 'Desktop',
            displayId,
            ...(displayBounds ? { displayBounds } : {}),
            timestamp: now,
            createdAt: now,
            updatedAt: now,
            status: 'running',
            sessionId,
            employeeId,
            type: 'desktop',
          });
          return;
        }

        if (target.type === 'browser') {
          const tabId = String(target.tab.tabId);
          const focusResult = await p1_browserTools.browser(
            {
              action: 'switch_tab',
              tabId: target.tab.tabId,
              focus_window: true,
            } as any,
            'Focus browser tab from live stream app picker from Console',
            {
              employeeId,
              sessionId,
              source: 'user',
              userHidden: true,
              userInitiated: true,
            }
          );
          if (!focusResult.success) {
            throw new Error(focusResult.error || `Failed to focus ${target.tab.title}.`);
          }
          publishSelectedControlStream({
            streamId: tabId,
            appId: 'com.google.Chrome',
            appName: 'Chrome',
            appIcon: null,
            windowId: target.tab.windowId ?? tabId,
            tabId,
            tabName: target.tab.title,
            windowName: target.tab.title || target.tab.url || 'Browser Tab',
            timestamp: now,
            createdAt: now,
            updatedAt: now,
            status: 'running',
            frames: [],
            annotations: [],
            sessionId,
            employeeId,
            type: 'browser',
          });
          return;
        }

      }

      if (target.type === 'desktop') {
        const displayId = desktopDisplayId ?? 1;
        const result = await p1_desktopTools.desktop(
          {
            action: 'view',
            appId: DESKTOP_CONTROL_APP_ID,
            display: displayId,
            streamTransport: 'webrtc',
            fast: true,
            visionMode: 'skip',
          } as any,
          'Control desktop from live stream app picker from Console',
          {
            employeeId,
            sessionId,
            source: 'user',
            userHidden: true,
            userInitiated: true,
          }
        );
        if (!result.success) {
          throw new Error(result.error || 'Failed to start desktop control.');
        }
        const data = result.data as Record<string, unknown> | undefined;
        const nextStreamId =
          typeof data?.streamId === 'string' && data.streamId.trim().length > 0
            ? data.streamId.trim()
            : typeof data?.windowId === 'string' && data.windowId.trim().length > 0
              ? data.windowId.trim()
              : `display-${displayId}`;
        onOpenStream?.(sessionId, nextStreamId, 'desktop_stream_app_control_picker');
        return;
      }

      if (target.type === 'browser') {
        const result = await p1_browserTools.browser(
          {
            action: 'view',
            tabId: target.tab.tabId,
            ...(target.tab.windowId ? { windowId: target.tab.windowId } : {}),
          } as any,
          'Start browser WebRTC control from live stream app picker from Console',
          {
            employeeId,
            sessionId,
            source: 'user',
            userHidden: true,
            userInitiated: true,
          }
        );
        if (!result.success) {
          throw new Error(result.error || `Failed to start control for ${target.tab.title}.`);
        }

        const data = result.data as Record<string, unknown> | undefined;
        const nextStreamId =
          typeof data?.streamId === 'string' && data.streamId.trim().length > 0
            ? data.streamId.trim()
            : typeof data?.windowId === 'string' && data.windowId.trim().length > 0
              ? data.windowId.trim()
              : String(target.tab.tabId);
        const tabId = String(target.tab.tabId);
        const resultWindowId =
          typeof data?.windowId === 'string' && data.windowId.trim().length > 0
            ? data.windowId.trim()
            : target.tab.windowId;
        publishSelectedControlStream({
          streamId: nextStreamId,
          appId: 'com.google.Chrome',
          appName: 'Chrome',
          appIcon: null,
          windowId: resultWindowId ?? nextStreamId,
          tabId,
          tabName: target.tab.title,
          windowName: target.tab.title || target.tab.url || 'Browser Tab',
          timestamp: now,
          createdAt: now,
          updatedAt: now,
          status: 'running',
          frames: [],
          annotations: [],
          sessionId,
          employeeId,
          type: 'browser',
        });
        return;
      }

    },
    [
      employeeId,
      deviceId,
      desktopDisplayId,
      keepDesktopStreamPrimary,
      onOpenStream,
      publishSelectedControlStream,
      sessionId,
    ]
  );

  const handleCaptureScreenshot = useCallback(() => {
    const video = webRtcVideoRef.current;
    if (
      !video ||
      video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
      !video.videoWidth ||
      !video.videoHeight
    ) {
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) {
      return;
    }
    context.drawImage(video, 0, 0);
    canvas.toBlob(blob => {
      if (!blob) {
        return;
      }
      const fileName = `${assignedDevices.selected?.displayName?.trim() || 'device'}-screenshot.png`;
      const file = new File([blob], fileName, { type: 'image/png' });
      const normalizedAttachmentSessionId =
        typeof attachmentSessionId === 'string' && attachmentSessionId.trim().length > 0
          ? attachmentSessionId.trim()
          : sessionId?.trim() || null;
      if (normalizedAttachmentSessionId) {
        addPendingAttachments(storageKey, [
          {
            file,
            previewUrl: URL.createObjectURL(blob),
            name: fileName,
            mimeType: 'image/png',
            size: blob.size,
            source: 'webrtc-live-stream-screenshot',
          } as any,
        ]);
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    }, 'image/png');
  }, [
    addPendingAttachments,
    assignedDevices.selected?.displayName,
    attachmentSessionId,
    storageKey,
    sessionId,
    webRtcVideoRef,
  ]);

  const selectedPhone = selectedPeripheral &&
    (assignedDevices.selected?.platform === 'ios' || assignedDevices.selected?.platform === 'android');
  const phoneHardwareButtons = selectedDeviceInterface?.actions;

  const handlePhoneHardwareButton = useCallback((id: string) => {
    const action = phoneHardwareButtons?.find(action => action.id === id);
    if (action) handleDeviceButton(action.event);
  }, [phoneHardwareButtons, handleDeviceButton]);

  const deviceSelector = showDeviceSelector && streamType === 'desktop' ? (
    <AssignedStreamDeviceSelector
      devices={assignedDevices.devices}
      selectedId={registeredDeviceId ?? deviceId}
      error={assignedDevices.error}
      currentDevice={assignedDevices.currentDevice}
      onSelect={nextDeviceId => {
        if (nextDeviceId !== (registeredDeviceId ?? deviceId)) {
          assignedDevices.setSelectedId(nextDeviceId);
          updateDeviceViewSelection(nextDeviceId, { deviceId, employeeId });
        }
      }}
    />
  ) : undefined;

  const showInlineMobileDesktopActions = !isDeviceExpanded && showControls && isRtcInteractive &&
    canUseEmbeddedDesktopInput && detectMobileEmbed();
  const renderKeyboardActionControl = () => (
    <div className="flex h-full w-full items-center justify-center gap-2">
      <WebRtcLiveStreamHeaderControls
        handleFixedKey={handleFixedKey}
        handleNativeKeyboardKeyDown={handleNativeKeyboardKeyDown}
        handlePlatformShortcut={handlePlatformShortcut}
        handleRemoteControlCopyShortcut={handleRemoteControlCopyShortcut}
        handleRemoteCopyShortcut={handleRemoteCopyShortcut}
        handleRemotePasteShortcut={handleRemotePasteShortcut}
        handleReturnKeySubmit={handleReturnKeySubmit}
        handleSearchShortcut={handleSearchShortcut}
        handleTypeSubmit={handleTypeSubmit}
        onFillPassword={!watchOnly && streamType === 'desktop' ? handlePasswordSubmit : undefined}
        passwordScopeKey={JSON.stringify([deviceId, registeredDeviceId, sessionId, streamId, webRtcSessionId ?? webRtcSessionIdRef.current])}
        framesVisible={framesVisible}
        isInteractive={isRtcInteractive}
        textInputSupported={textInputSupported}
        pointerInputSupported={pointerInputSupported}
        isPreview={isPreview}
        modifierPanelRows={modifierPanelRows}
        onOpenAppPicker={() => setAppControlPickerOpen(true)}
        onOpenChat={
          allowOpenChatButton
            ? (onOpenChat ??
              (() => {
                window.dispatchEvent(new CustomEvent('aglit:remote-surface-open-chat'));
              }))
            : undefined
        }
        onOpenComputer={onOpenComputer}
        onOpenTerminal={watchOnly || selectedPeripheral ? undefined : onOpenTerminal}
        onToggleFullscreen={onToggleFullscreen || isNativePlayerFullscreen ? toggleDesktopFullscreen : undefined}
        consolidatedDesktopChrome={streamType === 'desktop'}
        onToggleStreamRotation={() => setStreamRotationEnabled(value => !value)}
        onToggleMicrophone={
          watchOnly || selectedPeripheral || !supportsAudio ? undefined : handleToggleViewerMicrophone
        }
        onToggleSpeaker={selectedPeripheral || !supportsAudio ? undefined : handleToggleSpeakerAudio}
        onToggleFramesVisible={
          canToggleFramesVisible ? () => setFramesVisible(value => !value) : undefined
        }
        pendingModifier={pendingModifier}
        pendingModifierLabel={pendingModifierLabel}
        panelPlacement="dock-left"
        pointerMode={pointerMode}
        sendPreviewLabel={sendPreviewLabel}
        setPointerMode={setPointerMode}
        setShowTypePanel={setShowTypePanel}
        setTypeInput={setTypeInput}
        showTypePanel={showTypePanel}
        isFullscreenLike={isDeviceExpanded}
        isStreamRotated={streamRotationEnabled}
        keyboardPanelHost={keyboardPanelHost}
        portalInlineKeyboardPanel={showInlineMobileDesktopActions}
        showDesktopActionControls={showDesktopActionControls || selectedPeripheral || showInlineMobileDesktopActions}
        phoneControls={selectedPhone}
        showAppPickerControl={!watchOnly && showAppPickerControl && !selectedPeripheral}
        hidePointerMode={selectedPhone}
        deviceHardwareButtons={phoneHardwareButtons}
        onDeviceHardwareButton={handlePhoneHardwareButton}
        onCaptureScreenshot={selectedPeripheral ? handleCaptureScreenshot : undefined}
        microphoneEnabled={supportsAudio && !selectedPeripheral && viewerMicrophoneEnabled}
        speakerEnabled={supportsAudio && !selectedPeripheral && speakerAudioEnabled}
        speakerError={supportsAudio && !selectedPeripheral ? webRtcAudioWarnings.speaker : undefined}
        typeInput={typeInput}
        typeInputRef={typeInputRef}
        annotationEnabled={collaboration.drawing}
        onToggleAnnotation={collaboration.state ? () => collaboration.setDrawing(value => !value) : undefined}
        onClearAnnotations={collaboration.state ? () => collaboration.send({ type: 'streamClear' }) : undefined}
      />
      {watchOnly && webRtcConnected && (
        <span className="shrink-0 whitespace-nowrap rounded bg-black/50 px-1.5 py-0.5 text-[10px] text-white/80">
          View only
        </span>
      )}
    </div>
  );

  const floatingRightContent = (
    showInlineMobileDesktopActions ||
    (isDeviceExpanded && (showDesktopActionControls || selectedPeripheral)) ||
    (!isDeviceExpanded && !isPreview && deviceDesktop && showDesktopActionControls)
  )
    ? renderKeyboardActionControl()
    : undefined;

  const containerClasses = isPreview
    ? `stream-window-shell ${
        borderless
          ? 'stream-window-shell-borderless h-full rounded-none border-0 bg-black shadow-none'
          : 'stream-window-shell-preview rounded-xl'
      } relative overflow-hidden flex flex-col`
    : `stream-window-shell ${
        borderless
          ? 'stream-window-shell-borderless rounded-none border-0 bg-black shadow-none'
          : 'rounded-xl'
      } flex h-full min-h-0 flex-col ${borderless ? 'overflow-hidden' : 'overflow-visible'}`;

  const nativeConnectionDetails = import.meta.env.DEV && import.meta.env.VITE_SHOW_WEBRTC_CONNECTION_DETAILS === '1' && isCustomerHostGuestView() && (!webRtcConnected || !webRtcVideoRef.current?.videoWidth) ? (
        <details className="absolute left-3 top-3 z-50 max-h-80 max-w-sm overflow-auto rounded bg-neutral-950 p-2 text-xs text-neutral-100 shadow">
          <summary className="cursor-pointer">Connection details</summary>
          <pre className="whitespace-pre-wrap">{JSON.stringify({
            nativeGuestReady: isCustomerHostGuestView(),
            hasSession: Boolean(webRtcSignalingSessionId),
            hasStream: Boolean(webrtcStreamId),
            hasAgent: Boolean(employeeId),
            deviceScoped: deviceDesktop,
            viewerEligible: shouldUseDedicatedWebRtc,
            viewerAttached: shouldAttachDedicatedWebRtc,
            viewerClaimed: webRtcViewerClaimed,
            requestEligible: shouldAttachOwnedDedicatedWebRtc && (!deviceDesktop || Boolean(employeeId)),
            clientActive: webRtcClientActive,
            runtimeAuthReady: remoteRuntimeAuthReady,
            connected: webRtcConnected,
            hasRemoteStream: Boolean(webRtcRemoteStream),
            hasVideoTrack: Boolean(webRtcRemoteStream?.getVideoTracks().length),
            hasVideoDimensions: Boolean(webRtcVideoRef.current?.videoWidth && webRtcVideoRef.current?.videoHeight),
            lastStep: connectionDetails?.step ?? 'none',
            peer: connectionDetails?.peer ?? null,
            ice: connectionDetails?.ice ?? null,
            gathering: connectionDetails?.gathering ?? null,
            signaling: connectionDetails?.signaling ?? null,
            lastHttpStatus: connectionDetails?.lastHttpStatus ?? null,
            lastErrorCode: connectionDetails?.lastErrorCode ?? null,
          }, null, 2)}</pre>
        </details>
      ) : null;

  if (selfView) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-neutral-950 p-4 text-center text-sm text-neutral-300" role="status">
        You’re viewing this computer. Choose another computer to see its desktop.
      </div>
    );
  }
  if (shouldAttachDedicatedWebRtc && !shouldAttachOwnedDedicatedWebRtc) {
    return nativeConnectionDetails;
  }

  if (!shouldAttachOwnedDedicatedWebRtc) {
    return nativeConnectionDetails;
  }

  if (relayPreview && deviceId && documentVisible && webRtcClientActive) {
    return <RelayDesktopPreview key={previewScope} deviceId={deviceId} />;
  }

  const cursorOverlay = localCursorOverlay.visible
    ? {
        ...localCursorOverlay,
        cursorShape: remoteCursorOverlay.visible
          ? remoteCursorOverlay.cursorShape
          : localCursorOverlay.cursorShape,
      }
    : remoteCursorOverlay;

  return (
    <>
      {nativeConnectionDetails}
      <WebRTCLiveStreamPlayer
        key={JSON.stringify([ webRtcSignalingSessionId, deviceId, webrtcStreamId])}
        deviceFrameKey={isDeviceScopedDesktop && remoteAccountEmail && deviceId
          ? JSON.stringify([remoteCacheEpoch, remoteAccountEmail, deviceId, registeredDeviceId, desktopDisplayId ?? 1])
          : null}
        mediaScopeKey={remoteRuntimeAuthReady
          ? JSON.stringify([remoteCacheEpoch, remoteAccountEmail, mediaScopeKey])
          : null}
        onRetryConnection={
          desktopControlTakenOver ? reconnectAfterDesktopControlTakeover : handleRetryWebRtcConnection
        }
        retryConnectionLabel={desktopControlTakenOver ? 'Reconnect' : undefined}
        centerConnectionNotice={desktopControlTakenOver !== null}
        nativeDesktopPreviewKey={streamType === 'desktop' && webRtcConnected && inputSessionId && webRtcRemoteStream
          ? nativeDesktopPreviewKey : null}
        deviceSelector={deviceSelector}
        fullscreenDeviceSelector={showDeviceSelector && streamType === 'desktop' ? (
          <FullscreenDeviceSelector rotated={streamRotationEnabled} deviceId={deviceId} employeeId={assignedDevices.ownerEmployeeId ?? employeeId}
            devices={assignedDevices.devices} selectedId={registeredDeviceId ?? deviceId}
            onSelect={nextDeviceId => {
              assignedDevices.setSelectedId(nextDeviceId);
              updateDeviceViewSelection(nextDeviceId, { deviceId, employeeId });
            }} />
        ) : undefined}
        collaborationOverlay={<StreamCollaborationOverlay state={collaboration.state} send={collaboration.send} drawing={collaboration.drawing}
          onStopDrawing={() => collaboration.setDrawing(false)}
          surface={interactiveContainerRef} video={webRtcVideoRef} />}
        variant={variant}
        showControls={showControls || selectedPeripheral}
        stream={selectedMediaEvent}
        floatingRightContent={floatingRightContent}
        fullscreenBackInHeader={streamType === 'desktop' && Boolean(floatingRightContent && (onToggleFullscreen || isNativePlayerFullscreen))}
        onBack={onBack}
        className={className}
        borderless={borderless}
        forceWindowChrome={forceWindowChrome}
        fitPreviewToContent={fitPreviewToContent}
        zIndex={zIndex}
        containerClasses={containerClasses}
        previewHeight={previewHeight}
        previewBodyHeight={previewBodyHeight}
        isPreview={isPreview}
        isInteractive={isRtcInteractive && !appControlPickerOpen}
        canUseEmbeddedDesktopInput={canUseEmbeddedDesktopInput}
        onNativeFullscreenChange={setIsNativePlayerFullscreen}
        desktopInputControl={
          collaboration.state || (streamType === 'desktop' && !selectedPeripheral) ? desktopInputControl : undefined
        }
        onTakeDesktopControl={
          collaboration.state || (streamType === 'desktop' && !selectedPeripheral)
            ? () => {
                if (collaboration.state) { collaboration.send({ type: 'takeControl' }); return; }
                const requestTakeControl = takeDesktopInputControlRef.current;
                if (requestTakeControl) {
                  requestTakeControl();
                  return;
                }
                void handleRetryWebRtcConnection();
              }
            : undefined
        }
        isDemoComputer={isDemoComputer}
        onAskMillyAboutHiring={onAskMillyAboutHiring}
        interactionBlocked={interactionBlocked || appControlPickerOpen}
        suppressInteractionBlockedNotice={suppressInteractionBlockedNotice}
        localCursorOverlay={cursorOverlay}
        streamType={streamType}
        interactiveContainerRef={interactiveContainerRef}
        keyboardCaptureInputRef={keyboardCaptureInputRef}
        onClick={canProxyPointerInput ? handleClick : undefined}
        onMouseDown={canProxyPointerInput ? handleMouseDown : undefined}
        onMouseMove={canProxyPointerInput ? handleMouseMove : undefined}
        onMouseLeave={canProxyPointerInput && streamType === 'desktop' && registeredDeviceId ? handlePointerLeave : undefined}
        onMouseUp={canProxyPointerInput ? handleMouseUp : undefined}
        onPointerDown={canProxyPointerInput ? handlePointerDown : undefined}
        onPointerEnter={canProxyPointerInput ? handlePointerEnter : undefined}
        onPointerLeave={canProxyPointerInput ? handlePointerLeave : undefined}
        onPointerMove={canProxyPointerInput ? handlePointerMove : undefined}
        onPointerUp={canProxyPointerInput ? handlePointerUp : undefined}
        onPointerCancel={canProxyPointerInput ? handlePointerCancel : undefined}
        onLostPointerCapture={canProxyPointerInput ? handleLostPointerCapture : undefined}
        onDoubleClick={canProxyPointerInput ? handleDoubleClick : undefined}
        onContextMenu={canProxyPointerInput ? handleContextMenu : undefined}
        onWheel={canProxyPointerInput ? handleWheel : undefined}
        onTouchStart={canProxyPointerInput ? handleTouchStart : undefined}
        onTouchMove={canProxyPointerInput ? handleTouchMove : undefined}
        onTouchEnd={canProxyPointerInput ? handleTouchEnd : undefined}
        onTouchCancel={canProxyPointerInput ? handleTouchCancel : undefined}
        onKeyDown={isRtcInteractive && textInputSupported && !appControlPickerOpen ? handleKeyDown : undefined}
        onKeyboardCaptureText={
          isRtcInteractive && textInputSupported && !appControlPickerOpen ? handleKeyboardCaptureInput : undefined
        }
        onKeyboardCaptureKey={
          isRtcInteractive && textInputSupported && !appControlPickerOpen ? key => handleFixedKey(key) : undefined
        }
        onDropFiles={
          isRtcInteractive && !appControlPickerOpen &&
          (!selectedDeviceInterface || selectedDeviceInterface.inputs.includes('fileDrop'))
            ? handleDropFilesForStream : undefined
        }
        attachmentSessionId={attachmentSessionId}
        webRtcConnected={webRtcConnected}
        webRtcRemoteStream={webRtcRemoteStream}
        speakerAudioEnabled={supportsAudio && speakerAudioEnabled}
        onAudioPlaybackBlocked={handleAudioPlaybackBlocked}
        webRtcAudioWarnings={
          selectedPeripheral
            ? undefined
            : [webRtcAudioWarnings.microphone].filter((message): message is string => Boolean(message))
        }
        webRtcBootstrapping={webRtcBootstrapping}
        showNetworkHelp={showNetworkHelp && !desktopControlTakenOverMessage}
        webRtcUnavailableMessage={desktopControlTakenOverMessage ?? webRtcUnavailableMessage}
        webRtcVideoRef={webRtcVideoRef}
        onLoadedMetadata={handleVideoLoadedMetadata}
        onRenderableVideo={handleRenderableWebRtcVideo}
        zoom={zoom}
        panOffset={panOffset}
        suppressInternalLandscapeRotation={suppressInternalLandscapeRotation}
        manualLandscapeRotation={streamRotationEnabled}
        suppressStatusOverlay={suppressStatusOverlay}
        latestAnnotationReason={usesAssignedDeviceMedia ? undefined : latestAnnotation?.toolReason}
        showTimeline={!usesAssignedDeviceMedia && showTimeline}
        visualFrames={usesAssignedDeviceMedia ? [] : timelineFrames}
        onSelectFrame={usesAssignedDeviceMedia ? undefined : onChangeStartFrame}
        onSelectLive={usesAssignedDeviceMedia ? undefined : () => onChangeStartFrame?.(null)}
        formatTimestamp={formatTimestamp}
        footerText={footerText}
        showFooter={showFooter}
        onToggleFullscreen={onToggleFullscreen}
        isFullscreenOverride={isFullscreenOverride}
        fullBleed={fullBleed}
        mobileKeyboardPanelOpen={showTypePanel}
      />
      <div
        ref={setKeyboardPanelHost}
        data-testid="webrtc-mobile-keyboard-panel-host"
        className="relative z-40 w-full shrink-0 bg-black"
      />
      <AppControlPickerDialog
        employeeId={employeeId}
        deviceId={deviceId}
        isOpen={appControlPickerOpen}
        onClose={() => setAppControlPickerOpen(false)}
        onSelectTarget={handleSelectAppControlTarget}
        sessionId={sessionId}
      />
    </>
  );
});
