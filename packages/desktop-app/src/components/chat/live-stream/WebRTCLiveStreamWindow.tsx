import { useTypedTranslation } from '@/i18n';

import {
  type KeyboardEvent,
  type MouseEvent,
  type TouchEvent,
  type WheelEvent,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { LiveStream, ToolAnnotation, VisualFrame } from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS, deriveStreamTitle } from '@aglit-ai/types';
import { AppWindow, Keyboard, Loader2 } from 'lucide-react';

import { apiClient } from '../../../api/api-client';
import { isRemoteUserChat } from '../../../config/api';
import { p1_browserTools, p1_desktopTools } from '../../../generated/tool-client';
import { hasEncryptionKey } from '../../../utils/requestEncryption';
import { PREVIEW_FOOTER_HEIGHT } from './LiveStreamWindowFooter';
import { VisualLiveStreamWindow } from './VisualLiveStreamWindow';
import { WebRTCLiveStreamPlayer } from './WebRTCLiveStreamPlayer';
import {
  type LiveStreamInteractionMode,
  PREVIEW_HEADER_HEIGHT,
  PREVIEW_HEIGHT_BORDERLESS,
  PREVIEW_HEIGHT_SIDE,
  PREVIEW_HEIGHT_SIDE_COMPACT,
  type VisualStreamWindowProps,
} from './live-stream-props';
import { getVisualStreamType, useVisualStreamInteraction } from './useVisualStreamInteraction';
import { buildDesktopFocusSelectors } from './visualStreamFocus';
import {
  extractNumericId,
  hasVisualStreamInteractionContext,
  resolveBrowserStreamTarget,
  resolveDesktopDisplayId,
  shouldUseDedicatedWebRtcVisualStream,
} from './visualStreamIdentity';
import { getTouchDistance } from './visualStreamTouchUtils';
import {
  WEBRTC_HANDSHAKE_TIMEOUT_MS,
  WEBRTC_POLL_FAILURE_LIMIT,
  WEBRTC_RETRY_EVENT,
  WEBRTC_STREAM_ATTEMPT_COOLDOWN_MS,
  clearWebRtcAttemptForStream,
  disableWebRtcForStream,
  enableWebRtcForStream,
  getWebRtcLastAttemptForStream,
  getWebRtcLiveStreamKey,
  isWebRtcDisabledForStream,
  recordWebRtcAttemptForStream,
  requestWebRtcRetryForStream,
} from './webRtcLiveStreamState';

const CHROME_APP_ID = 'com.google.Chrome';
const ICE_GATHERING_TIMEOUT_MS = 4000;

const isChromeAppId = (value: string): boolean =>
  value.trim().toLowerCase() === CHROME_APP_ID.toLowerCase();

const waitForIceGatheringComplete = async (
  peer: RTCPeerConnection,
  options?: {
    timeoutMs?: number;
    sessionId?: string | null;
    streamId?: string | null;
    webrtcSessionId?: string | null;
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
      console.warn('[WebRTCLiveStreamWindow] Timed out waiting for ICE gathering to complete', {
        sessionId: options?.sessionId,
        streamId: options?.streamId,
        webrtcSessionId: options?.webrtcSessionId,
        iceGatheringState: peer.iceGatheringState,
      });
      finish();
    }, timeoutMs);
  });
};

const isMacPlatform = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false;
  }
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform ?? '');
};

const isPublicRemoteChat = (): boolean =>
  typeof window !== 'undefined' && (window as any).__CHAT_MODE__ === 'public';

const FUNCTION_KEYS = Array.from({ length: 12 }, (_, index) => `F${index + 1}`);

const fixedDesktopModifierKeyRows = (platform: 'mac' | 'windows') => {
  if (platform === 'mac') {
    return [
      { key: 'escape', label: 'Esc' },
      { key: 'command', label: '⌘' },
      { key: 'option', label: '⌥' },
      { key: 'control', label: '⌃' },
      { key: 'shift', label: '⇧' },
      { key: 'fn', label: 'fn' },
    ];
  }

  return [
    { key: 'escape', label: 'Esc' },
    { key: 'command', label: 'Win' },
    { key: 'alt', label: 'Alt' },
    { key: 'control', label: 'Ctrl' },
    { key: 'shift', label: '⇧' },
    { key: 'fn', label: 'fn' },
  ];
};

const mapSpecialKeyFromKeyboardEvent = (key: string): string | null => {
  const normalizedFunctionKey = key.toUpperCase();
  if (FUNCTION_KEYS.includes(normalizedFunctionKey)) return normalizedFunctionKey.toLowerCase();

  const normalized = key.toLowerCase();
  if (normalized === 'esc') {
    return 'escape';
  }

  const specialMap: Record<string, string> = {
    escape: 'escape',
    home: 'home',
    end: 'end',
    pageup: 'pageup',
    pagedown: 'pagedown',
    arrowup: 'up',
    arrowdown: 'down',
    arrowleft: 'left',
    arrowright: 'right',
    meta: 'command',
    os: 'command',
    win: 'command',
    windows: 'command',
    command: 'command',
    control: 'control',
    ctrl: 'control',
    alt: 'option',
    option: 'option',
    shift: 'shift',
    fn: 'fn',
  };

  return specialMap[normalized] ?? null;
};

type InteractionCoordinateSet = {
  viewport?: { x: number; y: number };
  window?: { x: number; y: number };
  display?: { x: number; y: number };
  screen?: { x: number; y: number };
};

type ResolvedInteractionTarget = {
  target: { x: number; y: number } | null;
  screen: { x: number; y: number } | null;
  coordinateSystem: 'viewport' | 'window' | 'display' | 'screen';
};

type RemoteWindowInfo = {
  id: string;
  title: string;
  isFrontmost: boolean;
};

type RemoteApplicationInfo = {
  name: string;
  appId: string;
  frontmost: boolean;
  windows: RemoteWindowInfo[];
  icon?: string | null;
};

type RemoteAppWindowTarget = {
  appId: string;
  appName: string;
  windowId: string;
  windowTitle: string;
  isFrontmost: boolean;
};

type ActiveTouchGestureState =
  | {
      kind: 'tap';
      startX: number;
      startY: number;
      moved: boolean;
    }
  | {
      kind: 'pinch';
      initialDistance: number;
      initialZoom: number;
    };

function getVisualFrames(frames: LiveStream['frames']): VisualFrame[] {
  if (!Array.isArray(frames) || frames.length === 0) {
    return [];
  }
  return frames.filter(
    (frame): frame is VisualFrame =>
      frame.type === 'visual' &&
      typeof frame.path === 'string' &&
      frame.path.length > 0 &&
      !frame.path.startsWith('data:')
  );
}

function getLatestAnnotation(annotations: ToolAnnotation[] | undefined): ToolAnnotation | null {
  if (!Array.isArray(annotations) || annotations.length === 0) {
    return null;
  }
  return annotations[annotations.length - 1];
}

function formatFooterText(annotation: ToolAnnotation | null): string | null {
  if (!annotation) {
    return null;
  }

  const reason = annotation.toolReason || annotation.action || null;
  if (!reason) {
    return null;
  }

  const displayName = (annotation as any).displayName;
  if (displayName && typeof displayName === 'string' && displayName.trim()) {
    return `${displayName.trim()}: ${reason}`;
  }

  return reason;
}

const getWebRtcErrorMessage = (error: unknown): string => {
  if (typeof error === 'string') {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    if (typeof record.message === 'string') {
      return record.message;
    }
    if (typeof record.reason === 'string') {
      return record.reason;
    }
    if (
      record.body &&
      typeof record.body === 'object' &&
      typeof (record.body as Record<string, unknown>).reason === 'string'
    ) {
      return String((record.body as Record<string, unknown>).reason);
    }
  }
  return '';
};

const isHardWebRtcPollingFailure = (error: unknown): boolean => {
  const message = getWebRtcErrorMessage(error).toLowerCase();
  return (
    message.includes('agent_error') ||
    message.includes('tunnel_unreachable') ||
    message.includes('bad gateway') ||
    message.includes('gateway timeout') ||
    message.includes('http 502') ||
    message.includes('http 504')
  );
};

const isStaleWebRtcSessionFailure = (error: unknown): boolean => {
  const message = getWebRtcErrorMessage(error).toLowerCase().trim();
  return (
    message.includes('webrtc session not found') || message.includes('viewer session id missing')
  );
};

const isTransientWebRtcFailure = (error: unknown): boolean => {
  const message = getWebRtcErrorMessage(error).toLowerCase().trim();
  return (
    message.length === 0 ||
    isStaleWebRtcSessionFailure(error) ||
    message.includes('load failed') ||
    message.includes('failed to fetch') ||
    message.includes('network request failed') ||
    message.includes('invalid state') ||
    message.includes('aborted')
  );
};

const WEBRTC_SOFT_RETRY_DELAY_MS = 900;
const WEBRTC_SOFT_RETRY_LIMIT = 3;

const isUsablePeerConnection = (
  peer: RTCPeerConnection | null | undefined
): peer is RTCPeerConnection => peer != null && peer.signalingState !== 'closed';

export type WebRTCLiveStreamWindowProps = VisualStreamWindowProps;

export const WebRTCLiveStreamWindow = memo(function WebRTCLiveStreamWindow(
  props: WebRTCLiveStreamWindowProps
) {
  const {
    event,
    browserProfileId,
    variant = 'full',
    fitPreviewToContent = false,
    onClose,
    showControls = true,
    onMouseEvent,
    onScrollEvent,
    onKeyEvent,
    className,
    onChangeStartFrame,
    zIndex,
    compact,
    borderless = false,
    onOpenStream,
    availableVisualStreams,
  } = props;
  const {
    streamId,
    sessionId,
    agentId,
    appId,
    appName,
    windowId,
    windowName,
    frames,
    annotations,
    status,
  } = event;
  const { t } = useTypedTranslation();

  const isPreview = variant === 'preview';
  const sideHeight = compact ? PREVIEW_HEIGHT_SIDE_COMPACT : PREVIEW_HEIGHT_SIDE;
  const basePreviewHeight = sideHeight;
  const previewHeight = borderless ? PREVIEW_HEIGHT_BORDERLESS : basePreviewHeight;
  const containerHeight = previewHeight - 10;
  const previewBodyHeight = borderless
    ? containerHeight
    : containerHeight - PREVIEW_HEADER_HEIGHT - PREVIEW_FOOTER_HEIGHT;

  const streamType = useMemo(() => getVisualStreamType(appId), [appId]);
  const visualFrames = useMemo(() => getVisualFrames(frames), [frames]);
  const currentFrame = visualFrames[visualFrames.length - 1] ?? null;
  const latestAnnotation = useMemo(() => getLatestAnnotation(annotations), [annotations]);
  const footerText = useMemo(() => formatFooterText(latestAnnotation), [latestAnnotation]);
  const title = useMemo(() => deriveStreamTitle(appName, windowName), [appName, windowName]);
  const shouldUseDedicatedWebRtc = shouldUseDedicatedWebRtcVisualStream({
    variant,
    status,
    sessionId,
    streamId,
    streamType,
  });
  const { isExtensionBrowserStream, browserTabId, browserInteractionWindowId } = useMemo(
    () =>
      resolveBrowserStreamTarget({
        appId,
        streamId,
        windowId,
        streamType,
      }),
    [appId, streamId, streamType, windowId]
  );
  const desktopDisplayId = useMemo(
    () =>
      resolveDesktopDisplayId({
        streamType,
        windowId,
      }),
    [streamType, windowId]
  );
  const hasInteractionContext = useMemo(
    () =>
      hasVisualStreamInteractionContext({
        sessionId,
        agentId,
        streamType,
        appId,
        browserInteractionWindowId,
        browserTabId,
      }),
    [agentId, appId, browserInteractionWindowId, browserTabId, sessionId, streamType]
  );

  const defaultMode: LiveStreamInteractionMode =
    !isPreview && hasInteractionContext ? 'interact' : 'replay';
  const [mode] = useState<LiveStreamInteractionMode>(defaultMode);
  const isInteractive = mode === 'interact' && !isPreview;
  const platformModifierKeys = useMemo(() => {
    const platform: 'mac' | 'windows' = isMacPlatform() ? 'mac' : 'windows';
    return new Set(fixedDesktopModifierKeyRows(platform).map(item => item.key));
  }, []);
  const keyPanelRows = useMemo(() => {
    const platform: 'mac' | 'windows' = isMacPlatform() ? 'mac' : 'windows';
    return fixedDesktopModifierKeyRows(platform);
  }, []);
  const modifierPanelRows = useMemo(
    () => keyPanelRows.filter(item => item.key !== 'escape'),
    [keyPanelRows]
  );

  const [zoom, setZoom] = useState(1);
  const [showTypePanel, setShowTypePanel] = useState(false);
  const [showAppsPanel, setShowAppsPanel] = useState(false);
  const [appsLoading, setAppsLoading] = useState(false);
  const [appsError, setAppsError] = useState<string | null>(null);
  const [remoteApps, setRemoteApps] = useState<RemoteApplicationInfo[]>([]);
  const [typeInput, setTypeInput] = useState('');
  const [pendingModifier, setPendingModifier] = useState<string | null>(null);
  const [switchingStream, setSwitchingStream] = useState(false);
  const [webRtcRemoteStream, setWebRtcRemoteStream] = useState<MediaStream | null>(null);
  const [webRtcConnected, setWebRtcConnected] = useState(false);
  const [webRtcBootstrapping, setWebRtcBootstrapping] = useState(false);
  const [webRtcUnavailableMessage, setWebRtcUnavailableMessage] = useState<string | null>(null);
  const [fallbackToFrames, setFallbackToFrames] = useState(() =>
    isWebRtcDisabledForStream(getWebRtcLiveStreamKey(sessionId, streamId))
  );
  const [webRtcClientActive, setWebRtcClientActive] = useState(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return false;
    }
    if (typeof window !== 'undefined') {
      const mobileState = (window as any).__AGLIT_MOBILE_APP_STATE__;
      if (typeof mobileState === 'string' && mobileState !== 'active') {
        return false;
      }
    }
    return true;
  });
  const [webRtcRemoteCryptoReady, setWebRtcRemoteCryptoReady] = useState(() => !isRemoteUserChat());
  const [restartNonce, setRestartNonce] = useState(0);
  const [frameImageNaturalSize, setFrameImageNaturalSize] = useState({ width: 0, height: 0 });

  const zoomRef = useRef(1);
  const availableStreamsRef = useRef<LiveStream[]>(availableVisualStreams ?? []);
  const webRtcPeerRef = useRef<RTCPeerConnection | null>(null);
  const webRtcPollTimerRef = useRef<number | null>(null);
  const webRtcSessionIdRef = useRef<string | null>(null);
  const webRtcSinceRef = useRef(0);
  const webRtcConnectedRef = useRef(false);
  const webRtcStartingRef = useRef(false);
  const webRtcVideoRef = useRef<HTMLVideoElement | null>(null);
  const webRtcConnectTimeoutRef = useRef<number | null>(null);
  const webRtcRestartTimerRef = useRef<number | null>(null);
  const webRtcInstanceTokenRef = useRef(0);
  const webRtcSoftRetryCountRef = useRef(0);
  const interactiveContainerRef = useRef<HTMLDivElement | null>(null);
  const typeInputRef = useRef<HTMLInputElement | null>(null);
  const activeTouchGestureRef = useRef<ActiveTouchGestureState | null>(null);
  const suppressNextClickRef = useRef(false);
  const webRtcStateKey = useMemo(
    () => getWebRtcLiveStreamKey(sessionId, streamId),
    [sessionId, streamId]
  );
  const showTimeline =
    !isPreview && visualFrames.length > 0 && typeof onChangeStartFrame === 'function';
  const allowFrameFallback = status === 'running';

  const formatTimestamp = useCallback((ts: number) => {
    const date = new Date(ts);
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');
    const ms = String(date.getMilliseconds()).padStart(3, '0')[0];
    return `${hours}:${minutes}:${seconds}.${ms}`;
  }, []);

  useEffect(() => {
    availableStreamsRef.current = availableVisualStreams ?? [];
  }, [availableVisualStreams]);

  useEffect(() => {
    webRtcConnectedRef.current = webRtcConnected;
  }, [webRtcConnected]);

  useEffect(() => {
    setFallbackToFrames(isWebRtcDisabledForStream(webRtcStateKey));
  }, [webRtcStateKey]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleRetry = (event: Event) => {
      const nextStreamId = (event as CustomEvent<{ streamId?: string }>).detail?.streamId;
      if (!nextStreamId || nextStreamId !== webRtcStateKey) {
        return;
      }
      enableWebRtcForStream(webRtcStateKey);
      setFallbackToFrames(false);
      setWebRtcUnavailableMessage(null);
      webRtcSoftRetryCountRef.current = 0;
      setRestartNonce(version => version + 1);
    };
    window.addEventListener(WEBRTC_RETRY_EVENT, handleRetry as EventListener);
    return () => {
      window.removeEventListener(WEBRTC_RETRY_EVENT, handleRetry as EventListener);
    };
  }, [webRtcStateKey]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    const computeIsActive = (): boolean => {
      const mobileState = (window as any).__AGLIT_MOBILE_APP_STATE__;
      const mobileActive = typeof mobileState === 'string' ? mobileState === 'active' : true;
      return document.visibilityState !== 'hidden' && mobileActive;
    };

    const updateActiveState = () => {
      setWebRtcClientActive(prev => {
        const next = computeIsActive();
        return prev === next ? prev : next;
      });
    };

    const handlePageHide = () => {
      setWebRtcClientActive(false);
    };

    updateActiveState();
    document.addEventListener('visibilitychange', updateActiveState);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', updateActiveState);
    window.addEventListener('focus', updateActiveState);
    window.addEventListener(
      'aglitMobileAppStateChange',
      updateActiveState as unknown as EventListener
    );

    return () => {
      document.removeEventListener('visibilitychange', updateActiveState);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', updateActiveState);
      window.removeEventListener('focus', updateActiveState);
      window.removeEventListener(
        'aglitMobileAppStateChange',
        updateActiveState as unknown as EventListener
      );
    };
  }, []);

  useEffect(() => {
    if (!isRemoteUserChat() || typeof window === 'undefined') {
      setWebRtcRemoteCryptoReady(true);
      return;
    }

    let cancelled = false;

    const refreshCryptoReady = async () => {
      const nextReady = await hasEncryptionKey().catch(() => false);
      if (!cancelled) {
        setWebRtcRemoteCryptoReady(prev => (prev === nextReady ? prev : nextReady));
      }
    };

    void refreshCryptoReady();

    const handleRuntimeUpdate = () => {
      void refreshCryptoReady();
    };

    window.addEventListener(
      'aglitMobileBridgeRuntimeUpdated',
      handleRuntimeUpdate as unknown as EventListener
    );
    window.addEventListener(
      'aglitMobileAppStateChange',
      handleRuntimeUpdate as unknown as EventListener
    );
    window.addEventListener('focus', handleRuntimeUpdate);
    window.addEventListener('pageshow', handleRuntimeUpdate);

    return () => {
      cancelled = true;
      window.removeEventListener(
        'aglitMobileBridgeRuntimeUpdated',
        handleRuntimeUpdate as unknown as EventListener
      );
      window.removeEventListener(
        'aglitMobileAppStateChange',
        handleRuntimeUpdate as unknown as EventListener
      );
      window.removeEventListener('focus', handleRuntimeUpdate);
      window.removeEventListener('pageshow', handleRuntimeUpdate);
    };
  }, []);

  const updateZoom = useCallback((nextZoom: number) => {
    const clamped = Math.min(3, Math.max(1, nextZoom));
    zoomRef.current = clamped;
    setZoom(prev => (prev === clamped ? prev : clamped));
  }, []);

  const interaction = useVisualStreamInteraction({
    sessionId: sessionId ?? '',
    agentId: agentId ?? '',
    streamType,
    windowId: browserInteractionWindowId,
    appId: streamType === 'app' ? appId : undefined,
    displayId: desktopDisplayId,
    tabId: browserTabId ?? undefined,
    screenshotWidth:
      currentFrame?.captureWidth ??
      (frameImageNaturalSize.width > 0 ? frameImageNaturalSize.width : undefined),
    screenshotHeight:
      currentFrame?.captureHeight ??
      (frameImageNaturalSize.height > 0 ? frameImageNaturalSize.height : undefined),
    enabled: isInteractive && hasInteractionContext,
  });

  useEffect(() => {
    if (!showTypePanel) {
      return;
    }
    const focusTimer = window.setTimeout(() => {
      typeInputRef.current?.focus();
      typeInputRef.current?.select();
    }, 0);
    return () => {
      window.clearTimeout(focusTimer);
    };
  }, [showTypePanel]);

  useEffect(() => {
    if (isInteractive && interactiveContainerRef.current) {
      interactiveContainerRef.current.focus();
    }
  }, [isInteractive]);

  const stopWebRtcViewer = useCallback(() => {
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
  }, []);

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
    []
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
    [fallbackToFrames, shouldUseDedicatedWebRtc, stopWebRtcViewer, webRtcStateKey]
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
        const browserViewArgs: Record<string, unknown> = {
          action: 'view',
        };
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
    streamType,
    webRtcStateKey,
    windowId,
    windowName,
  ]);

  useEffect(() => {
    const video = webRtcVideoRef.current;
    if (!video) {
      return;
    }
    if (webRtcConnected && webRtcRemoteStream) {
      video.srcObject = webRtcRemoteStream;
      void video.play().catch(() => {
        // ignore autoplay race
      });
      return;
    }
    video.srcObject = null;
  }, [webRtcConnected, webRtcRemoteStream]);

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
    const sessionPath = `/chats/${encodeURIComponent(sessionId)}/remote-desktop/webrtc/sessions`;

    try {
      const createBody = await apiClient.call<{ sessionId?: string }>({
        method: 'POST',
        path: sessionPath,
        body: {
          streamId,
          streamType,
          ...(streamType === 'app' && appId ? { appId } : {}),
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
            ...(streamType === 'app' && appId ? { appId } : {}),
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
            path: `${sessionPath}/${encodeURIComponent(webRtcSessionIdRef.current)}/ice`,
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
        path: `${sessionPath}/${encodeURIComponent(webrtcSessionId)}/offer`,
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
            path: `${sessionPath}/${encodeURIComponent(webRtcSessionIdRef.current)}/events?role=viewer&since=${webRtcSinceRef.current}`,
            skipCache: true,
          });
          consecutivePollFailures = 0;
          const events = Array.isArray(payload?.events) ? payload.events : [];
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
    allowFrameFallback,
    fallbackToFrames,
    restartNonce,
    scheduleWebRtcRestart,
    sessionId,
    isCurrentWebRtcInstance,
    shouldUseDedicatedWebRtc,
    startFrameFallbackForCurrentStream,
    stopWebRtcViewer,
    streamId,
    webRtcRemoteCryptoReady,
    webRtcStateKey,
  ]);

  useEffect(() => {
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
    shouldUseDedicatedWebRtc,
    startWebRtcViewer,
    stopWebRtcViewer,
    webRtcClientActive,
    webRtcRemoteCryptoReady,
  ]);

  const handleVideoLoadedMetadata = useCallback(() => {
    const video = webRtcVideoRef.current;
    if (!video) {
      return;
    }
    const nextWidth = video.videoWidth || 0;
    const nextHeight = video.videoHeight || 0;
    setFrameImageNaturalSize(prev =>
      prev.width === nextWidth && prev.height === nextHeight
        ? prev
        : { width: nextWidth, height: nextHeight }
    );
  }, []);

  const convertToVideoCoordinates = useCallback(
    (clientX: number, clientY: number): InteractionCoordinateSet | null => {
      const media = webRtcVideoRef.current;
      if (!media) {
        return null;
      }

      const rect = media.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) {
        return null;
      }

      const relX = clientX - rect.left;
      const relY = clientY - rect.top;
      if (relX < 0 || relY < 0 || relX > rect.width || relY > rect.height) {
        return null;
      }

      const naturalWidth =
        currentFrame?.captureWidth ?? frameImageNaturalSize.width ?? media.videoWidth ?? rect.width;
      const naturalHeight =
        currentFrame?.captureHeight ??
        frameImageNaturalSize.height ??
        media.videoHeight ??
        rect.height;
      if (!naturalWidth || !naturalHeight) {
        return null;
      }

      const normalizedX = relX / rect.width;
      const normalizedY = relY / rect.height;
      const captureX = Math.min(Math.max(normalizedX * naturalWidth, 0), naturalWidth);
      const captureY = Math.min(Math.max(normalizedY * naturalHeight, 0), naturalHeight);

      const clampValue = (value: number, max: number) => Math.min(Math.max(value, 0), max);
      const coords: InteractionCoordinateSet = {};

      if (!currentFrame) {
        const directPoint = {
          x: Math.round(clampValue(captureX, naturalWidth)),
          y: Math.round(clampValue(captureY, naturalHeight)),
        };
        if (streamType === 'desktop') {
          coords.display = directPoint;
        } else if (streamType === 'app') {
          coords.window = directPoint;
        } else {
          coords.viewport = directPoint;
        }
        return coords;
      }

      const devicePixelRatio =
        typeof currentFrame.devicePixelRatio === 'number' && currentFrame.devicePixelRatio > 0
          ? currentFrame.devicePixelRatio
          : 1;
      const resolveDimension = (value?: number | null, fallback?: number): number => {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
          return value;
        }
        if (typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0) {
          return fallback;
        }
        return 0;
      };

      const viewportWidth = resolveDimension(
        currentFrame.viewportWidth,
        naturalWidth / devicePixelRatio
      );
      const viewportHeight = resolveDimension(
        currentFrame.viewportHeight,
        naturalHeight / devicePixelRatio
      );
      if (viewportWidth && viewportHeight) {
        coords.viewport = {
          x: Math.round(clampValue(captureX / devicePixelRatio, viewportWidth)),
          y: Math.round(clampValue(captureY / devicePixelRatio, viewportHeight)),
        };
      }

      const surfaceWidth = resolveDimension(
        currentFrame.displayBounds?.width,
        currentFrame.viewportWidth ?? naturalWidth
      );
      const surfaceHeight = resolveDimension(
        currentFrame.displayBounds?.height,
        currentFrame.viewportHeight ?? naturalHeight
      );
      if (surfaceWidth && surfaceHeight) {
        const rounded = {
          x: Math.round(clampValue((captureX / naturalWidth) * surfaceWidth, surfaceWidth)),
          y: Math.round(clampValue((captureY / naturalHeight) * surfaceHeight, surfaceHeight)),
        };

        if (streamType === 'desktop') {
          coords.display = rounded;
        } else if (streamType === 'app') {
          coords.window = rounded;
        }

        const offsetX =
          typeof currentFrame.displayBounds?.x === 'number' &&
          Number.isFinite(currentFrame.displayBounds.x)
            ? currentFrame.displayBounds.x
            : typeof currentFrame.offsetX === 'number'
              ? currentFrame.offsetX
              : undefined;
        const offsetY =
          typeof currentFrame.displayBounds?.y === 'number' &&
          Number.isFinite(currentFrame.displayBounds.y)
            ? currentFrame.displayBounds.y
            : typeof currentFrame.offsetY === 'number'
              ? currentFrame.offsetY
              : undefined;
        if (offsetX !== undefined || offsetY !== undefined) {
          coords.screen = {
            x: Math.round(rounded.x + (offsetX ?? 0)),
            y: Math.round(rounded.y + (offsetY ?? 0)),
          };
        }
      }

      return coords.viewport || coords.window || coords.display || coords.screen ? coords : null;
    },
    [currentFrame, frameImageNaturalSize.height, frameImageNaturalSize.width, streamType]
  );

  const resolveInteractionPoints = useCallback(
    (coordSet: InteractionCoordinateSet | null): ResolvedInteractionTarget => {
      if (!coordSet) {
        return { target: null, screen: null, coordinateSystem: 'screen' };
      }

      const screenPoint =
        coordSet.screen ?? coordSet.display ?? coordSet.window ?? coordSet.viewport ?? null;

      if (streamType === 'desktop') {
        if (desktopDisplayId != null && coordSet.display) {
          return {
            target: coordSet.display,
            screen: screenPoint,
            coordinateSystem: 'display',
          };
        }
        return {
          target: screenPoint,
          screen: screenPoint,
          coordinateSystem: 'screen',
        };
      }

      if (coordSet.window) {
        return {
          target: coordSet.window,
          screen: screenPoint,
          coordinateSystem: 'window',
        };
      }

      return {
        target: screenPoint,
        screen: screenPoint,
        coordinateSystem: 'screen',
      };
    },
    [desktopDisplayId, streamType]
  );

  const triggerInteractionClick = useCallback(
    (
      clientX: number,
      clientY: number,
      clickType: 'left' | 'double' | 'right',
      mouseEventType: 'click' | 'double_click' | 'right_click',
      button: number,
      reason: string
    ) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }

      const coords = convertToVideoCoordinates(clientX, clientY);
      const { target, screen, coordinateSystem } = resolveInteractionPoints(coords);
      if (!target) {
        return;
      }

      void interaction.click({
        x: target.x,
        y: target.y,
        clickType,
        reason,
        coordinateSystem,
      });

      onMouseEvent?.({
        x: screen?.x ?? target.x,
        y: screen?.y ?? target.y,
        button,
        type: mouseEventType,
      });
    },
    [convertToVideoCoordinates, interaction, isInteractive, onMouseEvent, resolveInteractionPoints]
  );

  const handleClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) return;
      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        return;
      }
      triggerInteractionClick(
        e.clientX,
        e.clientY,
        e.button === 2 ? 'right' : 'left',
        'click',
        e.button,
        'User click'
      );
    },
    [interaction.isReady, isInteractive, triggerInteractionClick]
  );

  const handleDoubleClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) return;
      triggerInteractionClick(
        e.clientX,
        e.clientY,
        'double',
        'double_click',
        e.button,
        'User double-click'
      );
    },
    [interaction.isReady, isInteractive, triggerInteractionClick]
  );

  const handleContextMenu = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) return;
      e.preventDefault();
      triggerInteractionClick(e.clientX, e.clientY, 'right', 'right_click', 2, 'User right-click');
    },
    [interaction.isReady, isInteractive, triggerInteractionClick]
  );

  const handleWheel = useCallback(
    (e: WheelEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) return;

      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const zoomFactor = e.deltaY > 0 ? 0.92 : 1.08;
        updateZoom(zoomRef.current * zoomFactor);
        return;
      }

      const coords = convertToVideoCoordinates(e.clientX, e.clientY);
      const { screen } = resolveInteractionPoints(coords);

      void interaction.scroll({
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        x: screen?.x,
        y: screen?.y,
      });

      onScrollEvent?.({
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        x: screen?.x ?? 0,
        y: screen?.y ?? 0,
      });
    },
    [
      convertToVideoCoordinates,
      interaction,
      isInteractive,
      onScrollEvent,
      resolveInteractionPoints,
      updateZoom,
    ]
  );

  const handleTouchStart = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }

      interactiveContainerRef.current?.focus();

      if (event.touches.length >= 2) {
        const [firstTouch, secondTouch] = Array.from(event.touches);
        if (!firstTouch || !secondTouch) {
          return;
        }
        activeTouchGestureRef.current = {
          kind: 'pinch',
          initialDistance: getTouchDistance(firstTouch, secondTouch),
          initialZoom: zoomRef.current,
        };
        event.preventDefault();
        return;
      }

      const firstTouch = event.touches[0];
      if (!firstTouch) {
        return;
      }
      activeTouchGestureRef.current = {
        kind: 'tap',
        startX: firstTouch.clientX,
        startY: firstTouch.clientY,
        moved: false,
      };
    },
    [interaction.isReady, isInteractive]
  );

  const handleTouchMove = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        return;
      }

      const activeGesture = activeTouchGestureRef.current;
      if (!activeGesture) {
        return;
      }

      if (activeGesture.kind === 'pinch') {
        if (event.touches.length < 2) {
          return;
        }
        const [firstTouch, secondTouch] = Array.from(event.touches);
        if (!firstTouch || !secondTouch) {
          return;
        }
        const nextDistance = getTouchDistance(firstTouch, secondTouch);
        if (nextDistance > 0 && activeGesture.initialDistance > 0) {
          updateZoom(activeGesture.initialZoom * (nextDistance / activeGesture.initialDistance));
        }
        event.preventDefault();
        return;
      }

      const firstTouch = event.touches[0];
      if (!firstTouch) {
        return;
      }
      const movement = Math.hypot(
        firstTouch.clientX - activeGesture.startX,
        firstTouch.clientY - activeGesture.startY
      );
      if (movement > 8) {
        activeTouchGestureRef.current = {
          ...activeGesture,
          moved: true,
        };
      }
    },
    [interaction.isReady, isInteractive, updateZoom]
  );

  const handleTouchEnd = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) {
        activeTouchGestureRef.current = null;
        return;
      }

      const activeGesture = activeTouchGestureRef.current;
      if (!activeGesture) {
        return;
      }

      if (event.touches.length >= 2) {
        const [firstTouch, secondTouch] = Array.from(event.touches);
        if (!firstTouch || !secondTouch) {
          return;
        }
        activeTouchGestureRef.current = {
          kind: 'pinch',
          initialDistance: getTouchDistance(firstTouch, secondTouch),
          initialZoom: zoomRef.current,
        };
        return;
      }

      if (activeGesture.kind === 'pinch') {
        activeTouchGestureRef.current = null;
        return;
      }

      const touch = event.changedTouches[0] ?? event.touches[0];
      if (touch && !activeGesture.moved) {
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 350);
        triggerInteractionClick(touch.clientX, touch.clientY, 'left', 'click', 0, 'User tap');
      }
      activeTouchGestureRef.current = null;
      event.preventDefault();
    },
    [interaction.isReady, isInteractive, triggerInteractionClick]
  );

  const handleTouchCancel = useCallback(() => {
    activeTouchGestureRef.current = null;
  }, []);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (!isInteractive || !interaction.isReady) return;

      const mappedSpecialKey = mapSpecialKeyFromKeyboardEvent(e.key);
      if (mappedSpecialKey && platformModifierKeys.has(mappedSpecialKey)) {
        return;
      }

      if (mappedSpecialKey) {
        e.preventDefault();
        void interaction.key({
          key: mappedSpecialKey,
          reason: 'User key press',
          modifiers: {
            shift: e.shiftKey || undefined,
            control: e.ctrlKey || undefined,
            option: e.altKey || undefined,
            command: e.metaKey || undefined,
          },
        });
      } else if (e.key.length === 1) {
        e.preventDefault();
        void interaction.type({ text: e.key });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        void interaction.type({ text: '\r' });
      } else if (e.key === 'Tab') {
        e.preventDefault();
        void interaction.type({ text: '\t' });
      }

      onKeyEvent?.({
        key: e.key,
        code: e.code,
        modifiers: {
          ctrl: e.ctrlKey,
          alt: e.altKey,
          shift: e.shiftKey,
          meta: e.metaKey,
        },
        type: 'key_down',
      });
    },
    [interaction, isInteractive, onKeyEvent, platformModifierKeys]
  );

  const handleTypeSubmit = useCallback(() => {
    const value = typeInput;
    if (!value || !interaction.isReady) {
      return;
    }
    if (pendingModifier) {
      if (value.length === 1) {
        void interaction.key({
          key: value,
          reason: 'User type from live stream key panel',
          modifiers: {
            command: pendingModifier === 'command' || undefined,
            option: pendingModifier === 'option' || pendingModifier === 'alt' || undefined,
            control: pendingModifier === 'control' || undefined,
            shift: pendingModifier === 'shift' || undefined,
          },
        });
      } else {
        void interaction.type({
          text: value,
          reason: `User type from live stream key panel (${pendingModifier})`,
        });
      }
      setTypeInput('');
      setPendingModifier(null);
      window.setTimeout(() => {
        typeInputRef.current?.focus();
      }, 0);
      return;
    }
    void interaction.type({
      text: value,
      reason: 'User type from live stream key panel',
    });
    setTypeInput('');
    window.setTimeout(() => {
      typeInputRef.current?.focus();
    }, 0);
  }, [interaction, pendingModifier, typeInput]);

  const handleReturnKeySubmit = useCallback(() => {
    if (!interaction.isReady) {
      return;
    }

    void interaction.key({
      key: 'enter',
      reason: 'User return key from live stream key panel',
      modifiers: {
        command: pendingModifier === 'command' || undefined,
        option: pendingModifier === 'option' || pendingModifier === 'alt' || undefined,
        control: pendingModifier === 'control' || undefined,
        shift: pendingModifier === 'shift' || undefined,
      },
    });
    setPendingModifier(null);
    window.setTimeout(() => {
      typeInputRef.current?.focus();
    }, 0);
  }, [interaction, pendingModifier]);

  const handleFixedKey = useCallback(
    (key: string) => {
      if (!interaction.isReady) return;
      if (['command', 'control', 'option', 'alt', 'shift', 'fn'].includes(key)) {
        setPendingModifier(key);
        return;
      }
      void interaction.key({
        key,
        reason: 'User fixed key from live stream key panel',
        modifiers: {
          command: pendingModifier === 'command' || undefined,
          option: pendingModifier === 'option' || pendingModifier === 'alt' || undefined,
          control: pendingModifier === 'control' || undefined,
          shift: pendingModifier === 'shift' || undefined,
        },
      });
      setPendingModifier(null);
    },
    [interaction, pendingModifier]
  );

  const windowIdsMatch = useCallback(
    (left: string | null | undefined, right: string | null | undefined) => {
      if (!left || !right) {
        return false;
      }
      if (left === right) {
        return true;
      }
      const leftNumeric = extractNumericId(left, { prefix: 'window' }) ?? extractNumericId(left);
      const rightNumeric = extractNumericId(right, { prefix: 'window' }) ?? extractNumericId(right);
      return leftNumeric != null && rightNumeric != null && leftNumeric === rightNumeric;
    },
    []
  );

  const findMatchingStream = useCallback(
    (nextAppId: string, nextWindowId?: string) => {
      const normalizedAppId = nextAppId.trim().toLowerCase();
      const candidates = availableStreamsRef.current;
      const byWindow = nextWindowId
        ? candidates.find(
            stream =>
              stream.appId?.toLowerCase() === normalizedAppId &&
              windowIdsMatch(String(stream.windowId ?? ''), nextWindowId)
          )
        : null;
      if (byWindow) return byWindow;
      return candidates.find(stream => stream.appId?.toLowerCase() === normalizedAppId) ?? null;
    },
    [windowIdsMatch]
  );

  const waitForStreamAndOpen = useCallback(
    async (nextAppId: string, nextWindowId?: string) => {
      if (!onOpenStream) {
        return;
      }
      const maxAttempts = 12;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const match = findMatchingStream(nextAppId, nextWindowId);
        if (match?.streamId && match?.sessionId) {
          onOpenStream(match.sessionId, match.streamId, 'header_apps');
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 300));
      }
    },
    [findMatchingStream, onOpenStream]
  );

  const fetchRemoteApps = useCallback(async () => {
    if (!sessionId || !agentId) return;
    setAppsLoading(true);
    setAppsError(null);
    try {
      const result = await p1_desktopTools.desktop(
        { action: 'list' } as any,
        'UI: List running desktop apps for stream switcher',
        {
          agentId,
          sessionId,
          source: 'user',
          userInitiated: true,
        }
      );
      if ((result as any)?.isError || (result as any)?.success === false) {
        throw new Error((result as any)?.error || 'Failed to list applications');
      }
      const apps = ((result as any)?.data?.apps ?? (result as any)?.apps ?? []) as Array<{
        appId?: string;
        appName?: string;
        name?: string;
        frontmost?: boolean;
        icon?: string | null;
        windows?: Array<{
          windowId?: string | number;
          id?: string | number;
          title?: string;
          isFrontmost?: boolean;
        }>;
      }>;
      const normalized = apps
        .filter(app => app?.appId || app?.appName || app?.name)
        .map(app => ({
          name: app.appName || app.name || app.appId || 'Unknown App',
          appId: app.appId || app.appName || app.name || 'unknown',
          frontmost: Boolean(app.frontmost),
          windows: (app.windows || [])
            .map(window => ({
              id: String(window.windowId ?? window.id ?? ''),
              title: window.title || '',
              isFrontmost: Boolean(window.isFrontmost),
            }))
            .filter(window => window.id.length > 0),
          icon: app.icon ?? null,
        }))
        .filter(app => app.windows.length > 0);
      setRemoteApps(normalized);
    } catch (error) {
      console.warn('[WebRTCLiveStreamWindow] Failed to fetch app list:', error);
      setAppsError('Unable to load applications.');
    } finally {
      setAppsLoading(false);
    }
  }, [agentId, sessionId]);

  const handleSwitchDesktop = useCallback(async () => {
    if (!sessionId || !agentId) return;
    setSwitchingStream(true);
    try {
      requestWebRtcRetryForStream(
        getWebRtcLiveStreamKey(
          sessionId,
          desktopDisplayId != null ? `display-${desktopDisplayId}` : 'display-1'
        )
      );
      setFallbackToFrames(false);
      await p1_desktopTools.desktop(
        {
          action: 'view',
          appId: 'desktop',
          ...(desktopDisplayId != null ? { display: desktopDisplayId } : { display: 1 }),
          visionMode: 'skip',
          fast: true,
          streamTransport: 'webrtc',
        } as any,
        'UI: Switch to desktop stream from stream header',
        {
          agentId,
          sessionId,
          source: 'user',
          userInitiated: true,
        }
      );
      await waitForStreamAndOpen(
        'desktop',
        desktopDisplayId != null ? `display-${desktopDisplayId}` : undefined
      );
      setShowAppsPanel(false);
    } catch (error) {
      console.warn('[WebRTCLiveStreamWindow] Failed to switch to desktop stream:', error);
    } finally {
      setSwitchingStream(false);
    }
  }, [agentId, desktopDisplayId, sessionId, waitForStreamAndOpen]);

  const handleSwitchAppWindow = useCallback(
    async (target: RemoteAppWindowTarget) => {
      if (!sessionId || !agentId) return;
      setSwitchingStream(true);
      try {
        requestWebRtcRetryForStream(getWebRtcLiveStreamKey(sessionId, target.windowId || null));
        setFallbackToFrames(false);
        const numericWindowId = extractNumericId(target.windowId, { prefix: 'window' });
        await p1_desktopTools.desktop(
          {
            action: 'view',
            appId: target.appId,
            ...(numericWindowId != null ? { windowId: numericWindowId } : {}),
            windowTitle: target.windowTitle || undefined,
            visionMode: 'skip',
            fast: true,
            streamTransport: 'webrtc',
          } as any,
          'UI: Switch app stream from stream header',
          {
            agentId,
            sessionId,
            source: 'user',
            userInitiated: true,
          }
        );
        await waitForStreamAndOpen(target.appId, target.windowId || undefined);
        setShowAppsPanel(false);
      } catch (error) {
        console.warn('[WebRTCLiveStreamWindow] Failed to switch app stream:', error);
      } finally {
        setSwitchingStream(false);
      }
    },
    [agentId, sessionId, waitForStreamAndOpen]
  );

  const handleFocusWindow = useCallback(async () => {
    if (!appId) {
      return;
    }

    if (appId === WELL_KNOWN_APP_IDS.DESKTOP) {
      try {
        await p1_desktopTools.desktop(
          {
            action: 'view',
            appId: 'desktop',
            ...(desktopDisplayId != null ? { display: desktopDisplayId } : {}),
            fast: true,
            visionMode: 'skip',
          },
          'UI: Focus desktop stream from live stream',
          {
            agentId,
            sessionId,
            source: 'user',
            userInitiated: true,
          }
        );
      } catch (error) {
        console.error('[WebRTCLiveStreamWindow] Failed to refocus desktop stream:', error);
      }
      return;
    }

    const focusDesktopChromeWindow = async () => {
      if (!isChromeAppId(appId)) {
        return;
      }

      const baseFocusArgs = { appId } as const;
      const titleFocusArgs =
        typeof windowName === 'string' && windowName.trim().length > 0
          ? { windowTitle: windowName.trim() }
          : undefined;

      const focusResult = await p1_desktopTools.desktop(
        {
          action: 'focus',
          ...baseFocusArgs,
          ...(titleFocusArgs ?? {}),
        } as const,
        'UI: Focus Chrome window from live stream',
        {
          agentId,
          sessionId,
          source: 'user',
          userInitiated: true,
        }
      );

      if (titleFocusArgs && focusResult.success === false) {
        await p1_desktopTools.desktop(
          {
            action: 'focus',
            ...baseFocusArgs,
          } as const,
          'UI: Focus Chrome window from live stream (fallback)',
          {
            agentId,
            sessionId,
            source: 'user',
            userInitiated: true,
          }
        );
      }
    };

    try {
      if (isExtensionBrowserStream) {
        if (browserTabId == null) {
          return;
        }
        await focusDesktopChromeWindow();
        await new Promise(resolve => setTimeout(resolve, 150));
        const switchResult = await p1_browserTools.browser(
          {
            action: 'switch_tab',
            tabId: browserTabId,
            ...(browserInteractionWindowId ? { windowId: browserInteractionWindowId } : {}),
          },
          'UI: Focus browser tab from live stream',
          {
            agentId,
            sessionId,
            source: 'user',
            userInitiated: true,
          }
        );
        if (switchResult.isError || switchResult.success === false) {
          await p1_desktopTools.desktop(
            {
              action: 'focus',
              appId,
            },
            'UI: Fallback Chrome focus after tab switch failure',
            {
              agentId,
              sessionId,
              source: 'user',
              userInitiated: true,
            }
          );
        }
        return;
      }
      const numericWindowId = extractNumericId(windowId, { prefix: 'window' });
      const focusSelectors = buildDesktopFocusSelectors({
        appId,
        appName,
        windowTitle: windowName,
        windowId: numericWindowId,
      });

      for (const selector of focusSelectors) {
        const result = await p1_desktopTools.desktop(
          {
            action: 'focus',
            ...selector,
          },
          'UI: Focus window from live stream',
          {
            agentId,
            sessionId,
            source: 'user',
            userInitiated: true,
          }
        );
        if (!result?.isError && result?.success !== false) {
          return;
        }
      }
    } catch (error) {
      console.error('[WebRTCLiveStreamWindow] Failed to focus window:', error);
    }
  }, [
    agentId,
    appId,
    browserInteractionWindowId,
    browserTabId,
    desktopDisplayId,
    isExtensionBrowserStream,
    sessionId,
    windowId,
    windowName,
  ]);

  const canFocusWindow = Boolean(appId && sessionId && agentId);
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
  const appWindowTargets = useMemo<RemoteAppWindowTarget[]>(() => {
    return remoteApps.flatMap(app =>
      app.windows.map(window => ({
        appId: app.appId,
        appName: app.name,
        windowId: window.id,
        windowTitle: window.title || app.name,
        isFrontmost: window.isFrontmost || app.frontmost,
      }))
    );
  }, [remoteApps]);

  const headerRightContent =
    !isPreview && isInteractive ? (
      <div className="relative flex items-center gap-1">
        <div className="relative">
          <button
            onClick={() => {
              setShowTypePanel(false);
              setShowAppsPanel(value => {
                const next = !value;
                if (next) {
                  void fetchRemoteApps();
                }
                return next;
              });
            }}
            className="p-1 hover:bg-slate-700 text-slate-300 hover:text-white rounded transition-colors text-xs font-semibold"
            title={t('liveStream.visualWindow.switchAppStreamTitle')}
          >
            <AppWindow className="h-4 w-4" />
          </button>
          {showAppsPanel ? (
            <div className="absolute right-0 top-8 z-40 w-80 max-h-80 overflow-auto rounded-lg border border-slate-700 bg-slate-900/95 p-2 shadow-2xl">
              <button
                onClick={() => void handleSwitchDesktop()}
                disabled={switchingStream}
                className="mb-2 flex w-full items-center justify-between rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 hover:bg-slate-700 disabled:opacity-60"
              >
                <span>{t('liveStream.visualWindow.desktop')}</span>
                {switchingStream ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              </button>
              {appsLoading ? (
                <div className="py-3 text-center text-xs text-slate-300">
                  {t('liveStream.visualWindow.loadingApps')}
                </div>
              ) : null}
              {appsError ? <div className="py-2 text-xs text-amber-200">{appsError}</div> : null}
              {!appsLoading && remoteApps.length === 0 && !appsError ? (
                <div className="py-3 text-center text-xs text-slate-400">
                  {t('liveStream.visualWindow.noAppWindowsAvailable')}
                </div>
              ) : null}
              <div className="flex flex-col gap-1">
                {appWindowTargets.map(target => (
                  <button
                    key={`${target.appId}:${target.windowId || target.windowTitle}`}
                    onClick={() => void handleSwitchAppWindow(target)}
                    disabled={switchingStream}
                    className="flex w-full items-center justify-between rounded border border-slate-700 bg-slate-800 px-2 py-1 text-left text-xs text-slate-100 hover:bg-slate-700 disabled:opacity-60"
                    title={`${target.appName} - ${target.windowTitle}`}
                  >
                    <span className="truncate">
                      {target.appName}
                      {target.windowTitle ? ` - ${target.windowTitle}` : ''}
                    </span>
                    {target.isFrontmost ? (
                      <span className="text-[10px] text-emerald-300">
                        {t('liveStream.visualWindow.active')}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
        <button
          onClick={() => {
            setShowAppsPanel(false);
            setShowTypePanel(value => !value);
          }}
          className="p-1 hover:bg-slate-700 text-slate-300 hover:text-white rounded transition-colors text-xs font-semibold"
          title={t('liveStream.visualWindow.typeAndKeysTitle')}
        >
          <Keyboard className="h-4 w-4" />
        </button>
        {showTypePanel ? (
          <div className="absolute right-0 top-8 z-40 w-72 rounded-lg border border-slate-700 bg-slate-900/95 p-2 shadow-2xl">
            <div className="mb-2 grid grid-cols-[repeat(13,minmax(0,1fr))] gap-1">
              <button
                onClick={() => handleFixedKey('escape')}
                className="rounded border border-slate-700 bg-slate-800 px-1 py-1 text-[10px] text-slate-100 hover:bg-slate-700"
              >
                Esc
              </button>
              {FUNCTION_KEYS.map(fnKey => (
                <button
                  key={fnKey}
                  onClick={() => handleFixedKey(fnKey.toLowerCase())}
                  className="rounded border border-slate-700 bg-slate-800 px-0.5 py-1 text-[10px] text-slate-100 hover:bg-slate-700"
                >
                  {fnKey}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              {pendingModifierLabel ? (
                <span className="inline-flex items-center rounded border border-sky-500/60 bg-sky-600/20 px-2 py-1 text-[11px] text-sky-100">
                  {pendingModifierLabel}+
                </span>
              ) : null}
              <input
                ref={typeInputRef}
                value={typeInput}
                onChange={e => setTypeInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleTypeSubmit();
                  }
                }}
                placeholder={
                  pendingModifierLabel
                    ? t('liveStream.visualWindow.typeWithModifierPlaceholder', {
                        modifier: pendingModifierLabel,
                      })
                    : t('liveStream.visualWindow.typeTextPlaceholder')
                }
                className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 outline-none focus:border-sky-500"
              />
              <button
                onClick={handleTypeSubmit}
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 hover:bg-slate-700"
              >
                {sendPreviewLabel}
              </button>
              <button
                onClick={handleReturnKeySubmit}
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 hover:bg-slate-700"
              >
                Return
              </button>
            </div>
            <div className="mt-2 grid grid-cols-5 gap-1">
              {modifierPanelRows.map(item => (
                <button
                  key={item.key}
                  onClick={() => handleFixedKey(item.key)}
                  className={`rounded border px-2 py-1 text-[11px] ${
                    pendingModifier === item.key
                      ? 'border-sky-500 bg-sky-600/20 text-sky-100'
                      : 'border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700'
                  }`}
                  title={item.key}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    ) : undefined;

  const containerClasses = isPreview
    ? `relative rounded-xl border border-slate-800/70 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl overflow-hidden flex flex-col${borderless ? ' h-full' : ''}`
    : 'flex flex-col overflow-visible rounded-xl border border-slate-800/70 max-h-[85vh]';

  if (!shouldUseDedicatedWebRtc || (fallbackToFrames && allowFrameFallback)) {
    return <VisualLiveStreamWindow {...props} />;
  }

  return (
    <WebRTCLiveStreamPlayer
      title={title}
      browserProfileId={browserProfileId}
      variant={variant}
      status={status}
      showControls={showControls}
      onClose={onClose}
      stream={event}
      rightContent={headerRightContent}
      onFocus={canFocusWindow ? handleFocusWindow : undefined}
      className={className}
      borderless={borderless}
      fitPreviewToContent={fitPreviewToContent}
      zIndex={zIndex}
      containerClasses={containerClasses}
      previewHeight={previewHeight}
      previewBodyHeight={previewBodyHeight}
      isPreview={isPreview}
      isInteractive={isInteractive}
      streamType={streamType}
      interactiveContainerRef={interactiveContainerRef}
      onClick={isInteractive ? handleClick : undefined}
      onPointerDown={isInteractive ? () => interactiveContainerRef.current?.focus() : undefined}
      onDoubleClick={isInteractive ? handleDoubleClick : undefined}
      onContextMenu={isInteractive ? handleContextMenu : undefined}
      onWheel={isInteractive ? handleWheel : undefined}
      onTouchStart={isInteractive ? handleTouchStart : undefined}
      onTouchMove={isInteractive ? handleTouchMove : undefined}
      onTouchEnd={isInteractive ? handleTouchEnd : undefined}
      onTouchCancel={isInteractive ? handleTouchCancel : undefined}
      onKeyDown={isInteractive ? handleKeyDown : undefined}
      webRtcConnected={webRtcConnected}
      webRtcRemoteStream={webRtcRemoteStream}
      webRtcBootstrapping={webRtcBootstrapping}
      webRtcUnavailableMessage={webRtcUnavailableMessage}
      webRtcVideoRef={webRtcVideoRef}
      onLoadedMetadata={handleVideoLoadedMetadata}
      zoom={zoom}
      latestAnnotationReason={latestAnnotation?.toolReason}
      showTimeline={showTimeline}
      visualFrames={visualFrames}
      onSelectFrame={onChangeStartFrame}
      onSelectLive={() => onChangeStartFrame?.(null)}
      formatTimestamp={formatTimestamp}
      footerText={footerText}
    />
  );
});
