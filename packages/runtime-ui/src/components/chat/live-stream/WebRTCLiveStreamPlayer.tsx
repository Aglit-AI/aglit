import { startOperationsTiming } from '../../../utils/operationsTiming';
import { ToolPillIcon } from '../shared/ToolPillIcon';
import { mobileNativeRuntimeBridge, isMobileNativeRuntimeView } from '../../../api/private-native-runtime';
import { SecureImage, resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
  type TouchEvent,
  type WheelEvent,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { AssignedDeviceSelectorHostContext } from './AssignedDeviceSelectorHostContext';
import { StreamAmbientBackdrop } from './StreamAmbientBackdrop';
import { StreamToolbarContext, useViewerBarSpace } from './useViewerBarSpace';
import { StreamViewerList } from './StreamViewerList';

import type { LiveStream, VisualFrame } from '@aglit-ai/types';
import { Ellipsis, GripVertical, Loader2, Maximize, Minimize, MousePointer2 } from 'lucide-react';

import { isNativeViewerHidden } from '../../../utils/mobileAppLifecycle';
import { detectMobileEmbed } from '../../../utils/mobileEmbed';
import { LiveStreamWindowFooter } from './LiveStreamWindowFooter';
import { MobileDraggableActionRail } from './MobileDraggableActionRail';
import { shouldUseEmbeddedDesktopFullBleedLayout } from './embeddedDesktopStreamActivation';
import type { LiveStreamWindowVariant } from './live-stream-props';
import { resolveLocalCursorCss, shouldRenderLocalCursorOverlay } from './localCursorOverlay';
import {
  resolveDesktopControlBannerPointerEventsClassName,
  resolveDesktopControlBannerTopClassName,
  isPhoneSizedStreamViewport,
  PHONE_STREAM_SAFE_AREA_BOTTOM,
  shouldRequestDesktopControlForActivation,
} from './mobileStreamControlLayout';
import {
  DEMO_DEVICE_HIRE_TEAM_CTA_LABEL,
  resolvePrimaryDesktopStreamBanner,
} from './remoteDesktopInputControl';
import type { RemoteDesktopInputControlUiState } from './remoteDesktopInputControl';
import { resolveTinyLandscapeContentGeometry } from './streamViewportGeometry';
import { shouldUseTinyLandscapeVisualStreamLayout } from './tinyLandscapeVisualStreamLayout';
import type { VisualStreamType } from './useVisualStreamInteraction';
import type { LocalCursorOverlayState } from './useWebRtcLiveStreamInteractions';
import {
  resolveContainedDesktopVideoGeometry,
  resolveStableDesktopSurfaceAspectRatio,
} from './webRtcDesktopSurfaceSizing';
import { getLatestVisualFramePath } from './webRtcLiveStreamPlayerFrames';
import {
  isRenderableWebRtcVideoSource,
  resolveWebRtcLiveStreamRenderState,
  shouldRevealWebRtcVideoSurface,
  shouldShowPreservedWebRtcFrame,
  shouldShowWebRtcFallbackFrame,
  shouldSuppressSnapshotFallbackStatus,
} from './webRtcLiveStreamRenderState';
import { isKeyboardCaptureEnterInputType } from './webRtcLiveStreamShared';
import {
  applyWebRtcMediaElementAudioState,
  recoverConnectedWebRtcVideoElement,
} from './webRtcMediaElementRecovery';
import {
  buildPreservedWebRtcFrameKey,
  readPreservedWebRtcFrame,
  rememberPreservedWebRtcFrame,
} from './webRtcPreservedFrameCache';
import { nativeDesktopPreviewRequested, observeNativeDesktopPreview, rememberNativeDesktopPreview, scheduleDesktopPreview } from './nativeDesktopPreviewFrame';

const isDesktopPlaceholderFrame = (streamType: string, video: HTMLVideoElement): boolean =>
  streamType === 'desktop' && video.videoWidth === 2 && video.videoHeight === 2;

type WebRTCLiveStreamPlayerProps = {
  deviceSelector?: ReactNode;
  fullscreenDeviceSelector?: ReactNode;
  collaborationOverlay?: ReactNode;
  variant?: LiveStreamWindowVariant;
  showControls?: boolean;
  stream: LiveStream;
  /** Exact owner and registered target of media; independent of the displayed stream ID. */
  mediaScopeKey?: string | null;
  deviceFrameKey?: string | null;
  onRetryConnection?: () => void;
  /** Replaces the Retry label, for example Reconnect after another viewer took control. */
  retryConnectionLabel?: string;
  /** Center the status notice over a preserved frame instead of tucking it at the bottom edge. */
  centerConnectionNotice?: boolean;
  nativeDesktopPreviewKey?: string | null;
  floatingRightContent?: ReactNode;
  fullscreenBackInHeader?: boolean;
  webAuthnPanel?: ReactNode;
  onBack?: () => void;
  className?: string;
  borderless?: boolean;
  forceWindowChrome?: boolean;
  fitPreviewToContent?: boolean;
  zIndex?: number;
  containerClasses: string;
  previewHeight: number;
  previewBodyHeight: number;
  isPreview: boolean;
  isInteractive: boolean;
  canUseEmbeddedDesktopInput: boolean;
  desktopInputControl?: RemoteDesktopInputControlUiState;
  onTakeDesktopControl?: () => void;
  isDemoComputer?: boolean;
  onAskMillyAboutHiring?: () => void;
  localCursorOverlay?: LocalCursorOverlayState;
  interactionBlocked?: boolean;
  suppressInteractionBlockedNotice?: boolean;
  streamType: VisualStreamType;
  interactiveContainerRef: RefObject<HTMLDivElement | null>;
  keyboardCaptureInputRef: RefObject<HTMLTextAreaElement | null>;
  onClick?: (event: MouseEvent<HTMLDivElement>) => void;
  onMouseDown?: (event: MouseEvent<HTMLDivElement>) => void;
  onMouseMove?: (event: MouseEvent<HTMLDivElement>) => void;
  onMouseLeave?: (event: MouseEvent<HTMLDivElement>) => void;
  onMouseUp?: (event: MouseEvent<HTMLDivElement>) => void;
  onPointerDown?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerEnter?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerLeave?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerMove?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerCancel?: (event: PointerEvent<HTMLDivElement>) => void;
  onLostPointerCapture?: (event: PointerEvent<HTMLDivElement>) => void;
  onDoubleClick?: (event: MouseEvent<HTMLDivElement>) => void;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
  onWheel?: (event: WheelEvent<HTMLDivElement>) => void;
  onTouchStart?: (event: TouchEvent<HTMLDivElement>) => void;
  onTouchMove?: (event: TouchEvent<HTMLDivElement>) => void;
  onTouchEnd?: (event: TouchEvent<HTMLDivElement>) => void;
  onTouchCancel?: (event: TouchEvent<HTMLDivElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  onKeyboardCaptureText?: (text: string) => void;
  onKeyboardCaptureKey?: (key: 'backspace' | 'enter') => void;
  /** Called when local files are dropped onto the interactive stream area.
   * Coordinates are client-relative to the container; caller converts + forwards to remote + attachments.
   */
  onDropFiles?: (files: File[], clientX: number, clientY: number) => void;
  /** Optional session key for wiring dropped remote files into the chat attachment composer. */
  attachmentSessionId?: string;
  webRtcConnected: boolean;
  webRtcRemoteStream: MediaStream | null;
  speakerAudioEnabled?: boolean;
  webRtcAudioWarnings?: string[];
  onAudioPlaybackBlocked?: () => void;
  webRtcBootstrapping: boolean;
  webRtcUnavailableMessage?: string | null;
  showNetworkHelp?: boolean;
  webRtcVideoRef: RefObject<HTMLVideoElement | null>;
  onLoadedMetadata: () => void;
  onRenderableVideo?: () => void;
  zoom: number;
  panOffset?: { x: number; y: number };
  suppressInternalLandscapeRotation?: boolean;
  manualLandscapeRotation?: boolean;
  suppressStatusOverlay?: boolean;
  latestAnnotationReason?: string | null;
  showTimeline: boolean;
  visualFrames: VisualFrame[];
  onSelectFrame?: (timestamp: number) => void;
  onSelectLive?: () => void;
  formatTimestamp: (timestamp: number) => string;
  footerText?: string | null;
  showFooter?: boolean;
  onToggleFullscreen?: () => void;
  onNativeFullscreenChange?: (isFullscreen: boolean) => void;
  isFullscreenOverride?: boolean;
  fullBleed?: boolean;
  mobileKeyboardPanelOpen?: boolean;
};

const renderCursorOverlayGlyph = (cursorOverlay: LocalCursorOverlayState): ReactNode => {
  const shape = cursorOverlay.cursorShape;
  if (shape === 'text') {
    return (
      <span className="absolute -left-[3px] -top-2 h-6 w-2">
        <span className="absolute left-[3px] top-0 h-6 w-[2px] aglit-media-cursor-fill shadow-[0_0_0_1px_rgba(0,0,0,0.9)]" />
        <span className="absolute left-0 top-0 h-[2px] w-2 aglit-media-cursor-fill shadow-[0_0_0_1px_rgba(0,0,0,0.9)]" />
        <span className="absolute bottom-0 left-0 h-[2px] w-2 aglit-media-cursor-fill shadow-[0_0_0_1px_rgba(0,0,0,0.9)]" />
      </span>
    );
  }
  if (shape === 'crosshair') {
    return (
      <span className="absolute -left-3 -top-3 h-6 w-6">
        <span className="absolute left-[11px] top-0 h-6 w-[2px] aglit-media-cursor-fill shadow-[0_0_0_1px_rgba(0,0,0,0.9)]" />
        <span className="absolute left-0 top-[11px] h-[2px] w-6 aglit-media-cursor-fill shadow-[0_0_0_1px_rgba(0,0,0,0.9)]" />
      </span>
    );
  }
  if (
    shape === 'ew-resize' ||
    shape === 'ns-resize' ||
    shape === 'nesw-resize' ||
    shape === 'nwse-resize' ||
    shape === 'move'
  ) {
    const rotationClass =
      shape === 'ns-resize'
        ? 'rotate-90'
        : shape === 'nesw-resize'
          ? '-rotate-45'
          : shape === 'nwse-resize'
            ? 'rotate-45'
            : '';
    return (
      <span
        className={`absolute -left-3 -top-3 flex h-6 w-6 items-center justify-center ${rotationClass}`}
      >
        <span className="h-[2px] w-5 aglit-media-cursor-fill shadow-[0_0_0_1px_rgba(0,0,0,0.9)]" />
        <span className="absolute left-0 h-0 w-0 border-y-[4px] border-r-[6px] border-y-transparent border-r-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)]" />
        <span className="absolute right-0 h-0 w-0 border-y-[4px] border-l-[6px] border-y-transparent border-l-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.9)]" />
      </span>
    );
  }
  if (shape === 'pointer' || shape === 'grab' || shape === 'grabbing') {
    return (
      <svg
        viewBox="0 0 24 24"
        className="absolute -left-1 -top-1 h-6 w-6 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]"
      >
        <path
          d="M8 11.5V4.75a1.25 1.25 0 1 1 2.5 0v6.75h.35V8.25a1.15 1.15 0 1 1 2.3 0v3.25h.35V9.35a1.15 1.15 0 1 1 2.3 0v3h.35v-1.7a1.15 1.15 0 1 1 2.3 0v4.1c0 4.2-2.35 6.5-6.05 6.5h-1.1c-2.2 0-3.75-.95-5-2.85L4.3 15.3a1.35 1.35 0 0 1 2.2-1.55L8 15.55z"
          fill="white"
          stroke="black"
          strokeLinejoin="round"
          strokeWidth="1.3"
        />
      </svg>
    );
  }
  if (shape === 'not-allowed') {
    return (
      <span className="absolute -left-3 -top-3 flex h-6 w-6 items-center justify-center rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.9)]">
        <span className="h-[2px] w-5 rotate-45 aglit-media-cursor-fill shadow-[0_0_0_1px_rgba(0,0,0,0.9)]" />
      </span>
    );
  }
  return (
    <svg
      viewBox="0 0 24 24"
      className="absolute -left-0.5 -top-0.5 h-5 w-5 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]"
    >
      <path
        d="M4 2.5 18.5 13 12 14.25 15.5 21 12.75 22.4 9.25 15.8 4 20.2z"
        fill="white"
        stroke="black"
        strokeLinejoin="round"
        strokeWidth="1.4"
      />
    </svg>
  );
};

const toPositiveNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;

const aspectRatioMismatch = (
  first: { width: number; height: number } | null,
  second: { width: number; height: number } | null
): boolean => {
  if (!first || !second || first.height <= 0 || second.height <= 0) {
    return false;
  }
  const firstRatio = first.width / first.height;
  const secondRatio = second.width / second.height;
  return Math.abs(firstRatio - secondRatio) / secondRatio > 0.03;
};

const hasLiveVideoTrack = (stream: MediaStream | null | undefined): boolean =>
  Boolean(stream?.getVideoTracks().some(track => track.readyState === 'live'));

const getMediaPlayErrorName = (error: unknown): string | null =>
  error && typeof error === 'object' && 'name' in error
    ? String((error as { name?: unknown }).name)
    : null;

const getMediaPlayErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const isMediaReloadAbortError = (error: unknown): boolean => {
  if (getMediaPlayErrorName(error) !== 'AbortError') {
    return false;
  }
  return /interrupted by (a new load request|a call to load\(\)|a call to pause\(\))/i.test(
    getMediaPlayErrorMessage(error)
  );
};

const resolveMobileLandscapeActionRailSide = (): 'left' | 'right' => {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return 'right';
  }
  const cutoutSide = document.documentElement.dataset.aglitNativeCutoutSide;
  if (cutoutSide === 'right') return 'left';
  if (cutoutSide === 'left') return 'right';
  const screenAngle = window.screen?.orientation?.angle;
  const legacyAngle = Number(
    (window as typeof window & { orientation?: number }).orientation ?? screenAngle ?? 0
  );
  const normalizedAngle = ((legacyAngle % 360) + 360) % 360;
  return normalizedAngle === 270 ? 'left' : 'right';
};

export const WebRTCLiveStreamPlayer = memo(function WebRTCLiveStreamPlayer({
  variant = 'full',
  showControls = true,
  stream,
  mediaScopeKey,
  deviceFrameKey,
  onRetryConnection,
  retryConnectionLabel,
  centerConnectionNotice = false,
  nativeDesktopPreviewKey,
  floatingRightContent,
  fullscreenBackInHeader = false,
  webAuthnPanel,
  deviceSelector,
  fullscreenDeviceSelector,
  collaborationOverlay,
  onBack,
  className,
  borderless = false,
  forceWindowChrome = false,
  fitPreviewToContent = false,
  zIndex,
  containerClasses,
  previewHeight,
  previewBodyHeight,
  isPreview,
  isInteractive,
  canUseEmbeddedDesktopInput,
  desktopInputControl,
  onTakeDesktopControl,
  isDemoComputer = false,
  onAskMillyAboutHiring,
  localCursorOverlay,
  interactionBlocked = false,
  suppressInteractionBlockedNotice = false,
  streamType,
  interactiveContainerRef,
  keyboardCaptureInputRef,
  onClick,
  onMouseDown,
  onMouseMove,
  onMouseLeave,
  onMouseUp,
  onPointerDown,
  onPointerEnter,
  onPointerLeave,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onLostPointerCapture,
  onDoubleClick,
  onContextMenu,
  onWheel,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
  onTouchCancel,
  onKeyDown,
  onKeyboardCaptureText,
  onKeyboardCaptureKey,
  onDropFiles,
  webRtcConnected,
  webRtcRemoteStream,
  speakerAudioEnabled = false,
  webRtcAudioWarnings,
  onAudioPlaybackBlocked,
  webRtcBootstrapping,
  webRtcUnavailableMessage,
  showNetworkHelp = false,
  webRtcVideoRef,
  onLoadedMetadata,
  onRenderableVideo,
  zoom,
  panOffset = { x: 0, y: 0 },
  suppressInternalLandscapeRotation = false,
  manualLandscapeRotation = false,
  suppressStatusOverlay = false,
  showTimeline,
  visualFrames,
  onSelectFrame,
  onSelectLive,
  formatTimestamp,
  footerText,
  showFooter = true,
  onToggleFullscreen,
  onNativeFullscreenChange,
  isFullscreenOverride = false,
  fullBleed = false,
  mobileKeyboardPanelOpen = false,
}: WebRTCLiveStreamPlayerProps) {
  const { t } = useTypedTranslation();
  const deviceSelectorHost = useContext(AssignedDeviceSelectorHostContext);
  const mobileClient = detectMobileEmbed();
  const hideWindowChrome = !isPreview && streamType === 'desktop' && !forceWindowChrome;
  const useStableDesktopMediaSurface = streamType === 'desktop' && !isPreview;
  const shouldRenderSyntheticCursorOverlay = shouldRenderLocalCursorOverlay(
    localCursorOverlay,
    isInteractive
  );
  const localCursorCss = resolveLocalCursorCss(localCursorOverlay, isInteractive);
  useEffect(() => {
    const node = interactiveContainerRef.current;
    if (!node || !isInteractive) {
      return;
    }

    const handleNativeWheel = (event: globalThis.WheelEvent) => {
      onWheel?.(event as unknown as WheelEvent<HTMLDivElement>);
    };
    const handleNativeTouchStart = (event: globalThis.TouchEvent) => {
      onTouchStart?.(event as unknown as TouchEvent<HTMLDivElement>);
    };
    const handleNativeTouchMove = (event: globalThis.TouchEvent) => {
      onTouchMove?.(event as unknown as TouchEvent<HTMLDivElement>);
    };
    const handleNativeTouchEnd = (event: globalThis.TouchEvent) => {
      onTouchEnd?.(event as unknown as TouchEvent<HTMLDivElement>);
    };
    const handleNativeTouchCancel = (event: globalThis.TouchEvent) => {
      onTouchCancel?.(event as unknown as TouchEvent<HTMLDivElement>);
    };

    node.addEventListener('wheel', handleNativeWheel, { passive: false });
    node.addEventListener('touchstart', handleNativeTouchStart, { passive: false });
    node.addEventListener('touchmove', handleNativeTouchMove, { passive: false });
    node.addEventListener('touchend', handleNativeTouchEnd, { passive: false });
    node.addEventListener('touchcancel', handleNativeTouchCancel, { passive: false });
    return () => {
      node.removeEventListener('wheel', handleNativeWheel);
      node.removeEventListener('touchstart', handleNativeTouchStart);
      node.removeEventListener('touchmove', handleNativeTouchMove);
      node.removeEventListener('touchend', handleNativeTouchEnd);
      node.removeEventListener('touchcancel', handleNativeTouchCancel);
    };
  }, [
    interactiveContainerRef,
    isInteractive,
    onTouchCancel,
    onTouchEnd,
    onTouchMove,
    onTouchStart,
    onWheel,
  ]);
  const basePreservedFrameKey = buildPreservedWebRtcFrameKey(stream.sessionId, stream.streamId);
  // A device frame key is already scoped to account, device and cache epoch, so the
  // last frame shows during an employee switch while the new connection authenticates.
  const preservedFrameKey = deviceFrameKey ??
    (mediaScopeKey && basePreservedFrameKey ? JSON.stringify([mediaScopeKey, basePreservedFrameKey]) : null);
  const preservedFrameKeyRef = useRef(preservedFrameKey);
  const videoFrameKeyRef = useRef(preservedFrameKey);
  preservedFrameKeyRef.current = preservedFrameKey;
  const [renderableVideoSource, setRenderableVideoSource] = useState<MediaStream | null>(null);
  const [renderSurfaceSize, setRenderSurfaceSize] = useState<{
    width: number;
    height: number;
  } | null>(() => {
    const cached = readPreservedWebRtcFrame(preservedFrameKey);
    return cached ? { width: cached.width, height: cached.height } : null;
  });
  const [surfaceViewportSize, setSurfaceViewportSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number } | null>(() =>
    typeof window === 'undefined' ? null : { width: window.innerWidth, height: window.innerHeight }
  );
  // Phone-sized viewers (phone browser or app, portrait or landscape) keep the desktop actions
  // at the bottom of the viewer, within thumb reach. Desktop-width layouts keep them at the top.
  const phoneSizedViewer = isPhoneSizedStreamViewport(viewportSize, mobileClient);
  // Inline phone viewers place their actions at the bottom only where the composer docks along
  // the bottom (the phone layout and the app); null keeps the wide layout's top placement.
  const [bottomOverlayInset, setBottomOverlayInset] = useState<number | null>(null);
  const [mobileLandscapeActionRailSide, setMobileLandscapeActionRailSide] = useState<
    'left' | 'right'
  >(resolveMobileLandscapeActionRailSide);
  const [webRtcVideoElement, setWebRtcVideoElement] = useState<HTMLVideoElement | null>(null);
  const [lastDecodedFrame, setLastDecodedFrame] = useState<{
    key: string;
    dataUrl: string;
  } | null>(null);
  const lastDecodedFrameDataUrl =
    preservedFrameKey && lastDecodedFrame?.key === preservedFrameKey
      ? lastDecodedFrame.dataUrl
      : null;
  // Restore the scoped frame before the first paint following a tab switch.
  useLayoutEffect(() => {
    const cached = readPreservedWebRtcFrame(preservedFrameKey);
    setLastDecodedFrame(preservedFrameKey && cached ? {
      key: preservedFrameKey,
      dataUrl: cached.dataUrl,
    } : null);
    if (cached) {
      setRenderSurfaceSize({ width: cached.width, height: cached.height });
      return;
    }
    setRenderSurfaceSize(null);
  }, [preservedFrameKey]);

  const preserveCurrentVideoFrame = useCallback((video: HTMLVideoElement): void => {
    const captureKey = videoFrameKeyRef.current;
    if (
      !captureKey ||
      captureKey !== preservedFrameKeyRef.current ||
      video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
      !video.videoWidth ||
      !video.videoHeight ||
      isDesktopPlaceholderFrame(streamType, video)
    ) {
      return;
    }
    try {
      const maxWidth = 1280;
      const scale = Math.min(1, maxWidth / video.videoWidth);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) return;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
      rememberPreservedWebRtcFrame(captureKey, {
        dataUrl,
        width: video.videoWidth,
        height: video.videoHeight,
      });
      setLastDecodedFrame({ key: captureKey, dataUrl });
    } catch (error) {
      console.warn('[WebRTCLiveStreamPlayer] Failed to preserve the last decoded frame:', error);
    }
  }, [streamType]);
  const playerRootRef = useRef<HTMLDivElement | null>(null);
  const surfaceViewportRef = useRef<HTMLDivElement | null>(null);
  const lastFullscreenPointerActivationRef = useRef(0);
  const speakerAudioEnabledRef = useRef(speakerAudioEnabled);
  const mediaPlaySequenceRef = useRef(0);
  const decodedVideoSourceRef = useRef<MediaStream | null>(null);
  const nativePreviewSourceOwnerRef = useRef<{ source: MediaStream; key: string } | null>(null);
  useEffect(() => {
    const key = nativeDesktopPreviewKey, source = webRtcRemoteStream;
    if (!key || !source || !webRtcConnected || streamType !== 'desktop') return;
    const previous = nativePreviewSourceOwnerRef.current;
    // A connection/epoch change cannot relabel a retained old decoded stream.
    // Wait for the new admitted RTC MediaStream rather than borrowing its pixels.
    if (previous?.source === source && previous.key !== key) return;
    if (previous?.source !== source) nativePreviewSourceOwnerRef.current = { source, key };
    // Publish as soon as the first real frame is decoded, even for a brief tab visit.
    if (renderableVideoSource !== source) return;
    const canvas = document.createElement('canvas');
    const publish = () => {
      const video = webRtcVideoRef.current;
      const demand = nativeDesktopPreviewRequested(key);
      observeNativeDesktopPreview('sample', key, { binding: true, demand,
        decoded: decodedVideoSourceRef.current === source,
        current: Boolean(video?.srcObject === source && videoFrameKeyRef.current === preservedFrameKeyRef.current),
      });
      if (document.visibilityState === 'hidden' || !demand ||
          !video || video.srcObject !== source || decodedVideoSourceRef.current !== source ||
          videoFrameKeyRef.current !== preservedFrameKeyRef.current ||
          video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight ||
          !source.getVideoTracks().some(track => track.readyState === 'live' && !track.muted)) return;
      try {
        const scale = Math.min(1, 320 / video.videoWidth, 240 / video.videoHeight);
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        const context = canvas.getContext('2d'); if (!context) return;
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        rememberNativeDesktopPreview(key, canvas.toDataURL('image/jpeg', 0.75));
      } catch { /* An unavailable decoded frame never starts another capture. */ }
    };
    return scheduleDesktopPreview(key, publish);
  }, [nativeDesktopPreviewKey, renderableVideoSource, webRtcConnected, webRtcRemoteStream, webRtcVideoRef, streamType]);
  const foregroundMediaRecoveryInFlightRef = useRef(false);
  const foregroundMediaRecoveryTimerRef = useRef<number | null>(null);

  const attachWebRtcVideoSource = useCallback(
    (video: HTMLVideoElement, remoteStream: MediaStream): boolean => {
      if (isNativeViewerHidden() || video.srcObject === remoteStream) {
        return false;
      }
      if (video.srcObject) {
        preserveCurrentVideoFrame(video);
      }
      decodedVideoSourceRef.current = null;
      setRenderableVideoSource(null);
      mediaPlaySequenceRef.current += 1;
      video.srcObject = remoteStream;
      videoFrameKeyRef.current = preservedFrameKeyRef.current;
      return true;
    },
    [preserveCurrentVideoFrame]
  );

  const clearWebRtcVideoSource = useCallback((video: HTMLVideoElement): void => {
    if (!video.srcObject) {
      return;
    }
    decodedVideoSourceRef.current = null;
    setRenderableVideoSource(null);
    mediaPlaySequenceRef.current += 1;
    video.srcObject = null;
  }, []);

  const playWebRtcMediaElement = useCallback(
    (
      video: HTMLVideoElement,
      warningMessage: string,
      context: Record<string, unknown> = {}
    ): void => {
      if (isNativeViewerHidden() || typeof video.play !== 'function') {
        return;
      }
      const playSequence = mediaPlaySequenceRef.current;
      const expectedSrcObject = video.srcObject;
      const handleFailure = (error: unknown) => {
        const sourceChanged =
          mediaPlaySequenceRef.current !== playSequence || video.srcObject !== expectedSrcObject;
        const errorName = getMediaPlayErrorName(error);
        const errorMessage = getMediaPlayErrorMessage(error);
        const details = {
          ...context,
          speakerAudioEnabled: speakerAudioEnabledRef.current,
          error: errorMessage,
          errorName,
        };
        if (sourceChanged && isMediaReloadAbortError(error)) {
          console.debug('[WebRTCLiveStreamWindow] Ignored interrupted WebRTC media play request:', {
            ...details,
            sourceChanged,
          });
          return;
        }
        if (!sourceChanged && errorName === 'NotAllowedError' && speakerAudioEnabledRef.current) {
          // Audible autoplay can be denied after asynchronous renegotiation.
          // Keep desktop video moving while the control resets for a user retry.
          applyWebRtcMediaElementAudioState(video, false);
          try {
            void video.play().catch(error => {
              console.warn('[WebRTCLiveStreamPlayer] Muted playback retry failed:', error);
            });
          } catch (error) {
            console.warn('[WebRTCLiveStreamPlayer] Muted playback retry failed:', error);
          }
          onAudioPlaybackBlocked?.();
        }
        console.warn(warningMessage, details);
      };
      try {
        void video.play().catch(handleFailure);
      } catch (error) {
        handleFailure(error);
      }
    },
    [onAudioPlaybackBlocked]
  );

  const [isFullscreen, setIsFullscreen] = useState(false);

  const toggleFullScreen = useCallback(async () => {
    const leavingFullscreen = isFullscreen || isFullscreenOverride;
    const mobile = isMobileNativeRuntimeView() ? mobileNativeRuntimeBridge() : null;
    if (!leavingFullscreen && mobile?.openComputer) {
      window.dispatchEvent(new CustomEvent('aglit:native-desktop-return-to-chat'));
      await mobile.openComputer();
      return;
    }
    if (onToggleFullscreen) {
      onToggleFullscreen();
      return;
    }
    const el = playerRootRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch (err) {
      // ignore permission or not supported errors
      console.warn('[WebRTCLiveStreamPlayer] Fullscreen toggle failed', err);
    }
  }, [isFullscreen, isFullscreenOverride, onToggleFullscreen]);

  useEffect(() => {
    const handleFsChange = () => {
      const nextIsFullscreen =
        !!document.fullscreenElement && document.fullscreenElement === playerRootRef.current;
      setIsFullscreen(nextIsFullscreen);
      onNativeFullscreenChange?.(nextIsFullscreen);
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, [onNativeFullscreenChange]);

  useEffect(() => {
    if (!mobileClient || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }
    const updateRailSide = () => {
      setMobileLandscapeActionRailSide(resolveMobileLandscapeActionRailSide());
    };
    const observer = new MutationObserver(updateRailSide);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-aglit-native-cutout-side'],
    });
    updateRailSide();
    const settleTimer = window.setTimeout(updateRailSide, 250);
    window.addEventListener('resize', updateRailSide);
    window.addEventListener('orientationchange', updateRailSide);
    window.screen?.orientation?.addEventListener?.('change', updateRailSide);
    return () => {
      observer.disconnect();
      window.clearTimeout(settleTimer);
      window.removeEventListener('resize', updateRailSide);
      window.removeEventListener('orientationchange', updateRailSide);
      window.screen?.orientation?.removeEventListener?.('change', updateRailSide);
    };
  }, [mobileClient]);

  const handleFullscreenButtonEvent = useCallback(
    (
      event:
        | MouseEvent<HTMLButtonElement>
        | PointerEvent<HTMLButtonElement>
        | TouchEvent<HTMLButtonElement>
    ) => {
      event.preventDefault();
      event.stopPropagation();
      if ('pointerId' in event || event.type === 'touchend') {
        lastFullscreenPointerActivationRef.current = Date.now();
      } else if (Date.now() - lastFullscreenPointerActivationRef.current < 750) {
        return;
      }
      void toggleFullScreen();
    },
    [toggleFullScreen]
  );

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const updateViewportSize = () => {
      const width = window.visualViewport?.width ?? window.innerWidth;
      const height = window.visualViewport?.height ?? window.innerHeight;
      setViewportSize(previous =>
        previous?.width === width && previous?.height === height ? previous : { width, height }
      );
    };
    updateViewportSize();
    window.addEventListener('resize', updateViewportSize);
    window.visualViewport?.addEventListener('resize', updateViewportSize);
    window.visualViewport?.addEventListener('scroll', updateViewportSize);
    return () => {
      window.removeEventListener('resize', updateViewportSize);
      window.visualViewport?.removeEventListener('resize', updateViewportSize);
      window.visualViewport?.removeEventListener('scroll', updateViewportSize);
    };
  }, []);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const viewport = surfaceViewportRef.current;
    if (!viewport || streamType !== 'desktop' || isPreview) {
      setSurfaceViewportSize(null);
      return;
    }

    const updateSize = () => {
      // Contain sizing fits the content box: padding (desktop chat actions and
      // windowed chats) must not be counted as room for the frame.
      const rect = viewport.getBoundingClientRect();
      const style = window.getComputedStyle(viewport);
      const width = Math.round(rect.width - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0));
      const height = Math.round(rect.height - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0));
      setSurfaceViewportSize(previous =>
        previous?.width === width && previous?.height === height
          ? previous
          : width > 0 && height > 0
            ? { width, height }
            : null
      );
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [isPreview, streamType]);

  const metadataSurfaceSize = useMemo(() => {
    if (streamType !== 'desktop') {
      return null;
    }
    const streamDisplayBounds = (stream as LiveStream & { displayBounds?: unknown }).displayBounds;
    if (streamDisplayBounds && typeof streamDisplayBounds === 'object') {
      const bounds = streamDisplayBounds as Record<string, unknown>;
      const width = toPositiveNumber(bounds.width);
      const height = toPositiveNumber(bounds.height);
      if (width && height) {
        return { width, height };
      }
    }
    const streamFrames = Array.isArray(stream.frames) ? stream.frames : [];
    const latestFrame = [...streamFrames].reverse().find(frame => {
      const candidate = frame as
        | {
            type?: unknown;
            displayBounds?: unknown;
            viewportWidth?: unknown;
            captureWidth?: unknown;
          }
        | null
        | undefined;
      return (
        candidate?.type === 'visual' ||
        Boolean(candidate?.displayBounds) ||
        toPositiveNumber(candidate?.viewportWidth) !== null ||
        toPositiveNumber(candidate?.captureWidth) !== null
      );
    }) as
      | (VisualFrame & {
          displayBounds?: { width?: unknown; height?: unknown } | null;
          viewportWidth?: unknown;
          viewportHeight?: unknown;
          captureWidth?: unknown;
          captureHeight?: unknown;
        })
      | undefined;
    if (!latestFrame) {
      return null;
    }
    const width =
      toPositiveNumber(latestFrame.displayBounds?.width) ??
      toPositiveNumber(latestFrame.viewportWidth) ??
      toPositiveNumber(latestFrame.captureWidth);
    const height =
      toPositiveNumber(latestFrame.displayBounds?.height) ??
      toPositiveNumber(latestFrame.viewportHeight) ??
      toPositiveNumber(latestFrame.captureHeight);
    return width && height ? { width, height } : null;
  }, [stream, stream.frames, streamType]);

  const shouldUseMetadataSurfaceBeforeVideo =
    streamType === 'desktop' && renderSurfaceSize == null && metadataSurfaceSize != null;
  const shouldRenderInMetadataAspect =
    streamType === 'desktop' && aspectRatioMismatch(renderSurfaceSize, metadataSurfaceSize);
  const effectiveRenderSurfaceSize =
    (shouldUseMetadataSurfaceBeforeVideo || shouldRenderInMetadataAspect) && metadataSurfaceSize
      ? metadataSurfaceSize
      : renderSurfaceSize;
  const encodedFrameCropStyle =
    shouldRenderInMetadataAspect &&
    !useStableDesktopMediaSurface &&
    renderSurfaceSize &&
    metadataSurfaceSize
      ? {
          height: '100%',
          width: `${(renderSurfaceSize.width / metadataSurfaceSize.width) * 100}%`,
          maxWidth: 'none',
        }
      : null;
  const mediaTransformStyle =
    zoom !== 1 || panOffset.x !== 0 || panOffset.y !== 0
      ? {
          transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoom})`,
          transformOrigin: 'center',
        }
      : null;

  useEffect(() => {
    decodedVideoSourceRef.current = null;
    setRenderableVideoSource(null);
  }, [stream.sessionId, stream.streamId]);

  const measureVideoWithLatestProps = useCallback(
    (decodedFrameObserved = false) => {
      const video = webRtcVideoElement ?? webRtcVideoRef.current;
      if (!video) {
        return;
      }
      const attachedSource = video.srcObject as MediaStream | null;
      if (attachedSource !== webRtcRemoteStream || !attachedSource) {
        return;
      }
      const { videoWidth: width, videoHeight: height } = video;
      if (isDesktopPlaceholderFrame(streamType, video)) {
        decodedVideoSourceRef.current = null;
        setRenderableVideoSource(null);
        return;
      }
      const hasDimensions = width > 0 && height > 0;
      onLoadedMetadata();
      if (decodedFrameObserved && hasDimensions) {
        decodedVideoSourceRef.current = attachedSource;
      }
      const hasDecodedVideoFrames = decodedVideoSourceRef.current === attachedSource;
      const renderable =
        hasDimensions &&
        video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
        hasDecodedVideoFrames;
      if (renderable) {
        onRenderableVideo?.();
      }
      const hasAttachedLiveVideoTrack = hasLiveVideoTrack(video.srcObject as MediaStream | null);
      setRenderableVideoSource(previous => {
        if (renderable) {
          return attachedSource;
        }
        return previous === attachedSource && hasAttachedLiveVideoTrack ? previous : null;
      });
      if (hasDimensions) {
        setRenderSurfaceSize(prev =>
          prev?.width === width && prev?.height === height ? prev : { width, height }
        );
      }
      if (video.paused) {
        applyWebRtcMediaElementAudioState(video, speakerAudioEnabledRef.current);
        playWebRtcMediaElement(
          video,
          '[WebRTCLiveStreamWindow] Failed to resume WebRTC media element:'
        );
      }
    },
    [
      onLoadedMetadata,
      onRenderableVideo,
      playWebRtcMediaElement,
      interactiveContainerRef,
      stream.sessionId,
      streamType,
      webRtcRemoteStream,
      webRtcVideoElement,
      webRtcVideoRef,
    ]
  );
  // The media subscriptions below must stay attached for the lifetime of a
  // stream. Parent callbacks (onLoadedMetadata, onRenderableVideo) are not
  // stable, so depending on the measurement callback directly tore down and
  // re-registered every listener, ResizeObserver, rAF and 120 ms timer on each
  // render, which `timeupdate` itself triggered several times per second,
  // even in hidden tabs. Route through a ref so only stream identity changes
  // resubscribe.
  const latestVideoMeasurementRef = useRef(measureVideoWithLatestProps);
  latestVideoMeasurementRef.current = measureVideoWithLatestProps;
  const handleVideoMeasurement = useCallback((decodedFrameObserved = false) => {
    latestVideoMeasurementRef.current(decodedFrameObserved);
  }, []);

  useEffect(() => {
    // A replacement MediaStream can expose a live video track before it has
    // decoded a frame. Reset readiness for every stream identity change so a
    // previously-renderable stream cannot make the new (still blank) video
    // opaque and cover the preserved/snapshot fallback underneath it.
    decodedVideoSourceRef.current = null;
    setRenderableVideoSource(null);
  }, [webRtcRemoteStream]);

  // An employee switch remounts this player. Keep its last frame for the switch back,
  // before the media element leaves the document.
  const preserveOnUnmountRef = useRef<() => void>(() => undefined);
  preserveOnUnmountRef.current = () => {
    const video = webRtcVideoRef.current ?? webRtcVideoElement;
    if (!video?.srcObject) return;
    try {
      preserveCurrentVideoFrame(video);
    } finally {
      // A handoff can keep the peer alive. Stop playback on the outgoing element.
      mediaPlaySequenceRef.current += 1;
      video.muted = true;
      video.pause();
      video.srcObject = null;
    }
  };
  useLayoutEffect(() => () => preserveOnUnmountRef.current(), []);

  useEffect(() => {
    if (webRtcConnected && !webRtcBootstrapping) {
      return;
    }
    const video = webRtcVideoElement ?? webRtcVideoRef.current;
    if (video) {
      preserveCurrentVideoFrame(video);
    }
  }, [
    preserveCurrentVideoFrame,
    webRtcBootstrapping,
    webRtcConnected,
    webRtcVideoElement,
    webRtcVideoRef,
  ]);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const onBackground = () => {
      const releasePlayer = isNativeViewerHidden();
      if (!releasePlayer && document.visibilityState !== 'hidden') return;
      const video = webRtcVideoRef.current ?? webRtcVideoElement;
      if (!video?.srcObject) return;
      preserveCurrentVideoFrame(video);
      // The WebView can suspend before React propagates the peer shutdown
      // to the media element. Release its audio and video in the same event.
      if (releasePlayer) {
        video.pause();
        clearWebRtcVideoSource(video);
      }
    };
    document.addEventListener('visibilitychange', onBackground);
    window.addEventListener('pagehide', onBackground);
    window.addEventListener('aglitMobileAppStateChange', onBackground);
    if (isNativeViewerHidden()) onBackground();
    return () => {
      document.removeEventListener('visibilitychange', onBackground);
      window.removeEventListener('pagehide', onBackground);
      window.removeEventListener('aglitMobileAppStateChange', onBackground);
    };
  }, [clearWebRtcVideoSource, preserveCurrentVideoFrame, webRtcVideoElement, webRtcVideoRef]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    const resetRecovery = () => {
      if (foregroundMediaRecoveryTimerRef.current !== null) {
        window.clearTimeout(foregroundMediaRecoveryTimerRef.current);
        foregroundMediaRecoveryTimerRef.current = null;
      }
      foregroundMediaRecoveryInFlightRef.current = false;
    };
    const recoverForegroundMedia = () => {
      if (isNativeViewerHidden()) {
        resetRecovery();
        return;
      }
      if (document.visibilityState === 'hidden' || foregroundMediaRecoveryInFlightRef.current) {
        return;
      }
      foregroundMediaRecoveryInFlightRef.current = true;
      const recovery = recoverConnectedWebRtcVideoElement({
        connected: webRtcConnected,
        onDecodedFrame: () => {
          resetRecovery();
          handleVideoMeasurement(true);
        },
        onPlayError: error => {
          console.warn(
            '[WebRTCLiveStreamWindow] Failed to recover WebRTC media element after foregrounding:',
            error
          );
        },
        remoteStream: webRtcRemoteStream,
        speakerAudioEnabled: speakerAudioEnabledRef.current,
        video: webRtcVideoElement ?? webRtcVideoRef.current,
      });
      if (!recovery.attempted) {
        foregroundMediaRecoveryInFlightRef.current = false;
        return;
      }
      foregroundMediaRecoveryTimerRef.current = window.setTimeout(() => {
        foregroundMediaRecoveryTimerRef.current = null;
        foregroundMediaRecoveryInFlightRef.current = false;
      }, 2_000);
      if (recovery.reattached) {
        decodedVideoSourceRef.current = null;
        setRenderableVideoSource(null);
      }
    };

    // Uncovering a retained WebView need not change document visibility or focus.
    const onNativeStateChange = (event: Event) => {
      if ((event as CustomEvent<{ state: string }>).detail?.state === 'active') {
        recoverForegroundMedia();
      } else if (isNativeViewerHidden()) {
        resetRecovery();
      }
    };
    window.addEventListener('aglitMobileAppStateChange', onNativeStateChange);
    document.addEventListener('visibilitychange', recoverForegroundMedia);
    window.addEventListener('pageshow', recoverForegroundMedia);
    window.addEventListener('focus', recoverForegroundMedia);
    return () => {
      resetRecovery();
      window.removeEventListener('aglitMobileAppStateChange', onNativeStateChange);
      document.removeEventListener('visibilitychange', recoverForegroundMedia);
      window.removeEventListener('pageshow', recoverForegroundMedia);
      window.removeEventListener('focus', recoverForegroundMedia);
    };
  }, [
    handleVideoMeasurement,
    webRtcConnected,
    webRtcRemoteStream,
    webRtcVideoElement,
    webRtcVideoRef,
  ]);

  useEffect(() => {
    if (!webRtcRemoteStream) {
      return;
    }
    const video = webRtcVideoElement ?? webRtcVideoRef.current;
    if (!video) {
      return;
    }

    let disposed = false;
    let videoFrameCallbackId: number | null = null;
    const requestVideoFrameCallback = (
      video as HTMLVideoElement & {
        requestVideoFrameCallback?: (callback: () => void) => number;
        cancelVideoFrameCallback?: (handle: number) => void;
      }
    ).requestVideoFrameCallback;
    const cancelVideoFrameCallback = (
      video as HTMLVideoElement & {
        cancelVideoFrameCallback?: (handle: number) => void;
      }
    ).cancelVideoFrameCallback;

    const measure = () => {
      if (!disposed) {
        handleVideoMeasurement();
      }
    };
    const measureDecodedFrame = () => {
      if (!disposed) {
        handleVideoMeasurement(true);
      }
    };
    const scheduleFirstDecodedFrameMeasurement = () => {
      if (disposed || typeof requestVideoFrameCallback !== 'function') {
        return;
      }
      videoFrameCallbackId = requestVideoFrameCallback.call(video, () => {
        videoFrameCallbackId = null;
        // This effect can subscribe before React's separate source-attachment
        // effect replaces an older MediaStream. Do not spend our one decoded
        // frame signal on that old source or the new stream can remain healthy
        // and playing behind opacity: 0 forever.
        if (video.srcObject !== webRtcRemoteStream || isDesktopPlaceholderFrame(streamType, video)) {
          scheduleFirstDecodedFrameMeasurement();
          return;
        }
        measureDecodedFrame();
      });
    };

    measure();
    // We only need a decoded-frame callback to make the newly attached stream
    // renderable. Running this callback for every video frame needlessly invokes
    // React state setters and reachability reporting at the stream frame rate.
    // Resolution and lifecycle changes continue to arrive through the media
    // events and ResizeObserver below.
    scheduleFirstDecodedFrameMeasurement();
    const rafId = window.requestAnimationFrame(measure);
    const delayedTimer = window.setTimeout(measure, 120);
    const fallbackIntervalId =
      typeof requestVideoFrameCallback === 'function' ? null : window.setInterval(measure, 1_000);

    const handleTrackUpdate = () => {
      measure();
    };
    const videoTracks = webRtcRemoteStream.getVideoTracks();
    videoTracks.forEach(track => {
      track.addEventListener('mute', handleTrackUpdate);
      track.addEventListener('unmute', handleTrackUpdate);
      track.addEventListener('ended', handleTrackUpdate);
    });

    video.addEventListener('resize', measure);
    video.addEventListener('loadedmetadata', measure);
    video.addEventListener('loadeddata', measureDecodedFrame);
    video.addEventListener('canplay', measureDecodedFrame);
    video.addEventListener('playing', measure);
    // Playback progress is only a fallback for first-frame readiness. Once
    // decoded, media events and ResizeObserver already cover changes.
    const onProgress = () => {
      if (decodedVideoSourceRef.current !== webRtcRemoteStream || video.paused ||
          isDesktopPlaceholderFrame(streamType, video)) measureDecodedFrame();
    };
    video.addEventListener('timeupdate', onProgress);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      observer.observe(video);
      if (interactiveContainerRef.current) {
        observer.observe(interactiveContainerRef.current);
      }
    }

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(delayedTimer);
      if (fallbackIntervalId !== null) {
        window.clearInterval(fallbackIntervalId);
      }
      if (videoFrameCallbackId !== null && typeof cancelVideoFrameCallback === 'function') {
        cancelVideoFrameCallback.call(video, videoFrameCallbackId);
      }
      videoTracks.forEach(track => {
        track.removeEventListener('mute', handleTrackUpdate);
        track.removeEventListener('unmute', handleTrackUpdate);
        track.removeEventListener('ended', handleTrackUpdate);
      });
      video.removeEventListener('resize', measure);
      video.removeEventListener('loadedmetadata', measure);
      video.removeEventListener('loadeddata', measureDecodedFrame);
      video.removeEventListener('canplay', measureDecodedFrame);
      video.removeEventListener('playing', measure);
      video.removeEventListener('timeupdate', onProgress);
      observer?.disconnect();
    };
  }, [
    handleVideoMeasurement,
    interactiveContainerRef,
    webRtcRemoteStream,
    webRtcVideoElement,
    webRtcVideoRef,
  ]);

  useEffect(() => {
    const video = webRtcVideoElement ?? webRtcVideoRef.current;
    if (!video) {
      return;
    }

    if (webRtcRemoteStream) {
      if (attachWebRtcVideoSource(video, webRtcRemoteStream)) {
        const audioTracks = webRtcRemoteStream.getAudioTracks();
        console.log('[WebRTCLiveStreamWindow] Attached remote stream to video element', {
          trackCount: webRtcRemoteStream.getTracks().length,
          audioTrackCount: audioTracks.length,
          audioTracks: audioTracks.map(track => ({
            enabled: track.enabled,
            muted: track.muted,
            readyState: track.readyState,
            settings: typeof track.getSettings === 'function' ? track.getSettings() : null,
          })),
          active: webRtcRemoteStream.active,
        });
        if (audioTracks.length === 0) {
          console.warn(
            '[WebRTCLiveStreamWindow] Remote stream has no audio tracks; speaker playback cannot produce sound',
            {
              trackCount: webRtcRemoteStream.getTracks().length,
              videoTrackCount: webRtcRemoteStream.getVideoTracks().length,
              active: webRtcRemoteStream.active,
            }
          );
        }
      }
      applyWebRtcMediaElementAudioState(video, speakerAudioEnabledRef.current);
      playWebRtcMediaElement(
        video,
        '[WebRTCLiveStreamWindow] Failed to play WebRTC media element:'
      );
      return;
    }

    preserveCurrentVideoFrame(video);
    clearWebRtcVideoSource(video);
  }, [
    attachWebRtcVideoSource,
    clearWebRtcVideoSource,
    playWebRtcMediaElement,
    preserveCurrentVideoFrame,
    webRtcRemoteStream,
    webRtcVideoElement,
    webRtcVideoRef,
  ]);

  useEffect(() => {
    speakerAudioEnabledRef.current = speakerAudioEnabled;
    const video = webRtcVideoElement ?? webRtcVideoRef.current;
    if (!video) {
      return;
    }
    applyWebRtcMediaElementAudioState(video, speakerAudioEnabled);
    if (speakerAudioEnabled && video.paused) {
      playWebRtcMediaElement(video, '[WebRTCLiveStreamWindow] Remote audio playback was blocked:', {
        sessionId: stream.sessionId ?? null,
        streamId: stream.streamId ?? null,
      });
    }
  }, [
    playWebRtcMediaElement,
    speakerAudioEnabled,
    stream.sessionId,
    stream.streamId,
    webRtcVideoElement,
    webRtcVideoRef,
  ]);

  const setPrimaryVideoRef = useCallback(
    (node: HTMLVideoElement | null) => {
      (webRtcVideoRef as unknown as { current: HTMLVideoElement | null }).current = node;
      setWebRtcVideoElement(node);
      if (!node) {
        mediaPlaySequenceRef.current += 1;
        return;
      }
      if (node) {
        applyWebRtcMediaElementAudioState(node, speakerAudioEnabledRef.current);
        node.playsInline = true;
        node.setAttribute('playsinline', 'true');
        node.setAttribute('webkit-playsinline', 'true');
      }
      if (webRtcRemoteStream && attachWebRtcVideoSource(node, webRtcRemoteStream)) {
        applyWebRtcMediaElementAudioState(node, speakerAudioEnabledRef.current);
        playWebRtcMediaElement(
          node,
          '[WebRTCLiveStreamWindow] Failed to play WebRTC media element:'
        );
      }
    },
    [attachWebRtcVideoSource, playWebRtcMediaElement, webRtcRemoteStream, webRtcVideoRef]
  );

  const hasLiveRemoteVideoTrack = hasLiveVideoTrack(webRtcRemoteStream);
  const hasConnectedRemoteVideoTrack = Boolean(webRtcRemoteStream) && hasLiveRemoteVideoTrack;
  const hasRenderableVideo = isRenderableWebRtcVideoSource({
    renderableSource: renderableVideoSource,
    remoteStream: webRtcRemoteStream,
  });
  const shouldRevealVideoSurface = shouldRevealWebRtcVideoSurface({
    webRtcConnected,
    webRtcBootstrapping,
    hasRenderableVideo,
  });
  const showPreservedDecodedFrame = shouldShowPreservedWebRtcFrame({
    hasPreservedFrame: Boolean(lastDecodedFrameDataUrl),
    webRtcConnected,
    webRtcBootstrapping,
    hasRenderableVideo,
  });
  const firstFrameTiming = useRef<ReturnType<typeof startOperationsTiming>>(undefined);
  useEffect(() => {
    if (isPreview) return;
    firstFrameTiming.current = startOperationsTiming('stream_first_frame', 30_000);
    return () => firstFrameTiming.current?.cancel();
  }, [isPreview, mediaScopeKey]);
  useEffect(() => {
    if (shouldRevealVideoSurface) firstFrameTiming.current?.finish('healthy');
  }, [shouldRevealVideoSurface, isPreview, mediaScopeKey]);
  const prefersConnectedVideoSurface = shouldRevealVideoSurface;

  const { waitingForDecodedVideo } =
    resolveWebRtcLiveStreamRenderState({
      hasConnectedRemoteVideoTrack,
      hasRenderableVideo,
    });
  const fallbackVisualFrames = useMemo(
    () =>
      (Array.isArray(stream.frames) ? stream.frames : []).filter(
        (frame): frame is VisualFrame =>
          Boolean(frame) && (frame as { type?: unknown }).type === 'visual'
      ),
    [stream.frames]
  );
  const fallbackFramePath = useMemo(
    () => getLatestVisualFramePath(fallbackVisualFrames),
    [fallbackVisualFrames]
  );
  const fallbackFrameSrc = useMemo(() => {
    if (!fallbackFramePath) {
      return null;
    }
    return (
      resolveSessionAssetSrc([fallbackFramePath], {
        hostFileContext: {
          employeeId: stream.employeeId,
          sessionId: stream.sessionId,
        },
      }) ?? fallbackFramePath
    );
  }, [fallbackFramePath, stream.employeeId, stream.sessionId]);
  const showFallbackFrame = shouldShowWebRtcFallbackFrame({
    latestFramePath: fallbackFramePath,
    hasConnectedRemoteVideoTrack,
    hasRenderableVideo,
  });

  const renderSurfaceAspectRatio =
    effectiveRenderSurfaceSize &&
    effectiveRenderSurfaceSize.width > 0 &&
    effectiveRenderSurfaceSize.height > 0
      ? `${effectiveRenderSurfaceSize.width} / ${effectiveRenderSurfaceSize.height}`
      : undefined;
  const stableDesktopSurfaceAspectRatio =
    useStableDesktopMediaSurface && renderSurfaceAspectRatio
      ? resolveStableDesktopSurfaceAspectRatio(renderSurfaceAspectRatio, effectiveRenderSurfaceSize)
      : undefined;
  const isFullscreenLike = isFullscreen || isFullscreenOverride;
  const fullscreenMediaLayout = useRef<{ video: HTMLVideoElement; fullscreen: boolean; bounds: DOMRect } | null>(null);
  const canScaleFullscreenMedia = !mediaTransformStyle && !encodedFrameCropStyle;
  useLayoutEffect(() => {
    const video = webRtcVideoElement;
    if (streamType !== 'desktop' || isMobileNativeRuntimeView() || !shouldRevealVideoSurface || !video) {
      fullscreenMediaLayout.current = null;
      return;
    }
    const previous = fullscreenMediaLayout.current;
    const bounds = video.getBoundingClientRect();
    const updateBounds = () => {
      fullscreenMediaLayout.current = { video, fullscreen: isFullscreenLike, bounds: video.getBoundingClientRect() };
    };
    fullscreenMediaLayout.current = { video, fullscreen: isFullscreenLike, bounds };
    let animation: Animation | undefined;
    if (previous?.video === video && previous.fullscreen !== isFullscreenLike && typeof video.animate === 'function') {
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const canScale = isFullscreenLike && !reducedMotion && canScaleFullscreenMedia &&
        previous.bounds.width > 0 && previous.bounds.height > 0 && bounds.width > 0 && bounds.height > 0;
      const scale = canScale ? Math.min(1, previous.bounds.width / bounds.width, previous.bounds.height / bounds.height) : 1;
      const translateX = previous.bounds.left + previous.bounds.width / 2 - bounds.left - bounds.width / 2;
      const translateY = previous.bounds.top + previous.bounds.height / 2 - bounds.top - bounds.height / 2;
      animation = video.animate(
        canScale && (scale !== 1 || translateX !== 0 || translateY !== 0)
          ? [{ translate: `${translateX}px ${translateY}px`, scale }, { translate: '0 0', scale: 1 }]
          : [{ opacity: 0.94 }, { opacity: 1 }],
        { duration: reducedMotion ? 120 : 220, easing: 'ease-out' },
      );
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (animation?.playState !== 'running') updateBounds();
    });
    observer?.observe(video);
    return () => {
      observer?.disconnect();
      animation?.cancel();
    };
  }, [canScaleFullscreenMedia, isFullscreenLike, shouldRevealVideoSurface, streamType, webRtcVideoElement]);
  const desktopControlBanner =
    (streamType === 'desktop' || Boolean(desktopInputControl))
      ? resolvePrimaryDesktopStreamBanner({
          canTakeControl: Boolean(onTakeDesktopControl),
          connected: Boolean(webRtcConnected),
          state: desktopInputControl,
          isDemoComputer,
        })
      : { viewerCount: 0, viewerEmails: [], showTakeControl: false, warning: null, compactWarning: null, demoWarning: null, showAskMillyCta: false };
  useEffect(() => {
    if (!isFullscreenLike || typeof document === 'undefined') {
      return;
    }
    document.documentElement.classList.add('aglit-stream-fullscreen-active');
    document.body.classList.add('aglit-stream-fullscreen-active');
    return () => {
      document.documentElement.classList.remove('aglit-stream-fullscreen-active');
      document.body.classList.remove('aglit-stream-fullscreen-active');
    };
  }, [isFullscreenLike]);
  const usesViewportFullscreen = isFullscreenLike && !(isFullscreenOverride && onToggleFullscreen);
  // The visual viewport shrinks when the keyboard opens and can briefly retain
  // portrait dimensions during rotation. Use the layout viewport to decide
  // whether the phone itself is landscape.
  const isPhysicalLandscapeViewport =
    mobileClient && typeof window !== 'undefined' && window.innerWidth > window.innerHeight;
  const dockMediaAboveMobileKeyboardPanel =
    mobileClient && isFullscreenLike && !isPhysicalLandscapeViewport && mobileKeyboardPanelOpen;
  const isMobileDesktopStreamSurface = mobileClient && streamType === 'desktop' && !isPreview;
  const shouldUseFullBleedDesktopSurface = fullBleed && streamType === 'desktop' && !isPreview;
  const shouldUseTinyLandscapeStreamLayout = shouldUseTinyLandscapeVisualStreamLayout({
    suppressInternalLandscapeRotation:
      suppressInternalLandscapeRotation || !manualLandscapeRotation || isPhysicalLandscapeViewport,
    mobileClient,
    isFullscreenLike,
    isPreview,
    streamType,
    viewportSize,
  });
  const shouldUseMobileDesktopFullBleed =
    isMobileDesktopStreamSurface && !suppressInternalLandscapeRotation;
  // Compact embedded streams use a full-bleed layout, but surface interactions
  // must remain remote input. Fullscreen is available through the explicit
  // expand control so a user's first click can focus the remote target.
  const useEmbeddedDesktopFullBleedLayout =
    !mobileClient &&
    shouldUseEmbeddedDesktopFullBleedLayout({
      hasParentFullscreenToggle: Boolean(onToggleFullscreen),
      isFullscreenLike,
      isPreview,
      streamType,
      viewportSize,
    });
  const shouldRotateMobileFullscreenLayout =
    mobileClient && shouldUseTinyLandscapeStreamLayout && isFullscreenLike;
  const useDesktopBottomActionRail = isFullscreenLike && (!mobileClient || streamType === 'desktop');
  const hasSeparateMobileActionRail =
    mobileClient && Boolean(floatingRightContent) && !useDesktopBottomActionRail;
  const [minimizedActionsOpen, setMinimizedActionsOpen] = useState(false);
  const showMinimizedActions = !isFullscreenLike && !isPreview && showControls && Boolean(floatingRightContent);
  useEffect(() => {
    if (!showMinimizedActions) {
      setMinimizedActionsOpen(false);
    }
  }, [showMinimizedActions]);
  const fullscreenActionRailWidth = hasSeparateMobileActionRail ? 48 : 0;
  const mobilePortraitActionRailHeight =
    'calc(3.5rem + max(var(--aglit-native-safe-area-bottom, 0px), env(safe-area-inset-bottom, 0px)))';
  const mobileLandscapeCutoutInset =
    mobileLandscapeActionRailSide === 'left'
      ? 'max(var(--aglit-native-safe-area-right, 0px), env(safe-area-inset-right, 0px))'
      : 'max(var(--aglit-native-safe-area-left, 0px), env(safe-area-inset-left, 0px))';
  const fullscreenMediaViewportStyle = isFullscreenLike
    ? shouldRotateMobileFullscreenLayout
      ? usesViewportFullscreen
        ? {
            height: '100dvh',
            minHeight: '100dvh',
            width: '100dvw',
          }
        : {
            height: '100%',
            minHeight: '100%',
            width: '100%',
            maxWidth: '100%',
          }
      : usesViewportFullscreen
        ? hasSeparateMobileActionRail
          ? {
              height: isPhysicalLandscapeViewport
                ? '100dvh'
                : `calc(100dvh - ${mobilePortraitActionRailHeight})`,
              minHeight: 0,
              width: isPhysicalLandscapeViewport
                ? `calc(100dvw - 48px - ${mobileLandscapeCutoutInset})`
                : '100dvw',
            }
          : {
              height: '100dvh',
              minHeight: 0,
              width: '100dvw',
            }
        : hasSeparateMobileActionRail
          ? {
              height: isPhysicalLandscapeViewport
                ? '100%'
                : `calc(100% - ${mobilePortraitActionRailHeight})`,
              minHeight: 0,
              width: isPhysicalLandscapeViewport
                ? `calc(100% - 48px - ${mobileLandscapeCutoutInset})`
                : '100%',
              maxWidth: isPhysicalLandscapeViewport
                ? `calc(100% - 48px - ${mobileLandscapeCutoutInset})`
                : '100%',
            }
          : {
              height: '100%',
              minHeight: 0,
              width: '100%',
              maxWidth: '100%',
            }
    : null;
  const alignedFullscreenMediaViewportStyle =
    fullscreenMediaViewportStyle &&
    hasSeparateMobileActionRail &&
    isPhysicalLandscapeViewport &&
    mobileLandscapeActionRailSide === 'left'
      ? { ...fullscreenMediaViewportStyle, marginLeft: '48px' }
      : fullscreenMediaViewportStyle &&
          hasSeparateMobileActionRail &&
          isPhysicalLandscapeViewport &&
          mobileLandscapeActionRailSide === 'right'
        ? { ...fullscreenMediaViewportStyle, marginLeft: mobileLandscapeCutoutInset }
        : fullscreenMediaViewportStyle;
  const tinyLandscapeContentGeometry = viewportSize
    ? resolveTinyLandscapeContentGeometry(
        viewportSize,
        fullscreenActionRailWidth,
        shouldRotateMobileFullscreenLayout ? 'overlay-bottom' : 'vertical'
      )
    : null;
  // getBoundingClientRect() reports the post-transform dimensions of the interactive
  // surface. Contain sizing happens inside its unrotated coordinate space, so using
  // that measurement after a quarter-turn swaps the axes and shrinks the desktop.
  const stableDesktopSurfaceViewportSize =
    shouldUseTinyLandscapeStreamLayout && tinyLandscapeContentGeometry
      ? {
          width: tinyLandscapeContentGeometry.width,
          height: tinyLandscapeContentGeometry.height,
        }
      : surfaceViewportSize;
  const stableDesktopSurfaceGeometry =
    useStableDesktopMediaSurface && stableDesktopSurfaceAspectRatio && effectiveRenderSurfaceSize
      ? resolveContainedDesktopVideoGeometry(
          effectiveRenderSurfaceSize,
          stableDesktopSurfaceViewportSize
        )
      : null;
  const stableDesktopSurfaceContainedSize = stableDesktopSurfaceGeometry?.renderedBox ?? null;
  const desktopActionBarRef = useRef<HTMLDivElement>(null);
  const desktopActionGripRef = useRef<HTMLButtonElement>(null);
  const desktopActionDragRef = useRef<{ pointerId: number; startX: number; startY: number; offsetX: number; offsetY: number } | null>(null);
  // v2: offsets are relative to the bottom-centre start (v1 was relative to the top right).
  const desktopActionPositionKey = 'aglit.fullscreenDesktopControls.offset.v2';
  const [savedDesktopActionOffset, setSavedDesktopActionOffset] = useState<{ x: number; y: number } | null>(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(desktopActionPositionKey) ?? 'null');
      return Number.isFinite(saved?.x) && Number.isFinite(saved?.y) ? saved : null;
    } catch {
      return null;
    }
  });
  const desktopActionOffsetX = savedDesktopActionOffset?.x ?? 0;
  const desktopActionOffsetY = savedDesktopActionOffset?.y ?? 0;
  // Desktop actions always start bottom centre; viewers can drag them elsewhere.
  const desktopActionsStartTopRight = false as boolean;
  const canMoveDesktopActions = useDesktopBottomActionRail && !mobileClient && !phoneSizedViewer && streamType === 'desktop' &&
    !manualLandscapeRotation && showControls && !isPreview && Boolean(floatingRightContent);
  const desktopActionsMoved = desktopActionOffsetX !== 0 || desktopActionOffsetY !== 0;
  const showDesktopActionGrip = canMoveDesktopActions;

  useEffect(() => {
    desktopActionDragRef.current = null;
  }, [canMoveDesktopActions, stream.streamId]);

  useEffect(() => {
    if (!savedDesktopActionOffset) return;
    try {
      window.localStorage.setItem(desktopActionPositionKey, JSON.stringify(savedDesktopActionOffset));
    } catch {}
  }, [desktopActionPositionKey, savedDesktopActionOffset]);

  // A saved place that is no longer inside the stream (a smaller window) goes back to the start.
  useLayoutEffect(() => {
    if (!savedDesktopActionOffset) return;
    const rootRect = playerRootRef.current?.getBoundingClientRect();
    const barRect = desktopActionBarRef.current?.getBoundingClientRect();
    if (!rootRect || !barRect || rootRect.width === 0 || barRect.width === 0) return;
    if (barRect.left < rootRect.left - 1 || barRect.right > rootRect.right + 1 ||
        barRect.top < rootRect.top - 1 || barRect.bottom > rootRect.bottom + 1) {
      setSavedDesktopActionOffset(null);
      try { window.localStorage.removeItem(desktopActionPositionKey); } catch { /* storage unavailable */ }
    }
  });
  const moveDesktopActions = useCallback((nextX: number, nextY: number) => {
    const rootRect = playerRootRef.current?.getBoundingClientRect();
    const barRect = desktopActionBarRef.current?.getBoundingClientRect();
    if (!rootRect || !barRect) return;
    const originLeft = barRect.left - desktopActionOffsetX;
    const originTop = barRect.top - desktopActionOffsetY;
    const railRight = desktopActionGripRef.current?.getBoundingClientRect().right ?? barRect.right;
    const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
    setSavedDesktopActionOffset({
      x: clamp(nextX, rootRect.left - originLeft, rootRect.right - railRight + desktopActionOffsetX),
      y: clamp(nextY, rootRect.top + 20 - originTop, rootRect.bottom - originTop - barRect.height),
    });
  }, [desktopActionOffsetX, desktopActionOffsetY]);
  const tinyLandscapeContentStyle =
    shouldUseTinyLandscapeStreamLayout && tinyLandscapeContentGeometry
      ? shouldRotateMobileFullscreenLayout
        ? {
            position: 'fixed' as const,
            flex: 'none',
            width: '100dvh',
            minWidth: '100dvh',
            maxWidth: '100dvh',
            height: '100dvw',
            minHeight: '100dvw',
            maxHeight: '100dvw',
            left: '50dvw',
            top: '50dvh',
            transform: 'translate(-50%, -50%) rotate(90deg)',
            transformOrigin: 'center center',
          }
        : {
            position: 'absolute' as const,
            width: `${tinyLandscapeContentGeometry.width}px`,
            height: `${tinyLandscapeContentGeometry.height}px`,
            left: `${tinyLandscapeContentGeometry.left}px`,
            top: `${tinyLandscapeContentGeometry.top}px`,
            transform: 'translate(-50%, -50%) rotate(90deg)',
            transformOrigin: 'center center',
          }
      : null;
  const suppressSnapshotFallbackStatus = shouldSuppressSnapshotFallbackStatus({
    showFallbackFrame,
    hasConnectedRemoteVideoTrack,
    webRtcUnavailableMessage,
  });
  // A decoded track may still be hidden during negotiation. Keep the phone
  // status visible until the video itself is visible, even if a track exists.
  const phoneDesktop = phoneSizedViewer && streamType === 'desktop';
  const effectiveSuppressStatusOverlay =
    suppressSnapshotFallbackStatus ||
    (!phoneDesktop && hasRenderableVideo && (suppressStatusOverlay || mobileClient));
  const showStatusOverlay =
    !effectiveSuppressStatusOverlay && !isPreview && !shouldRevealVideoSurface;
  const [slowConnection, setSlowConnection] = useState(false);
  useEffect(() => {
    setSlowConnection(false);
    if (streamType !== 'desktop' || !showStatusOverlay || webRtcUnavailableMessage) return;
    const timer = window.setTimeout(() => setSlowConnection(true), 5000);
    return () => window.clearTimeout(timer);
  }, [streamType, showStatusOverlay, webRtcUnavailableMessage, mediaScopeKey, preservedFrameKey]);
  // Touch, pen, mouse and trackpad each fire several events per press; run Retry or Reconnect once.
  const retryActivatedAtRef = useRef(0);
  const activateRetryConnection = () => {
    const now = Date.now();
    if (now - retryActivatedAtRef.current < 800) return;
    retryActivatedAtRef.current = now;
    onRetryConnection?.();
  };
  const connectingStatusText =
    stream.registeredDeviceId
      ? `Connecting to ${stream.windowName || 'device'}…`
      : streamType === 'desktop'
        ? 'Connecting to interactive desktop...'
        : t('liveStream.visualWindow.connectingLiveStream');
  const statusOverlay = showStatusOverlay ? (
    <div className="relative z-10 flex items-center gap-2 rounded-md bg-black/80 px-3 py-2 text-slate-200">
      {!webRtcUnavailableMessage && !showPreservedDecodedFrame ? (
        <Loader2 className="h-6 w-6 animate-spin" aria-hidden />
      ) : null}
      {showNetworkHelp ? (
        <div
          className="pointer-events-auto max-h-[min(55dvh,16rem)] min-w-0 max-w-sm overflow-y-auto overscroll-contain text-left text-xs leading-5"
          data-dock-action="true"
          onPointerDown={event => event.stopPropagation()}
          onMouseDown={event => event.stopPropagation()}
          onTouchStart={event => event.stopPropagation()}
          onTouchMove={event => event.stopPropagation()}
          onWheel={event => event.stopPropagation()}
          onClick={event => event.stopPropagation()}
        >
          <p role="status">Your firewall or network may be blocking the direct connection. Retrying automatically.</p>
          <details>
            <summary className="cursor-pointer py-1 font-medium text-white underline underline-offset-2">How to allow Aglit</summary>
            <p>Try the same trusted Wi-Fi on both devices. On the computer you want to reach, allow the installed Aglit app.</p>
            <p className="mt-2"><strong>Mac</strong> · System Settings → Network → Firewall → Options. Click +, add Aglit and allow incoming connections.</p>
            <p className="mt-2"><strong>Windows</strong> · Windows Security → Firewall &amp; network protection → Allow an app through firewall → Change settings. Select Aglit or add it under Allow another app. Check Private only.</p>
            <p className="mt-2"><strong>iPhone or iPad</strong> · Settings → Privacy &amp; Security → Local Network. Turn on Aglit if listed.</p>
            <p className="mt-2">Keep the firewall on. On a managed network, ask IT to allow direct WebRTC over UDP between these devices.</p>
          </details>
        </div>
      ) : (
        <span role="status" className="text-xs">{webRtcUnavailableMessage || connectingStatusText}</span>
      )}
      {(showNetworkHelp || webRtcUnavailableMessage || slowConnection) && onRetryConnection ? (
        <button
          type="button"
          data-dock-action="true"
          className="pointer-events-auto min-h-8 touch-manipulation rounded border border-white/50 px-3 py-1.5 text-xs text-white"
          onClick={event => {
            event.preventDefault();
            event.stopPropagation();
            const nativeEvent = event.nativeEvent as globalThis.MouseEvent & { pointerType?: string };
            if (shouldRequestDesktopControlForActivation({ phase: 'click', pointerType: nativeEvent.pointerType })) {
              activateRetryConnection();
            }
          }}
          // The full-screen input surface captures the pointer and handles touches, which
          // swallowed this press. Keep it on the button and act on touch-down, as Take control does.
          onPointerDown={event => {
            event.stopPropagation();
            if (shouldRequestDesktopControlForActivation({ phase: 'pointer-down', pointerType: event.pointerType })) {
              event.preventDefault();
              activateRetryConnection();
            }
          }}
          onPointerUp={event => event.stopPropagation()}
          onMouseDown={event => event.stopPropagation()}
          onMouseUp={event => event.stopPropagation()}
          onTouchStart={event => {
            event.stopPropagation();
            activateRetryConnection();
          }}
          onTouchEnd={event => event.stopPropagation()}
        >
          {retryConnectionLabel ?? t('common.action.retry')}
        </button>
      ) : null}
    </div>
  ) : null;

  // The new-chat composer and its pickers overlay the bottom of an inline phone viewer.
  // Keep the bottom actions above them by measuring how far they reach into the player.
  const measureInline = phoneSizedViewer && !isFullscreenLike && !isPreview;
  useEffect(() => {
    const root = playerRootRef.current;
    const dock = measureInline
      ? root?.closest('.aglit-new-chat-desktop-frame')?.querySelector<HTMLElement>('.aglit-new-chat-composer-dock')
      : null;
    if (!root || !dock) {
      setBottomOverlayInset(measureInline && mobileClient ? 0 : null);
      return;
    }
    const update = () => {
      const player = root.getBoundingClientRect();
      const overlay = dock.getBoundingClientRect();
      // Only a composer docked along the player's bottom edge counts; wide layouts put it elsewhere.
      const docked = overlay.height > 0 && overlay.top < player.bottom && overlay.bottom >= player.bottom - 24;
      setBottomOverlayInset(docked
        ? Math.max(0, Math.min(Math.round(player.bottom - overlay.top), Math.round(player.height / 2)))
        : mobileClient ? 0 : null);
    };
    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(root);
    observer?.observe(dock);
    window.addEventListener('resize', update);
    window.visualViewport?.addEventListener('resize', update);
    // The composer can move without resizing (layout switches), which no observer reports.
    const timer = window.setInterval(update, 1000);
    return () => {
      observer?.disconnect();
      window.clearInterval(timer);
      window.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('resize', update);
    };
  }, [measureInline, mobileClient]);
  const inlineBottomActions = measureInline && bottomOverlayInset !== null;
  const inlineActionsBottom = `${(bottomOverlayInset ?? 0) + 8}px`;

  const floatingDesktopControls = useMemo(() => {
    if (!showControls || isPreview || !isFullscreenLike) {
      return null;
    }
    const controlsContent = fullscreenDeviceSelector ? (
      <div className="flex w-max items-center gap-1">
        <div className="shrink-0 px-1">{fullscreenDeviceSelector}</div>
        {floatingRightContent}
      </div>
    ) : floatingRightContent;
    if (!controlsContent && !onBack) {
      return null;
    }
    const dockPositionClassName = hideWindowChrome
      ? shouldUseTinyLandscapeStreamLayout
        ? 'right-4 top-[9rem]'
        : 'right-3 top-[max(3.5rem,env(safe-area-inset-top))]'
      : shouldUseTinyLandscapeStreamLayout
        ? 'right-4 top-[9rem]'
        : 'right-3 top-[8rem]';
    const backButtonClassName = shouldUseTinyLandscapeStreamLayout
      ? 'pointer-events-auto absolute right-4 top-[5.25rem] z-50 inline-flex h-11 w-11 items-center justify-center text-white drop-shadow-[0_1px_2px_rgba(2,6,23,0.72)] transition hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80'
      : 'pointer-events-auto absolute left-[max(0.75rem,env(safe-area-inset-left))] top-[max(0.75rem,env(safe-area-inset-top))] z-50 inline-flex h-11 w-11 items-center justify-center text-white drop-shadow-[0_1px_2px_rgba(2,6,23,0.72)] transition hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80';
    const stopControlEvent = (event: SyntheticEvent<HTMLDivElement>) => {
      event.stopPropagation();
    };
    if (mobileClient && controlsContent && !useDesktopBottomActionRail) {
      return (
        <>
          {hideWindowChrome && onBack && !isMobileNativeRuntimeView() ? (
            <button
              type="button"
              data-dock-action="true"
              onClick={onBack}
              className={backButtonClassName}
              aria-label={t('chatHeader.goBack')}
            >
              <span className="text-3xl leading-none">‹</span>
            </button>
          ) : null}
          <MobileDraggableActionRail
            fullscreen={isFullscreenLike}
            landscape={isPhysicalLandscapeViewport}
            landscapeSide={mobileLandscapeActionRailSide}
          >
            <div
              className={`pointer-events-auto flex h-full w-full items-center justify-center ${
                isPhysicalLandscapeViewport ? 'flex-col' : 'flex-row'
              }`}
            >
              {controlsContent}
            </div>
          </MobileDraggableActionRail>
        </>
      );
    }
    if (shouldUseTinyLandscapeStreamLayout && !useDesktopBottomActionRail) {
      return (
        <>
          {onBack && !isMobileNativeRuntimeView() ? (
            <button
              type="button"
              data-dock-action="true"
              onClick={onBack}
              className={backButtonClassName}
              aria-label={t('chatHeader.goBack')}
            >
              <span className="text-3xl leading-none">‹</span>
            </button>
          ) : null}
          {controlsContent ? (
            <div
              data-dock-action="true"
              data-testid="webrtc-live-stream-action-rail"
              data-aglit-fixed-action-rail="true"
              className="pointer-events-none fixed right-3 top-[9rem] z-[80] w-[5.75rem] rounded-2xl bg-black px-1.5 py-1.5"
              onPointerDown={stopControlEvent}
              onPointerUp={stopControlEvent}
              onClick={stopControlEvent}
              onTouchStart={stopControlEvent}
              onTouchMove={stopControlEvent}
              onTouchEnd={stopControlEvent}
              onTouchCancel={stopControlEvent}
              onMouseDown={stopControlEvent}
              onMouseUp={stopControlEvent}
              style={{
                background: '#000000',
                border: '1px solid rgba(255, 255, 255, 0.34)',
                boxShadow:
                  '0 14px 34px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.14) inset',
                color: '#ffffff',
              }}
            >
              <div className="pointer-events-auto">{controlsContent}</div>
            </div>
          ) : null}
        </>
      );
    }
    return (
      <>
        {hideWindowChrome && onBack && !fullscreenBackInHeader && !isMobileNativeRuntimeView() ? (
          <button
            type="button"
            data-dock-action="true"
            onClick={onBack}
            className={backButtonClassName}
            aria-label={t('chatHeader.goBack')}
          >
            <span className="text-3xl leading-none">‹</span>
          </button>
        ) : null}
        {controlsContent ? (
          <div
            data-dock-action="true"
            data-testid="webrtc-live-stream-action-rail"
            data-aglit-fixed-action-rail="true"
            style={canMoveDesktopActions && desktopActionsMoved
              ? { translate: `${desktopActionOffsetX}px ${desktopActionOffsetY}px` }
              : undefined}
            className={`pointer-events-none z-[70] ${
              usesViewportFullscreen ? 'fixed' : 'absolute'
            } ${useDesktopBottomActionRail
              ? `left-[max(0.5rem,var(--aglit-native-safe-area-left,0px),env(safe-area-inset-left,0px))] right-[max(0.5rem,var(--aglit-native-safe-area-right,0px),env(safe-area-inset-right,0px))] ${desktopActionsStartTopRight
                  ? hideWindowChrome
                    ? 'top-[calc(0.5rem+max(var(--aglit-native-safe-area-top,0px),env(safe-area-inset-top,0px)))]'
                    : 'top-[8rem]'
                  : 'bottom-[max(0.75rem,var(--aglit-native-safe-area-bottom,0px),env(safe-area-inset-bottom,0px))]'}`
              : `touch-none max-h-[calc(100%-4.5rem)] ${dockPositionClassName}`} ${showDesktopActionGrip
              ? `grid grid-cols-[minmax(0,max-content)_auto] items-center gap-1 ${desktopActionsStartTopRight ? 'justify-end' : 'justify-center'}`
              : ''}`}
            onPointerDown={stopControlEvent}
            onPointerUp={stopControlEvent}
            onClick={stopControlEvent}
            onTouchStart={stopControlEvent}
            onTouchMove={stopControlEvent}
            onTouchEnd={stopControlEvent}
            onTouchCancel={stopControlEvent}
            onMouseDown={stopControlEvent}
            onMouseUp={stopControlEvent}
            onWheel={useDesktopBottomActionRail ? stopControlEvent : undefined}
          >
            {showDesktopActionGrip ? (
              <button
                ref={desktopActionGripRef}
                type="button"
                aria-label="Move desktop controls"
                className="pointer-events-auto col-start-2 row-start-1 flex h-8 w-7 touch-none cursor-grab items-center justify-center rounded-lg bg-slate-950/75 text-white/75 focus-visible:outline focus-visible:outline-white active:cursor-grabbing"
                onPointerDown={event => {
                  if (!event.isPrimary || event.button !== 0) return;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  desktopActionDragRef.current = {
                    pointerId: event.pointerId,
                    startX: event.clientX,
                    startY: event.clientY,
                    offsetX: desktopActionOffsetX,
                    offsetY: desktopActionOffsetY,
                  };
                }}
                onPointerMove={event => {
                  const drag = desktopActionDragRef.current;
                  if (drag?.pointerId !== event.pointerId) return;
                  moveDesktopActions(drag.offsetX + event.clientX - drag.startX, drag.offsetY + event.clientY - drag.startY);
                }}
                onLostPointerCapture={() => { desktopActionDragRef.current = null; }}
                onKeyDown={event => {
                  const directions: Record<string, [number, number]> = {
                    ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16],
                  };
                  const direction = directions[event.key];
                  if (!direction) return;
                  event.preventDefault();
                  event.stopPropagation();
                  moveDesktopActions(desktopActionOffsetX + direction[0], desktopActionOffsetY + direction[1]);
                }}
              >
                <GripVertical size={16} aria-hidden="true" />
              </button>
            ) : null}
            <div
              ref={canMoveDesktopActions ? desktopActionBarRef : undefined}
              className={`pointer-events-auto text-white ${
                useDesktopBottomActionRail
                    ? 'mx-auto w-fit max-w-full touch-pan-x overflow-x-auto overflow-y-hidden overscroll-x-contain rounded-2xl bg-slate-950/75 px-1 backdrop-blur-sm [scrollbar-width:auto] [scrollbar-color:auto] [&_[data-testid=webrtc-live-stream-header-controls]]:!w-max [&_[data-testid=webrtc-live-stream-header-control-list]]:!max-w-none [&_[data-testid=webrtc-live-stream-header-control-list]]:!flex-row [&_[data-testid=webrtc-live-stream-header-control-list]]:!overflow-visible [&_[data-testid=webrtc-live-stream-header-control-list]]:![mask-image:none] [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-transparent hover:[&::-webkit-scrollbar-thumb]:bg-white/50'
                    : 'aglit-material-dock flex max-h-[inherit] w-14 flex-col items-center justify-center overflow-visible rounded-2xl px-1 py-1'
              } ${desktopActionsStartTopRight && !showDesktopActionGrip ? '!ml-auto !mr-0' : ''}`}
            >
              {controlsContent}
            </div>
          </div>
        ) : null}
      </>
    );
  }, [
    hideWindowChrome,
    isPreview,
    onBack,
    floatingRightContent,
    fullscreenBackInHeader,
    fullscreenDeviceSelector,
    mobileClient,
    showControls,
    shouldUseTinyLandscapeStreamLayout,
    isPhysicalLandscapeViewport,
    mobileLandscapeActionRailSide,
    isFullscreenLike,
    usesViewportFullscreen,
    useDesktopBottomActionRail,
    canMoveDesktopActions,
    desktopActionOffsetX,
    desktopActionOffsetY,
    desktopActionsStartTopRight,
    desktopActionsMoved,
    moveDesktopActions,
    showDesktopActionGrip,
    t,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const debugState = {
      component: 'WebRTCLiveStreamPlayer',
      sessionId: stream.sessionId ?? null,
      streamId: stream.streamId ?? null,
      hideWindowChrome,
      showControls,
      floatingDesktopControlsRendered: Boolean(floatingDesktopControls),
      floatingRightContentRendered: Boolean(floatingRightContent),
      tinyLandscapeStreamLayout: shouldUseTinyLandscapeStreamLayout,
      mobileLandscapeActionRailSide: mobileClient ? mobileLandscapeActionRailSide : null,
      viewportSize,
      webRtcConnected,
      webRtcBootstrapping,
      hasRenderableVideo,
      hasRemoteStream: Boolean(webRtcRemoteStream),
      hasLiveRemoteVideoTrack,
      hasConnectedRemoteVideoTrack,
      waitingForDecodedVideo,
      prefersConnectedVideoSurface,
      renderSurfaceSize,
      metadataSurfaceSize,
      surfaceViewportSize,
      stableDesktopSurfaceContainedSize,
      shouldRenderInMetadataAspect,
      encodedFrameCropStyle,
      showStatusOverlay,
      stableDesktopMediaSurface: useStableDesktopMediaSurface,
      suppressStatusOverlay: effectiveSuppressStatusOverlay,
      webRtcUnavailableMessage: webRtcUnavailableMessage ?? null,
      visualFrameCount: visualFrames.length,
      fallbackFramePath,
      showFallbackFrame,
    };
    const nextDebugState = {
      ...((window as any).__aglitRemoteDesktopWebRtcDebugState ?? {}),
      player: debugState,
    };
    (window as any).__aglitRemoteDesktopWebRtcDebugState = nextDebugState;
    (window as any).__AGLIT_REMOTE_DESKTOP_WEBRTC_DEBUG__ = nextDebugState;
    if ((window as any).__AGLIT_DEBUG_WEBRTC__ === true) {
      console.log('[WebRTCLiveStreamPlayer] Render state', debugState);
    }
  }, [
    floatingDesktopControls,
    floatingRightContent,
    hasRenderableVideo,
    hasLiveRemoteVideoTrack,
    hasConnectedRemoteVideoTrack,
    hideWindowChrome,
    metadataSurfaceSize,
    mobileClient,
    mobileLandscapeActionRailSide,
    surfaceViewportSize,
    stableDesktopSurfaceContainedSize,
    prefersConnectedVideoSurface,
    renderSurfaceSize,
    encodedFrameCropStyle,
    effectiveSuppressStatusOverlay,
    showStatusOverlay,
    shouldRenderInMetadataAspect,
    shouldUseTinyLandscapeStreamLayout,
    useStableDesktopMediaSurface,
    stream.sessionId,
    stream.streamId,
    showControls,
    viewportSize,
    visualFrames.length,
    fallbackFramePath,
    showFallbackFrame,
    webRtcBootstrapping,
    webRtcConnected,
    webRtcRemoteStream,
    webRtcUnavailableMessage,
    waitingForDecodedVideo,
  ]);

  const streamSurfaceRadiusClass =
    isFullscreen || isFullscreenOverride
      ? 'rounded-none'
      : streamType === 'desktop'
        ? 'rounded-none'
        : hideWindowChrome || isFullscreen || isFullscreenOverride
          ? 'rounded-none'
          : 'rounded-[24px]';
  const showEmbeddedDesktopControl = streamType === 'desktop' && !isPreview && (
    mobileClient
      ? canUseEmbeddedDesktopInput
      : (viewportSize?.width ?? 0) > 720 && (viewportSize?.height ?? 0) > 560
  );
  const showDesktopControl = isFullscreenLike || showEmbeddedDesktopControl;
  const showDesktopControlStatus = showDesktopControl || (streamType === 'desktop' && !isPreview);
  const toolbarHost = useContext(StreamToolbarContext);
  const toolbar = streamType === 'desktop' && !isPreview && !isFullscreenLike && !mobileClient
    ? toolbarHost : null;
  const inToolbar = (content: ReactNode, key: string) =>
    toolbar ? createPortal(content, toolbar, key) : content;
  const { setElement: setViewerSlot, width: slotWidth } = useViewerBarSpace();
  const barWidth = toolbar ? slotWidth ?? 100 : viewportSize?.width ?? 640;
  const compactDesktopControl = mobileClient || barWidth < 580;
  const showViewerCount = showDesktopControlStatus && desktopControlBanner.viewerCount > 1;
  const desktopControlStatusText = compactDesktopControl
    ? desktopControlBanner.compactWarning ?? (showViewerCount ? null : desktopControlBanner.warning)
    : desktopControlBanner.warning;
  const hideControlDetail = showViewerCount && barWidth < 440;
  const desktopControlStatus = showDesktopControlStatus && !hideControlDetail ? desktopControlStatusText : null;
  // A web window too narrow for embedded input still offers the button; there it
  // opens the stream in full screen, where input works, and takes control.
  const takeControlOpensFullscreen = !showDesktopControl && streamType === 'desktop' && !isPreview && !mobileClient;
  const showTakeDesktopControl = Boolean(
    desktopControlBanner.showTakeControl && onTakeDesktopControl &&
      (showDesktopControl || takeControlOpensFullscreen)
  );
  const iconControl = Boolean(toolbar && barWidth < 240);
  const menuControl = Boolean(showViewerCount && showTakeDesktopControl && toolbar && barWidth < 100);
  // Subtract the pill border, padding, gap and active action before
  // deciding how many initials can fit alongside the count.
  const viewerWidth = toolbar
    ? barWidth - (barWidth < 100 ? 2 : 18) - (showTakeDesktopControl && !menuControl ? (iconControl ? 36 : 110) : 0)
    : undefined;
  const takeDesktopControl = () => {
    onTakeDesktopControl?.();
    if (takeControlOpensFullscreen) void toggleFullScreen();
  };
  const showDesktopControlCard = Boolean(showViewerCount || desktopControlStatus || showTakeDesktopControl);
  const showDemoDeviceBanner = !mobileClient && (viewportSize?.width ?? 640) >= 640;
  const showDesktopControlBanner =
    (showDemoDeviceBanner && Boolean(desktopControlBanner.demoWarning)) ||
    showDesktopControlCard;
  const phoneBottomBanner = showDesktopControlBanner && (isFullscreenLike ? phoneSizedViewer : inlineBottomActions);
  // Full screen on a desktop layout: "… is in control" is centred at the top, clear of
  // the bottom-centre desktop actions.
  const bannerBelowDock = showDesktopControlBanner && isFullscreenLike && !mobileClient && !phoneBottomBanner;
  const stableDesktopSurfaceStyle = useStableDesktopMediaSurface
    ? mobileClient && isFullscreenLike
      ? {
          // The interactive container already owns the quarter-turn geometry. Let
          // the media surface fill that box and let object-contain preserve the
          // desktop aspect ratio. Re-applying a measured contained size here uses
          // the pre-fullscreen pane measurement on mobile WebViews and shrinks the
          // rotated desktop to roughly half the available phone width.
          width: '100%',
          height: '100%',
          maxWidth: '100%',
          maxHeight: '100%',
        }
      : stableDesktopSurfaceAspectRatio
        ? stableDesktopSurfaceContainedSize
          ? {
              aspectRatio: stableDesktopSurfaceAspectRatio,
              width: `${stableDesktopSurfaceContainedSize.width}px`,
              height: `${stableDesktopSurfaceContainedSize.height}px`,
              maxWidth: '100%',
              maxHeight: '100%',
            }
          : {
              aspectRatio: stableDesktopSurfaceAspectRatio,
              width: '100%',
              height: 'auto',
              maxWidth: '100%',
              maxHeight: '100%',
            }
        : { height: '100%', width: '100%' }
    : null;

  const resolvedContainerClassName = `${containerClasses} ${className ?? ''}`
    .split(/\s+/)
    .filter(
      token =>
        token &&
        (!isFullscreenLike ||
          (token !== 'bg-transparent' && token !== 'stream-window-shell-borderless'))
    )
    .join(' ');

  return (
    <div
      ref={playerRootRef}
      data-testid="webrtc-live-stream-player"
      data-aglit-stream-type={streamType}
      data-aglit-stream-fullscreen={isFullscreenLike ? 'true' : undefined}
      data-aglit-fixed-action-rail={floatingRightContent ? 'true' : undefined}
      data-aglit-stream-full-bleed={
        useEmbeddedDesktopFullBleedLayout ||
        shouldUseMobileDesktopFullBleed ||
        shouldUseFullBleedDesktopSurface
          ? 'true'
          : undefined
      }
      className={`${resolvedContainerClassName} ${isFullscreenLike ? 'bg-black' : ''} ${showMinimizedActions ? 'group/minimized-stream' : ''}`}
      style={{
        ...(isFullscreenLike
          ? usesViewportFullscreen || shouldRotateMobileFullscreenLayout
            ? {
                position: 'fixed' as const,
                inset: 0,
                height: '100dvh',
                minHeight: '100dvh',
                width: '100dvw',
                maxWidth: '100dvw',
                background: '#000',
                borderRadius: 0,
                zIndex: zIndex ?? 2_147_483_000,
              }
            : {
                position: 'relative' as const,
                inset: 'auto',
                height: '100%',
                minHeight: '100%',
                width: '100%',
                maxWidth: '100%',
                background: '#000',
                borderRadius: 0,
                zIndex: zIndex ?? 0,
              }
          : {}),
        ...(!isFullscreenLike && isPreview && !borderless
          ? { height: `${previewHeight - 10}px`, minHeight: `${previewHeight - 10}px` }
          : {}),
        ...(!isFullscreenLike && fitPreviewToContent && isPreview
          ? { width: 'fit-content', maxWidth: '100%' }
          : { width: '100%' }),
        ...(!isFullscreenLike && (!isPreview || hideWindowChrome || zIndex !== undefined)
          ? { position: 'relative' as const }
          : {}),
        ...(zIndex !== undefined ? { zIndex } : {}),
      }}
    >
      {floatingDesktopControls}
      {webAuthnPanel}
      {showMinimizedActions ? (
        <>
          {inToolbar(<button
            type="button"
            data-dock-action="true"
            data-testid="webrtc-live-stream-more-actions"
            aria-label="More stream controls"
            aria-expanded={minimizedActionsOpen}
            onClick={() => setMinimizedActionsOpen(open => !open)}
            style={inlineBottomActions ? { bottom: inlineActionsBottom } : undefined}
            className={`aglit-material-dock ${toolbar ? 'pointer-events-auto order-1 shrink-0 !size-8' : inlineBottomActions ? 'absolute right-14' : 'absolute right-14 top-2'} z-[60] flex h-11 w-11 items-center justify-center rounded-lg text-white focus-visible:ring-2 focus-visible:ring-white/80 ${mobileClient ? '' : '[@media(hover:hover)_and_(pointer:fine)]:hidden'}`}
          >
            <Ellipsis size={20} aria-hidden="true" />
          </button>, 'more')}
          <div
            data-dock-action="true"
            data-testid="webrtc-live-stream-minimized-actions"
            style={inlineBottomActions ? { bottom: `${(bottomOverlayInset ?? 0) + 60}px` } : undefined}
            className={`aglit-material-dock absolute ${inlineBottomActions ? '' : 'bottom-2'} left-1/2 z-[60] h-11 w-max max-w-[calc(100%-1rem)] -translate-x-1/2 rounded-[18px] px-1 text-white [&_[data-testid=webrtc-live-stream-header-control-list]]:!max-h-full [&_[data-testid=webrtc-live-stream-header-control-list]]:!flex-row [&_[data-testid=webrtc-live-stream-header-control-list]]:!overflow-x-auto [&_[data-testid=webrtc-live-stream-header-control-list]]:!overflow-y-hidden ${
              minimizedActionsOpen
                ? ''
                : mobileClient
                  ? 'hidden'
                  : 'hidden [@media(hover:hover)_and_(pointer:fine)]:block pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 group-hover/minimized-stream:pointer-events-auto group-hover/minimized-stream:opacity-100'
            }`}
          >
            {floatingRightContent}
          </div>
        </>
      ) : null}
      {!isPreview && (!floatingDesktopControls || !onToggleFullscreen) && inToolbar(
        <button
          type="button"
          onTouchEnd={handleFullscreenButtonEvent}
          onPointerUp={handleFullscreenButtonEvent}
          onClick={handleFullscreenButtonEvent}
          data-testid="webrtc-live-stream-expand-button"
          style={inlineBottomActions ? { bottom: inlineActionsBottom } : undefined}
          className={`${toolbar ? 'pointer-events-auto order-last shrink-0' : inlineBottomActions ? 'absolute right-2' : 'absolute top-2 right-2'} z-[60] flex h-11 w-11 items-center justify-center rounded-lg bg-black/60 text-white hover:bg-black/80 focus:outline-none focus:ring-2 focus:ring-white/50`}
          title={isFullscreenLike && isMobileNativeRuntimeView() ? 'Back' : isFullscreenLike ? 'Exit full screen' : 'Enter full screen'}
          aria-label={isFullscreenLike && isMobileNativeRuntimeView() ? 'Back' : isFullscreenLike ? 'Exit full screen' : 'Enter full screen'}
        >
          {isFullscreenLike && isMobileNativeRuntimeView() ? (
            <span className="flex flex-col items-center gap-0.5 leading-none">
              <ToolPillIcon src="/logo-icon.png" sizeClassName="h-6 w-6" />
              <span className="text-[10px]">Back</span>
            </span>
          ) : isFullscreenLike ? <Minimize size={20} /> : <Maximize size={20} />}
        </button>, 'fullscreen'
      )}
      {deviceSelector && !isFullscreenLike ? (
        deviceSelectorHost ? createPortal(
          <div className="min-w-0" data-testid="assigned-device-control">
            {deviceSelector}
          </div>,
          deviceSelectorHost
        ) : inToolbar(
          <div className={toolbar ? 'pointer-events-auto -order-1 min-w-0' : 'absolute left-3 top-3 z-[60]'} data-testid="assigned-device-control">
            {deviceSelector}
          </div>, 'device'
        )
      ) : null}
      <div
        ref={interactiveContainerRef}
        data-testid="webrtc-live-stream-interactive-container"
        data-aglit-remote-stream-interactive={isInteractive ? 'true' : undefined}
        data-tiny-landscape-rotation={shouldUseTinyLandscapeStreamLayout ? 'true' : undefined}
        className={`${
          shouldUseTinyLandscapeStreamLayout
            ? 'min-h-0 flex-1'
            : isPreview
              ? borderless
                ? 'flex-1'
                : ''
              : borderless
                ? 'min-h-0 flex-1'
                : 'min-h-[420px] flex-1'
        } ${isInteractive ? 'cursor-none' : 'cursor-default'} ${streamSurfaceRadiusClass} relative flex items-center justify-center overflow-hidden bg-transparent outline-none`}
        style={{
          ...(alignedFullscreenMediaViewportStyle ?? {}),
          // Preserve the explicit media dimensions, including the mobile rail inset.
          ...(isFullscreenLike
            ? { flex: 'none', minHeight: 0 }
            : {}),
          ...(!isFullscreenLike && isPreview && !borderless ? { height: `${previewBodyHeight}px` } : {}),
          ...(isInteractive
            ? {
                touchAction: 'none' as const,
                WebkitTapHighlightColor: 'transparent',
                WebkitTouchCallout: 'none',
                WebkitUserDrag: 'none',
                WebkitUserSelect: 'none' as const,
                overscrollBehavior: 'none' as const,
                userSelect: 'none' as const,
              }
            : {}),
          ...(tinyLandscapeContentStyle ?? {}),
          ...(shouldUseTinyLandscapeStreamLayout ? { zIndex: 0 } : {}),
          cursor: localCursorCss,
        }}
        onClick={onClick}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseLeave}
        onMouseUp={onMouseUp}
        onPointerDown={onPointerDown}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onLostPointerCapture={onLostPointerCapture}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onKeyDown={onKeyDown}
        onDragOver={
          isInteractive && onDropFiles
            ? e => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
              }
            : undefined
        }
        onDrop={
          isInteractive && onDropFiles
            ? e => {
                e.preventDefault();
                const files = Array.from(e.dataTransfer.files || []);
                if (files.length > 0) {
                  onDropFiles(files, e.clientX, e.clientY);
                }
              }
            : undefined
        }
        tabIndex={isInteractive ? 0 : undefined}
        role={isInteractive ? 'application' : undefined}
        aria-label={
          isInteractive
            ? t('liveStream.visualWindow.interactiveAriaLabel', { streamType })
            : undefined
        }
      >
        {isInteractive ? (
          <textarea
            ref={keyboardCaptureInputRef}
            aria-label="Remote stream keyboard input"
            data-testid="webrtc-live-stream-keyboard-capture"
            className="pointer-events-none absolute left-0 top-0 h-px w-px overflow-hidden opacity-0"
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            tabIndex={-1}
            rows={1}
            defaultValue={'\u200B'}
            onBeforeInput={event => {
              const nativeInput = event.nativeEvent as InputEvent;
              if (nativeInput.inputType === 'deleteContentBackward') {
                event.preventDefault();
                event.currentTarget.value = '\u200B';
                event.currentTarget.setSelectionRange(1, 1);
                onKeyboardCaptureKey?.('backspace');
              } else if (isKeyboardCaptureEnterInputType(nativeInput.inputType)) {
                event.preventDefault();
                onKeyboardCaptureKey?.('enter');
              }
            }}
            onInput={event => {
              const nativeInput = event.nativeEvent as InputEvent;
              const inputType = nativeInput.inputType ?? '';
              if (inputType === 'deleteContentBackward') {
                onKeyboardCaptureKey?.('backspace');
              } else if (isKeyboardCaptureEnterInputType(inputType)) {
                onKeyboardCaptureKey?.('enter');
              }
              const text =
                inputType.startsWith('insert') && !isKeyboardCaptureEnterInputType(inputType)
                  ? (nativeInput.data ?? event.currentTarget.value.replace(/\u200B/g, ''))
                  : '';
              event.currentTarget.value = '\u200B';
              event.currentTarget.setSelectionRange(1, 1);
              if (text) {
                onKeyboardCaptureText?.(text);
              }
            }}
          />
        ) : null}
        {showDesktopControlBanner || (interactionBlocked && !suppressInteractionBlockedNotice) ? inToolbar(
          <div
            ref={toolbar ? setViewerSlot : undefined}
            data-testid="webrtc-live-stream-status-banner"
            className={toolbar
              ? 'pointer-events-none order-first flex min-w-9 flex-1 flex-col items-start gap-1'
              : `pointer-events-none absolute z-40 flex flex-col items-center gap-1 ${
              bannerBelowDock
                ? 'inset-x-4'
                : inlineBottomActions && showDesktopControlBanner
                ? showMinimizedActions ? 'left-2 right-[6.75rem]' : 'left-2 right-14'
                : (mobileClient || phoneBottomBanner)
                ? 'left-[max(1rem,var(--aglit-native-safe-area-left,0px),env(safe-area-inset-left,0px))] right-[max(1rem,var(--aglit-native-safe-area-right,0px),env(safe-area-inset-right,0px))]'
                : 'inset-x-4'
            } ${
              phoneBottomBanner
                ? ''
                : bannerBelowDock
                ? 'top-[max(1rem,var(--aglit-native-safe-area-top,0px),env(safe-area-inset-top,0px))]'
                : showDesktopControlBanner
                ? resolveDesktopControlBannerTopClassName(mobileClient, isFullscreenLike)
                : 'top-4'
            }`}
            style={!toolbar && phoneBottomBanner
              // Above the bottom dock and its Back / Annotate row in full screen; above the
              // composer and pickers inline.
              ? { bottom: isFullscreenLike ? `calc(${PHONE_STREAM_SAFE_AREA_BOTTOM} + 6.5rem)` : inlineActionsBottom }
              : undefined}
          >
        {showDesktopControlBanner ? (
          <div
            className={`${resolveDesktopControlBannerPointerEventsClassName({
              canTakeControl: Boolean(
                desktopControlBanner.showTakeControl &&
                onTakeDesktopControl &&
                (!mobileClient || isFullscreenLike)
              ),
              hasActionCta: Boolean(desktopControlBanner.showAskMillyCta && onAskMillyAboutHiring),
            })} flex max-w-full min-w-0 justify-center`}
          >
            <div className="flex max-w-full min-w-0 flex-col items-center gap-1 text-center text-[12px] font-medium text-white">
              {showDemoDeviceBanner &&
              (desktopControlBanner.demoWarning ||
                (desktopControlBanner.showAskMillyCta && onAskMillyAboutHiring)) ? (
                <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 aglit-stream-status-pill rounded-2xl border px-3 py-1.5 shadow-lg backdrop-blur-sm">
                  {desktopControlBanner.demoWarning ? (
                    <span role="status" className="font-semibold text-amber-200">
                      {desktopControlBanner.demoWarning}
                    </span>
                  ) : null}
                  {desktopControlBanner.showAskMillyCta && onAskMillyAboutHiring ? (
                    <button
                      type="button"
                      className="pointer-events-auto shrink-0 aglit-stream-action-pill rounded-full border px-2.5 py-0.5 text-[12px] font-semibold transition"
                      onClick={event => {
                        event.preventDefault();
                        event.stopPropagation();
                        onAskMillyAboutHiring();
                      }}
                      onPointerDown={event => {
                        event.stopPropagation();
                      }}
                      onPointerUp={event => {
                        event.stopPropagation();
                      }}
                    >
                      {DEMO_DEVICE_HIRE_TEAM_CTA_LABEL}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {showDesktopControlCard ? (
                <div
                  className={`aglit-stream-status-pill relative flex min-w-0 max-w-full items-center justify-center rounded-2xl border shadow-lg backdrop-blur-sm ${
                    toolbar ? (barWidth < 100 ? 'flex-nowrap gap-0 px-0 py-0' : 'flex-nowrap gap-1.5 px-2 py-0') :
                    compactDesktopControl ? 'flex-wrap gap-x-2 gap-y-1 px-3 py-1.5' : 'flex-wrap gap-x-3 gap-y-1 px-3 py-1.5'
                  }`}
                >
                  {showViewerCount ? (
                    <StreamViewerList
                      count={desktopControlBanner.viewerCount}
                      emails={desktopControlBanner.viewerEmails}
                      self={desktopInputControl?.viewerEmail}
                      owner={desktopInputControl?.ownerEmail}
                      compact={compactDesktopControl}
                      availableWidth={viewerWidth}
                      onTakeControl={menuControl ? takeDesktopControl : undefined}
                      control={hideControlDetail ? desktopControlBanner.compactWarning ?? desktopControlBanner.warning : null}
                      surface={interactiveContainerRef}
                    />
                  ) : null}
                  {desktopControlStatus ? (
                    <span
                      role="status"
                      className={compactDesktopControl ? 'min-w-0 truncate' : 'min-w-0 max-w-[min(26rem,55vw)] truncate'}
                      title={compactDesktopControl ? desktopControlBanner.warning ?? undefined : undefined}
                    >
                      {desktopControlStatus}
                    </span>
                  ) : null}
                  {showTakeDesktopControl && onTakeDesktopControl && !menuControl ? (
                    <button
                      type="button"
                      aria-label="Take control"
                      title="Take control"
                      className={`pointer-events-auto inline-flex items-center justify-center shrink-0 aglit-stream-action-pill rounded-full border text-[12px] font-semibold transition ${iconControl ? 'size-[30px]' : 'px-2.5 py-0.5'}`}
                      onTouchStartCapture={event => {
                        if ((!mobileClient || isFullscreenLike) &&
                            shouldRequestDesktopControlForActivation({ phase: 'touch-start' })) {
                          event.preventDefault();
                          event.stopPropagation();
                          takeDesktopControl();
                        }
                      }}
                      onClick={event => {
                        event.preventDefault();
                        event.stopPropagation();
                        const nativeEvent = event.nativeEvent as globalThis.MouseEvent & {
                          pointerType?: string;
                        };
                        if (
                          shouldRequestDesktopControlForActivation({
                            phase: 'click',
                            pointerType: nativeEvent.pointerType,
                          })
                        ) {
                          takeDesktopControl();
                        }
                      }}
                      onPointerDown={event => {
                        if (
                          shouldRequestDesktopControlForActivation({
                            phase: 'pointer-down',
                            pointerType: event.pointerType,
                          })
                        ) {
                          event.preventDefault();
                          takeDesktopControl();
                        }
                        event.stopPropagation();
                      }}
                      onPointerUp={event => {
                        event.stopPropagation();
                      }}
                    >
                      {iconControl ? <MousePointer2 size={16} aria-hidden="true" /> : 'Take control'}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
        {interactionBlocked && !suppressInteractionBlockedNotice ? (
          <div className="flex justify-center">
            <div className="rounded-full border border-amber-400/40 bg-slate-950/88 px-3 py-1 text-[11px] font-medium text-amber-200 shadow-lg backdrop-blur">
              Remote control is paused until the pending approval is resolved.
            </div>
          </div>
        ) : null}
          </div>, 'viewers'
        ) : null}
        {collaborationOverlay}
        {shouldRenderSyntheticCursorOverlay && localCursorOverlay ? (
          <div
            className="pointer-events-none absolute left-0 top-0 z-[70]"
            style={{
              transform: `translate3d(${localCursorOverlay.x}px, ${localCursorOverlay.y}px, 0)`,
              willChange: 'transform',
            }}
            aria-hidden="true"
          >
            <div
              className={`relative h-5 w-5 ${
                localCursorOverlay.pressed ? 'scale-90' : 'scale-100'
              } transition-transform duration-75`}
            >
              {renderCursorOverlayGlyph(localCursorOverlay)}
              {localCursorOverlay.pressed ? (
                <span className="absolute left-1 top-1 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/70 bg-white/10" />
              ) : null}
            </div>
          </div>
        ) : null}
        <div
          ref={surfaceViewportRef}
          data-testid="webrtc-live-stream-surface-viewport"
          className={`relative flex h-full w-full justify-center bg-black ${
            dockMediaAboveMobileKeyboardPanel ? 'items-end' : 'items-center'
          } ${
            useStableDesktopMediaSurface ||
            shouldUseMobileDesktopFullBleed ||
            shouldUseFullBleedDesktopSurface ||
            (hideWindowChrome && !mobileClient)
              ? 'p-0'
              : hideWindowChrome
                ? ''
                : 'p-2'
          }`}
          style={
            dockMediaAboveMobileKeyboardPanel
              ? {
                  paddingBottom:
                    'calc(var(--aglit-mobile-keyboard-inset, 0px) + var(--aglit-mobile-type-panel-height, 3.75rem))',
                }
              : undefined
          }
        >
          {streamType === 'desktop' && !mobileClient && !isPreview ? <StreamAmbientBackdrop video={webRtcVideoElement} source={renderableVideoSource} /> : null}
          {webRtcAudioWarnings?.length ? (
            <div
              role="status"
              className="pointer-events-none absolute left-3 right-3 top-3 z-30 mx-auto max-w-lg rounded-lg border border-amber-300/30 bg-black/85 px-3 py-2 text-xs text-amber-100 shadow-lg"
            >
              {webRtcAudioWarnings.map(message => (
                <p key={message}>{message}</p>
              ))}
            </div>
          ) : null}
          <div
            data-testid="webrtc-live-stream-surface"
            className={`relative z-10 flex items-center justify-center overflow-hidden bg-[var(--aglit-surface)] ${streamSurfaceRadiusClass}`}
            style={{
              ...(isInteractive ? { touchAction: 'none' as const } : null),
              cursor: localCursorCss,
              ...(useStableDesktopMediaSurface
                ? stableDesktopSurfaceStyle
                : mobileClient
                  ? { height: '100%', width: '100%' }
                  : renderSurfaceAspectRatio
                    ? {
                        aspectRatio: renderSurfaceAspectRatio,
                        width: '100%',
                        maxWidth: '100%',
                        maxHeight: '100%',
                      }
                    : { height: '100%', width: '100%' }),
            }}
          >
            {showPreservedDecodedFrame && !isPreview && streamType === 'desktop' && !webRtcUnavailableMessage && (
              <span role="status" className="pointer-events-none absolute left-2 top-2 z-10 rounded-md bg-black/70 px-2 py-1 text-xs text-white">
                Last frame · Reconnecting…
              </span>
            )}
            {showPreservedDecodedFrame && lastDecodedFrameDataUrl ? (
              <img
                src={lastDecodedFrameDataUrl}
                alt={`${streamType} live stream last rendered frame`}
                data-aglit-remote-stream-last-decoded-frame="true"
                className={`pointer-events-none absolute inset-0 h-full w-full select-none bg-black ${
                  isPreview || streamType === 'desktop' ? 'object-contain' : 'object-cover'
                } ${streamSurfaceRadiusClass}`}
                draggable={false}
              />
            ) : showFallbackFrame && fallbackFrameSrc ? (
              <SecureImage
                src={fallbackFrameSrc}
                assetId={fallbackFramePath ?? fallbackFrameSrc}
                alt={`${streamType} live stream last frame`}
                data-aglit-remote-stream-fallback-media={mobileClient ? undefined : 'true'}
                data-aglit-mobile-remote-stream-fallback-media={mobileClient ? 'true' : undefined}
                className={`pointer-events-none absolute inset-0 h-full w-full select-none bg-black ${
                  isPreview || streamType === 'desktop' ? 'object-contain' : 'object-cover'
                } ${streamSurfaceRadiusClass}`}
                draggable={false}
              />
            ) : null}
            <video
              ref={setPrimaryVideoRef}
              data-aglit-voice-preview={streamType === 'desktop' ? 'desktop' : undefined}
              data-aglit-voice-session={stream.sessionId}
              data-aglit-voice-agent={stream.employeeId}
              data-testid={
                mobileClient ? 'webrtc-live-stream-video-mobile' : 'webrtc-live-stream-video'
              }
              data-aglit-remote-stream-media={mobileClient ? undefined : 'true'}
              data-aglit-mobile-remote-stream-media={mobileClient ? 'true' : undefined}
              className={`pointer-events-none relative z-10 select-none bg-black ${streamSurfaceRadiusClass} ${
                isPreview || useStableDesktopMediaSurface
                  ? 'h-full w-full object-contain'
                  : shouldUseTinyLandscapeStreamLayout
                    ? streamType === 'desktop'
                      ? 'h-full w-full object-contain'
                      : 'h-full w-full object-cover'
                    : mobileClient
                      ? streamType === 'desktop'
                        ? 'h-full w-full object-contain'
                        : 'h-full w-full object-cover'
                      : 'h-auto w-auto max-h-full max-w-full object-contain'
              }`}
              style={{
                ...(encodedFrameCropStyle ?? {}),
                ...(mediaTransformStyle ?? {}),
                ...(isInteractive
                  ? {
                      touchAction: 'none' as const,
                      WebkitTouchCallout: 'none',
                      WebkitUserDrag: 'none',
                      WebkitUserSelect: 'none' as const,
                      userSelect: 'none' as const,
                    }
                  : null),
                ...(shouldRevealVideoSurface ? null : { opacity: 0 }),
              }}
              playsInline
              muted={!speakerAudioEnabled}
              autoPlay
              controls={false}
              disablePictureInPicture
              disableRemotePlayback
              onLoadedMetadata={() => handleVideoMeasurement()}
              onLoadedData={() => handleVideoMeasurement()}
              onCanPlay={() => handleVideoMeasurement()}
              onPlaying={() => handleVideoMeasurement(true)}
            />
          </div>
          {statusOverlay ? (
            <div className={`pointer-events-none absolute inset-0 z-20 flex justify-center text-white ${
              showPreservedDecodedFrame
                ? centerConnectionNotice ? 'items-center' : 'items-end pb-3'
                : phoneDesktop
                  ? 'items-center bg-[var(--aglit-new-chat-canvas,var(--aglit-surface))]'
                  : 'items-center bg-black'
            }`}>
              {statusOverlay}
            </div>
          ) : null}
        </div>
      </div>

      {showTimeline && !(streamType === 'desktop' && hideWindowChrome) ? (
        <div className="flex-shrink-0 border-t border-neutral-200 bg-white">
          <div className="flex gap-1 overflow-x-auto px-2 py-2.5 scrollbar-thin scrollbar-thumb-neutral-300 scrollbar-track-neutral-100">
            {visualFrames.length === 0 ? (
              <div className="flex min-h-[43px] items-center px-2 text-[11px] text-neutral-500">
                No audit frames yet
              </div>
            ) : null}
            {visualFrames.map((frame, idx) => {
              const thumbSrc = resolveSessionAssetSrc([frame.path]);
              return (
                <button
                  key={`${frame.path}-${idx}`}
                  type="button"
                  onClick={() => onSelectFrame?.(frame.timestamp)}
                  className="flex-shrink-0 cursor-pointer transition-all opacity-60 hover:opacity-100 hover:scale-105"
                >
                  <div className="mb-0.5 text-center font-mono text-[7px] text-neutral-500">
                    {formatTimestamp(frame.timestamp).slice(3)}
                  </div>
                  <div className="relative" style={{ width: 56, height: 35 }}>
                    <SecureImage
                      src={thumbSrc ?? ''}
                      assetId={frame.path}
                      alt={t('liveStream.visualWindow.frameAlt', { index: idx + 1 })}
                      className="h-[35px] w-[56px] rounded border border-black/10 bg-transparent object-contain"
                      draggable={false}
                    />
                  </div>
                </button>
              );
            })}
            {visualFrames.length > 0 ? (
              <button
                type="button"
                onClick={onSelectLive}
                className="flex-shrink-0 transition-all opacity-90 hover:opacity-100 hover:scale-105"
              >
                <div className="mb-0.5 text-center font-mono text-[7px] text-neutral-500">LIVE</div>
                <div className="flex h-[35px] w-[56px] items-center justify-center rounded border border-neutral-300 bg-white text-[10px] font-semibold uppercase tracking-[0.14em] text-neutral-950 ring-1 ring-black/5">
                  Live
                </div>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {showFooter && !borderless && !hideWindowChrome && (
        <LiveStreamWindowFooter text={footerText} variant={variant} />
      )}
    </div>
  );
});
