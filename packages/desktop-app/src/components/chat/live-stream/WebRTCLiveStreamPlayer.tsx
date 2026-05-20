import { SecureImage, resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { getRemoteWorkspaceIdFromLocation } from '@/config/api';
import { useTypedTranslation } from '@/i18n';

import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  type TouchEvent,
  type WheelEvent,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { LiveStream, VisualFrame } from '@aglit-ai/types';
import { GripHorizontal, Loader2, Maximize2, Minimize2, MousePointer2 } from 'lucide-react';

import { LiveStreamWindowFooter } from './LiveStreamWindowFooter';
import { LiveStreamWindowHeader } from './LiveStreamWindowHeader';
import type { LiveStreamWindowVariant } from './live-stream-props';
import type { VisualStreamType } from './useVisualStreamInteraction';
import { resolveWebRtcLiveStreamRenderState } from './webRtcLiveStreamRenderState';
import { detectMobileEmbed } from '../../../utils/mobileEmbed';

type WebRTCLiveStreamPlayerProps = {
  title: string;
  browserProfileId?: string;
  variant?: LiveStreamWindowVariant;
  status: LiveStream['status'];
  showControls?: boolean;
  onClose?: () => void;
  stream: LiveStream;
  rightContent?: ReactNode;
  floatingRightContent?: ReactNode;
  onFocus?: () => void;
  onBack?: () => void;
  hideHeaderTitle?: boolean;
  className?: string;
  borderless?: boolean;
  forceWindowChrome?: boolean;
  transparentHeader?: boolean;
  fitPreviewToContent?: boolean;
  zIndex?: number;
  containerClasses: string;
  previewHeight: number;
  previewBodyHeight: number;
  isPreview: boolean;
  isInteractive: boolean;
  interactionBlocked?: boolean;
  streamType: VisualStreamType;
  interactiveContainerRef: RefObject<HTMLDivElement | null>;
  localCursorOverlay?: {
    visible: boolean;
    x: number;
    y: number;
    pressed: boolean;
    pulseKey: number;
  };
  onClick?: (event: MouseEvent<HTMLDivElement>) => void;
  onPointerDown?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerEnter?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerLeave?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerMove?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp?: (event: PointerEvent<HTMLDivElement>) => void;
  onDoubleClick?: (event: MouseEvent<HTMLDivElement>) => void;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
  onWheel?: (event: WheelEvent<HTMLDivElement>) => void;
  onTouchStart?: (event: TouchEvent<HTMLDivElement>) => void;
  onTouchMove?: (event: TouchEvent<HTMLDivElement>) => void;
  onTouchEnd?: (event: TouchEvent<HTMLDivElement>) => void;
  onTouchCancel?: (event: TouchEvent<HTMLDivElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  webRtcConnected: boolean;
  webRtcRemoteStream: MediaStream | null;
  webRtcBootstrapping: boolean;
  webRtcUnavailableMessage?: string | null;
  webRtcVideoRef: RefObject<HTMLVideoElement | null>;
  onLoadedMetadata: () => void;
  zoom: number;
  allowFrameFallback?: boolean;
  lastVisibleFramePath?: string | null;
  latestAnnotationReason?: string | null;
  showTimeline: boolean;
  framesVisible: boolean;
  onToggleFramesVisible?: () => void;
  visualFrames: VisualFrame[];
  onSelectFrame?: (timestamp: number) => void;
  onSelectLive?: () => void;
  formatTimestamp: (timestamp: number) => string;
  footerText?: string | null;
  showFooter?: boolean;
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

export const WebRTCLiveStreamPlayer = memo(function WebRTCLiveStreamPlayer({
  title,
  browserProfileId,
  variant = 'full',
  status,
  showControls = true,
  onClose,
  stream,
  rightContent,
  floatingRightContent,
  onFocus,
  onBack,
  hideHeaderTitle = false,
  className,
  borderless = false,
  forceWindowChrome = false,
  transparentHeader = false,
  fitPreviewToContent = false,
  zIndex,
  containerClasses,
  previewHeight,
  previewBodyHeight,
  isPreview,
  isInteractive,
  interactionBlocked = false,
  streamType,
  interactiveContainerRef,
  localCursorOverlay,
  onClick,
  onPointerDown,
  onPointerEnter,
  onPointerLeave,
  onPointerMove,
  onPointerUp,
  onDoubleClick,
  onContextMenu,
  onWheel,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
  onTouchCancel,
  onKeyDown,
  webRtcConnected,
  webRtcRemoteStream,
  webRtcBootstrapping,
  webRtcUnavailableMessage,
  webRtcVideoRef,
  onLoadedMetadata,
  zoom,
  allowFrameFallback = true,
  lastVisibleFramePath,
  showTimeline,
  framesVisible,
  onToggleFramesVisible,
  visualFrames,
  onSelectFrame,
  onSelectLive,
  formatTimestamp,
  footerText,
  showFooter = true,
}: WebRTCLiveStreamPlayerProps) {
  const { t } = useTypedTranslation();
  const mobileClient = detectMobileEmbed();
  const hideWindowChrome = !isPreview && streamType === 'desktop' && !forceWindowChrome;
  const [desktopDockExpanded, setDesktopDockExpanded] = useState(true);
  const [stableLastVisibleFramePath, setStableLastVisibleFramePath] = useState<string | null>(
    lastVisibleFramePath ?? null
  );
  const [hasRenderableVideo, setHasRenderableVideo] = useState(false);
  const [renderSurfaceSize, setRenderSurfaceSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number } | null>(() =>
    typeof window === 'undefined'
      ? null
      : { width: window.innerWidth, height: window.innerHeight }
  );
  const [fallbackFrameRefreshTick, setFallbackFrameRefreshTick] = useState(0);
  const [desktopDockPosition, setDesktopDockPosition] = useState<{ x: number; y: number } | null>(
    null
  );
  const playerRootRef = useRef<HTMLDivElement | null>(null);
  const webRtcBackgroundVideoRef = useRef<HTMLVideoElement | null>(null);
  const desktopDockDragRef = useRef<{
    pointerId: number;
    startPointerX: number;
    startPointerY: number;
    startDockX: number;
    startDockY: number;
    dockWidth: number;
    dockHeight: number;
  } | null>(null);

  useEffect(() => {
    if (!hideWindowChrome) {
      return;
    }
    setDesktopDockExpanded(true);
    setDesktopDockPosition(null);
  }, [hideWindowChrome, stream.sessionId, stream.streamId]);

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

  const handleDesktopDockPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-dock-action="true"]')) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const rootRect = playerRootRef.current?.getBoundingClientRect();
    const boundsLeft = rootRect?.left ?? 0;
    const boundsTop = rootRect?.top ?? 0;
    desktopDockDragRef.current = {
      pointerId: event.pointerId,
      startPointerX: event.clientX,
      startPointerY: event.clientY,
      startDockX: rect.left - boundsLeft,
      startDockY: rect.top - boundsTop,
      dockWidth: rect.width,
      dockHeight: rect.height,
    };
    setDesktopDockPosition({ x: rect.left - boundsLeft, y: rect.top - boundsTop });
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture can fail if the rail unmounts mid-drag.
    }
  }, []);

  const metadataSurfaceSize = useMemo(() => {
    if (streamType !== 'desktop') {
      return null;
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
  }, [stream.frames, streamType]);

  const shouldRenderInMetadataAspect =
    !mobileClient &&
    streamType === 'desktop' &&
    aspectRatioMismatch(renderSurfaceSize, metadataSurfaceSize);
  const effectiveRenderSurfaceSize =
    shouldRenderInMetadataAspect && metadataSurfaceSize ? metadataSurfaceSize : renderSurfaceSize;
  const encodedFrameCropStyle =
    shouldRenderInMetadataAspect && renderSurfaceSize && metadataSurfaceSize
      ? {
          height: '100%',
          width: `${(renderSurfaceSize.width / metadataSurfaceSize.width) * 100}%`,
          maxWidth: 'none',
        }
      : null;

  useEffect(() => {
    setStableLastVisibleFramePath(lastVisibleFramePath ?? null);
  }, [stream.sessionId, stream.streamId]);

  useEffect(() => {
    if (typeof lastVisibleFramePath === 'string' && lastVisibleFramePath.trim().length > 0) {
      setStableLastVisibleFramePath(lastVisibleFramePath);
    }
  }, [lastVisibleFramePath]);

  useEffect(() => {
    setHasRenderableVideo(false);
  }, [stream.sessionId, stream.streamId]);

  const handleVideoMeasurement = useCallback(() => {
    onLoadedMetadata();
    const video = webRtcVideoRef.current;
    if (!video) {
      return;
    }
    const decodedFrameCount =
      typeof (video as HTMLVideoElement & { webkitDecodedFrameCount?: number })
        .webkitDecodedFrameCount === 'number'
        ? ((video as HTMLVideoElement & { webkitDecodedFrameCount?: number })
            .webkitDecodedFrameCount ?? 0)
        : 0;
    const playbackQualityFrames =
      typeof video.getVideoPlaybackQuality === 'function'
        ? video.getVideoPlaybackQuality().totalVideoFrames
        : 0;
    const hasDecodedVideoFrames =
      decodedFrameCount > 0 || playbackQualityFrames > 0 || video.currentTime > 0;
    const renderable =
      video.videoWidth > 0 &&
      video.videoHeight > 0 &&
      (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA || hasDecodedVideoFrames);
    setHasRenderableVideo(renderable);
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      setRenderSurfaceSize(prev =>
        prev?.width === video.videoWidth && prev?.height === video.videoHeight
          ? prev
          : { width: video.videoWidth, height: video.videoHeight }
      );
    }
    if (typeof video.play === 'function' && video.paused) {
      void video.play().catch(() => {
        // Ignore autoplay races; the next user gesture will recover.
      });
    }
  }, [onLoadedMetadata, webRtcConnected, webRtcRemoteStream, webRtcVideoRef]);

  useEffect(() => {
    if (!webRtcConnected || !webRtcRemoteStream) {
      setHasRenderableVideo(false);
    }
  }, [webRtcConnected, webRtcRemoteStream]);

  useEffect(() => {
    if (!webRtcConnected || !webRtcRemoteStream) {
      setRenderSurfaceSize(null);
    }
  }, [webRtcConnected, webRtcRemoteStream, stream.sessionId, stream.streamId]);

  useEffect(() => {
    setFallbackFrameRefreshTick(0);
  }, [stream.sessionId, stream.streamId]);

  useEffect(() => {
    if (!webRtcConnected || !webRtcRemoteStream) {
      return;
    }
    const video = webRtcVideoRef.current;
    if (!video) {
      return;
    }

    handleVideoMeasurement();
    const rafId = window.requestAnimationFrame(() => {
      handleVideoMeasurement();
    });
    const delayedTimer = window.setTimeout(() => {
      handleVideoMeasurement();
    }, 120);

    const handleResize = () => {
      handleVideoMeasurement();
    };

    video.addEventListener('resize', handleResize);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        handleVideoMeasurement();
      });
      observer.observe(video);
      if (interactiveContainerRef.current) {
        observer.observe(interactiveContainerRef.current);
      }
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(delayedTimer);
      video.removeEventListener('resize', handleResize);
      observer?.disconnect();
    };
  }, [
    handleVideoMeasurement,
    interactiveContainerRef,
    webRtcConnected,
    webRtcRemoteStream,
    webRtcVideoRef,
  ]);

  useEffect(() => {
    const video = webRtcVideoRef.current;
    const backgroundVideo = webRtcBackgroundVideoRef.current;
    if (!video) {
      return;
    }

    if (webRtcConnected && webRtcRemoteStream) {
      if (video.srcObject !== webRtcRemoteStream) {
        video.srcObject = webRtcRemoteStream;
        console.log('[WebRTCLiveStreamWindow] Attached remote stream to video element', {
          trackCount: webRtcRemoteStream.getTracks().length,
          active: webRtcRemoteStream.active,
        });
      }
      if (backgroundVideo && backgroundVideo.srcObject !== webRtcRemoteStream) {
        backgroundVideo.srcObject = webRtcRemoteStream;
      }
      void video.play().catch(() => {
        // Ignore autoplay races; the next user gesture will recover.
      });
      if (backgroundVideo && typeof backgroundVideo.play === 'function' && backgroundVideo.paused) {
        void backgroundVideo.play().catch(() => {
          // Ignore autoplay races; the next user gesture will recover.
        });
      }
      return;
    }

    if (video.srcObject) {
      video.srcObject = null;
    }
    if (backgroundVideo?.srcObject) {
      backgroundVideo.srcObject = null;
    }
  }, [webRtcBackgroundVideoRef, webRtcConnected, webRtcRemoteStream, webRtcVideoRef]);

  const shouldUseImageFallback = allowFrameFallback;
  const displayFallbackFramePath = shouldUseImageFallback
    ? (lastVisibleFramePath ?? stableLastVisibleFramePath)
    : null;
  const hasLiveRemoteVideoTrack = Boolean(
    webRtcRemoteStream?.getVideoTracks().some(track => track.readyState === 'live')
  );
  const hasConnectedRemoteVideoTrack =
    webRtcConnected && Boolean(webRtcRemoteStream) && hasLiveRemoteVideoTrack;
  const prefersConnectedVideoSurface = hasConnectedRemoteVideoTrack;

  const appendFrameRefreshTick = useCallback(
    (src: string | undefined): string | undefined => {
      if (!src) {
        return src;
      }
      try {
        const url = new URL(
          src,
          typeof window !== 'undefined' ? window.location.origin : 'http://aglit.local'
        );
        url.searchParams.set('frameTs', String(fallbackFrameRefreshTick));
        return /^https?:\/\//i.test(src)
          ? url.toString()
          : `${url.pathname}${url.search}${url.hash}`;
      } catch {
        const joiner = src.includes('?') ? '&' : '?';
        return `${src}${joiner}frameTs=${encodeURIComponent(String(fallbackFrameRefreshTick))}`;
      }
    },
    [fallbackFrameRefreshTick]
  );

  const buildScopedLatestFrameSrc = (): string | undefined => {
    return undefined;
  };
  const scopedLatestFrameSrc = buildScopedLatestFrameSrc();
  const resolvedDisplayFallbackFrameSrc = displayFallbackFramePath
    ? resolveSessionAssetSrc([displayFallbackFramePath])
    : undefined;
  const lastVisibleFrameSrc =
    appendFrameRefreshTick(resolvedDisplayFallbackFrameSrc) ?? scopedLatestFrameSrc;
  const {
    waitingForDecodedVideo,
    showFallbackFrame,
    showStatusOverlay: shouldShowStatusOverlay,
    shouldRefreshFallbackFrame,
  } = resolveWebRtcLiveStreamRenderState({
    hasFallbackFrame: Boolean(lastVisibleFrameSrc),
    hasConnectedRemoteVideoTrack,
    hasRenderableVideo,
  });

  useEffect(() => {
    if (!shouldRefreshFallbackFrame) {
      return;
    }

    const interval = window.setInterval(() => {
      setFallbackFrameRefreshTick(previous => previous + 1);
    }, 350);

    return () => {
      window.clearInterval(interval);
    };
  }, [shouldRefreshFallbackFrame]);

  const renderSurfaceAspectRatio =
    !mobileClient &&
    effectiveRenderSurfaceSize &&
    effectiveRenderSurfaceSize.width > 0 &&
    effectiveRenderSurfaceSize.height > 0
      ? `${effectiveRenderSurfaceSize.width} / ${effectiveRenderSurfaceSize.height}`
      : undefined;
  const shouldUseTinyLandscapeStreamLayout =
    !isPreview &&
    !mobileClient &&
    streamType === 'desktop' &&
    Boolean(viewportSize) &&
    viewportSize!.width < 640 &&
    viewportSize!.height > viewportSize!.width;
  const tinyLandscapeContentStyle =
    shouldUseTinyLandscapeStreamLayout && viewportSize
      ? {
          position: 'absolute' as const,
          width: `${viewportSize.height}px`,
          height: `${viewportSize.width}px`,
          left: '50%',
          top: '50%',
          transform: 'translate(-50%, -50%) rotate(90deg)',
          transformOrigin: 'center center',
        }
      : null;
  const renderFallbackFrame = () => {
    if (!lastVisibleFrameSrc) {
      return null;
    }

    return (
      <SecureImage
        src={lastVisibleFrameSrc}
        alt={t('liveStream.visualWindow.frameAlt', { index: visualFrames.length || 1 })}
        className="h-full w-full max-h-full max-w-full object-contain"
        draggable={false}
      />
    );
  };
  const showStatusOverlay =
    !isPreview &&
    shouldShowStatusOverlay &&
    (Boolean(webRtcUnavailableMessage) || !prefersConnectedVideoSurface || waitingForDecodedVideo);
  const connectingStatusText =
    streamType === 'desktop'
      ? 'Connecting to interactive desktop...'
      : t('liveStream.visualWindow.connectingLiveStream');
  const statusOverlay = showStatusOverlay ? (
    <div
      className={`relative z-10 flex items-center gap-2 rounded-md px-3 py-2 text-slate-300 ${
        showFallbackFrame ? 'bg-slate-950/78 shadow-lg backdrop-blur' : ''
      }`}
    >
      {webRtcBootstrapping || waitingForDecodedVideo ? (
        <Loader2 className="h-8 w-8 animate-spin" />
      ) : null}
      <span className="text-xs">
        {webRtcBootstrapping || waitingForDecodedVideo
          ? connectingStatusText
          : (webRtcUnavailableMessage ?? 'Live stream unavailable.')}
      </span>
    </div>
  ) : null;

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handlePointerMove = (event: globalThis.PointerEvent) => {
      const dragState = desktopDockDragRef.current;
      if (!dragState || event.pointerId !== dragState.pointerId) {
        return;
      }
      event.preventDefault();
      const nextX = dragState.startDockX + event.clientX - dragState.startPointerX;
      const nextY = dragState.startDockY + event.clientY - dragState.startPointerY;
      const rootRect = playerRootRef.current?.getBoundingClientRect();
      const boundsWidth = rootRect?.width ?? window.innerWidth;
      const boundsHeight = rootRect?.height ?? window.innerHeight;
      const maxX = Math.max(8, boundsWidth - dragState.dockWidth - 8);
      const maxY = Math.max(8, boundsHeight - dragState.dockHeight - 8);
      setDesktopDockPosition({
        x: Math.min(Math.max(8, nextX), maxX),
        y: Math.min(Math.max(8, nextY), maxY),
      });
    };

    const handlePointerUp = (event: globalThis.PointerEvent) => {
      const dragState = desktopDockDragRef.current;
      if (!dragState || event.pointerId !== dragState.pointerId) {
        return;
      }
      desktopDockDragRef.current = null;
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, []);

  const floatingDesktopControls = useMemo(() => {
    if (!hideWindowChrome || !showControls) {
      return null;
    }
    const dockPositionStyle = desktopDockPosition
      ? { left: `${desktopDockPosition.x}px`, top: `${desktopDockPosition.y}px` }
      : undefined;
    const dockPositionClassName = desktopDockPosition
      ? 'left-0 top-0'
      : shouldUseTinyLandscapeStreamLayout
        ? 'right-4 top-[9rem]'
        : 'right-3 top-[max(3.5rem,env(safe-area-inset-top))]';
    const backButtonClassName = shouldUseTinyLandscapeStreamLayout
      ? 'pointer-events-auto absolute right-4 top-[5.25rem] z-50 inline-flex h-11 w-11 items-center justify-center rounded-full border border-slate-500/45 bg-slate-900/86 text-white shadow-[0_8px_24px_rgba(15,23,42,0.32)] backdrop-blur-md transition hover:bg-slate-800/95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-200/80'
      : 'pointer-events-auto absolute left-[max(0.75rem,env(safe-area-inset-left))] top-[max(0.75rem,env(safe-area-inset-top))] z-50 inline-flex h-11 w-11 items-center justify-center rounded-full border border-slate-500/45 bg-slate-900/86 text-white shadow-[0_8px_24px_rgba(15,23,42,0.32)] backdrop-blur-md transition hover:bg-slate-800/95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-200/80';
    const controlsContent = floatingRightContent ?? rightContent;
    if (shouldUseTinyLandscapeStreamLayout) {
      return (
        <>
          {onBack ? (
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
              className="pointer-events-auto absolute right-3 top-[9rem] z-[80] w-[5.75rem] rounded-2xl px-1.5 py-1.5 backdrop-blur-md"
              style={{
                background: 'rgba(30, 41, 59, 0.92)',
                border: '1px solid rgba(15, 23, 42, 0.5)',
                boxShadow:
                  '0 14px 34px rgba(15, 23, 42, 0.38), 0 0 0 1px rgba(255, 255, 255, 0.22) inset',
                color: '#ffffff',
              }}
            >
              {controlsContent}
            </div>
          ) : null}
        </>
      );
    }
    return (
      <>
        {onBack ? (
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
        <div
          className={`pointer-events-auto absolute z-[70] max-h-[calc(100%-4.5rem)] cursor-grab touch-none active:cursor-grabbing ${dockPositionClassName}`}
          style={dockPositionStyle}
          onPointerDown={handleDesktopDockPointerDown}
        >
          <div
            className="flex max-h-[inherit] w-[5.75rem] flex-col items-stretch overflow-visible rounded-2xl px-1.5 py-1.5 backdrop-blur-md"
            style={{
              background: 'rgba(30, 41, 59, 0.9)',
              border: '1px solid rgba(15, 23, 42, 0.5)',
              boxShadow:
                '0 14px 34px rgba(15, 23, 42, 0.38), 0 0 0 1px rgba(255, 255, 255, 0.22) inset',
              color: '#ffffff',
            }}
          >
            <div className="flex min-h-0 flex-col items-stretch overflow-visible">
              <div
                className="flex h-4 items-center justify-center text-white/55"
                aria-label="Drag stream controls"
              >
                <GripHorizontal className="h-3.5 w-3.5" strokeWidth={2} />
              </div>
              <div className="flex flex-col items-stretch border-b border-slate-400/25 pb-1">
                <button
                  type="button"
                  data-dock-action="true"
                  onClick={() => setDesktopDockExpanded(current => !current)}
                  className="inline-flex min-h-11 w-full min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1.5 py-1 text-white transition hover:bg-white/10 focus-visible:outline-none"
                  style={{
                    color: '#ffffff',
                  }}
                  aria-expanded={desktopDockExpanded}
                  aria-label={desktopDockExpanded ? 'Collapse controls menu' : 'Open controls menu'}
                >
                  <span className="text-[10px] font-semibold leading-none tracking-normal text-white">
                    {desktopDockExpanded ? 'Collapse' : 'Expand'}
                  </span>
                  {desktopDockExpanded ? (
                    <Minimize2 className="h-4 w-4" />
                  ) : (
                    <Maximize2 className="h-4 w-4" />
                  )}
                </button>
              </div>
              {desktopDockExpanded && (floatingRightContent ?? rightContent) ? (
                <div
                  data-dock-action="true"
                  className="relative flex min-h-0 w-full flex-col items-stretch overflow-visible pt-1"
                >
                  {controlsContent}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </>
    );
  }, [
    desktopDockPosition,
    desktopDockExpanded,
    handleDesktopDockPointerDown,
    hideWindowChrome,
    onBack,
    floatingRightContent,
    rightContent,
    showControls,
    shouldUseTinyLandscapeStreamLayout,
    t,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const debugState = {
      component: 'WebRTCLiveStreamPlayer',
      workspaceId: getRemoteWorkspaceIdFromLocation(),
      sessionId: stream.sessionId ?? null,
      streamId: stream.streamId ?? null,
      allowFrameFallback,
      hideWindowChrome,
      showControls,
      desktopDockExpanded,
      floatingDesktopControlsRendered: Boolean(floatingDesktopControls),
      rightContentRendered: Boolean(rightContent),
      floatingRightContentRendered: Boolean(floatingRightContent),
      tinyLandscapeStreamLayout: shouldUseTinyLandscapeStreamLayout,
      viewportSize,
      webRtcConnected,
      webRtcBootstrapping,
      hasRenderableVideo,
      hasRemoteStream: Boolean(webRtcRemoteStream),
      hasLiveRemoteVideoTrack,
      hasConnectedRemoteVideoTrack,
      waitingForDecodedVideo,
      prefersConnectedVideoSurface,
      shouldUseImageFallback,
      scopedLatestFrameSrc: scopedLatestFrameSrc ?? null,
      lastVisibleFrameSrc: lastVisibleFrameSrc ?? null,
      renderSurfaceSize,
      metadataSurfaceSize,
      shouldRenderInMetadataAspect,
      encodedFrameCropStyle,
      fallbackFrameRefreshTick,
      shouldRefreshFallbackFrame,
      showFallbackFrame,
      showStatusOverlay,
      webRtcUnavailableMessage: webRtcUnavailableMessage ?? null,
      visualFrameCount: visualFrames.length,
      displayFallbackFramePath: displayFallbackFramePath ?? null,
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
    allowFrameFallback,
    desktopDockExpanded,
    displayFallbackFramePath,
    fallbackFrameRefreshTick,
    floatingDesktopControls,
    floatingRightContent,
    hasRenderableVideo,
    hasLiveRemoteVideoTrack,
    hasConnectedRemoteVideoTrack,
    hideWindowChrome,
    lastVisibleFrameSrc,
    metadataSurfaceSize,
    prefersConnectedVideoSurface,
    renderSurfaceSize,
    encodedFrameCropStyle,
    scopedLatestFrameSrc,
    showFallbackFrame,
    showStatusOverlay,
    shouldRenderInMetadataAspect,
    shouldRefreshFallbackFrame,
    shouldUseImageFallback,
    shouldUseTinyLandscapeStreamLayout,
    stream.sessionId,
    stream.streamId,
    rightContent,
    showControls,
    viewportSize,
    visualFrames.length,
    webRtcBootstrapping,
    webRtcConnected,
    webRtcRemoteStream,
    webRtcUnavailableMessage,
    waitingForDecodedVideo,
  ]);

  return (
    <div
      ref={playerRootRef}
      data-testid="webrtc-live-stream-player"
      className={`${containerClasses} ${className ?? ''}`}
      style={{
        ...(isPreview && !borderless
          ? { height: `${previewHeight - 10}px`, minHeight: `${previewHeight - 10}px` }
          : {}),
        ...(fitPreviewToContent && isPreview
          ? { width: 'fit-content', maxWidth: '100%' }
          : { width: '100%' }),
        ...(hideWindowChrome || zIndex !== undefined ? { position: 'relative' as const } : {}),
        ...(zIndex !== undefined ? { zIndex } : {}),
      }}
    >
      {floatingDesktopControls}
      {!borderless && !hideWindowChrome && (
        <LiveStreamWindowHeader
          title={title}
          browserProfileId={browserProfileId}
          variant={variant}
          status={status}
          showControls={showControls}
          onBack={onBack}
          onClose={onClose}
          stream={stream}
          rightContent={rightContent}
          onFocus={onFocus}
          framesVisible={framesVisible}
          onToggleFramesVisible={onToggleFramesVisible}
          transparent={transparentHeader}
          hideTitleText={hideHeaderTitle}
        />
      )}

      <div
        ref={interactiveContainerRef}
        data-testid="webrtc-live-stream-interactive-container"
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
        } ${isInteractive ? 'cursor-none' : ''} relative flex items-center justify-center bg-black outline-none overflow-hidden`}
        style={{
          ...(isPreview && !borderless ? { height: `${previewBodyHeight}px` } : {}),
          ...(isInteractive ? { touchAction: 'none' as const } : {}),
          ...(tinyLandscapeContentStyle ?? {}),
          ...(shouldUseTinyLandscapeStreamLayout ? { zIndex: 0 } : {}),
        }}
        onClick={onClick}
        onPointerDown={onPointerDown}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onWheel={onWheel}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchCancel}
        onKeyDown={onKeyDown}
        tabIndex={isInteractive ? 0 : undefined}
        role={isInteractive ? 'application' : undefined}
        aria-label={
          isInteractive
            ? t('liveStream.visualWindow.interactiveAriaLabel', { streamType })
            : undefined
        }
      >
        {interactionBlocked ? (
          <div className="pointer-events-none absolute inset-x-4 top-4 z-20 flex justify-center">
            <div className="rounded-full border border-amber-400/40 bg-slate-950/88 px-3 py-1 text-[11px] font-medium text-amber-200 shadow-lg backdrop-blur">
              Approve or reject the pending tool to control the live stream.
            </div>
          </div>
        ) : null}
        {isInteractive && localCursorOverlay?.visible ? (
          <div
            className="pointer-events-none absolute z-30"
            style={{
              left: `${localCursorOverlay.x}px`,
              top: `${localCursorOverlay.y}px`,
              transform: 'translate(-1px, -1px)',
            }}
          >
            <div className="relative">
              <MousePointer2
                className={`h-5 w-5 drop-shadow-[0_1px_2px_rgba(0,0,0,0.7)] ${
                  localCursorOverlay.pressed ? 'scale-90 text-sky-300' : 'text-white'
                }`}
                strokeWidth={2.25}
                fill="rgba(15,23,42,0.68)"
              />
              <div
                key={localCursorOverlay.pulseKey}
                className={`absolute left-0 top-0 h-5 w-5 rounded-full border ${
                  localCursorOverlay.pressed
                    ? 'border-sky-300/90 opacity-100'
                    : 'border-white/0 opacity-0'
                }`}
                style={{
                  transform: 'translate(-2px, -2px) scale(1.35)',
                  transition: 'opacity 140ms ease-out, border-color 140ms ease-out',
                }}
              />
            </div>
          </div>
        ) : null}
        {webRtcConnected && webRtcRemoteStream ? (
          <div
            className={`relative flex h-full w-full items-center justify-center ${
              hideWindowChrome && !mobileClient ? 'px-0 py-2 sm:py-3' : hideWindowChrome ? '' : 'p-2'
            }`}
          >
            {hideWindowChrome && !mobileClient ? (
              <video
                ref={webRtcBackgroundVideoRef}
                aria-hidden="true"
                className="absolute inset-0 h-full w-full scale-110 object-cover opacity-60 blur-2xl"
                muted
                playsInline
                autoPlay
              />
            ) : null}
            {showFallbackFrame ? renderFallbackFrame() : null}
            <div
              data-testid="webrtc-live-stream-surface"
              className={`relative z-10 flex items-center justify-center overflow-hidden ${
                isInteractive ? 'cursor-none' : ''
              }`}
              style={{
                ...(isInteractive ? { touchAction: 'none' as const } : null),
                ...(mobileClient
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
              <video
                ref={webRtcVideoRef}
                data-testid="webrtc-live-stream-video"
                className={`select-none transition-opacity duration-150 ${
                  shouldUseTinyLandscapeStreamLayout
                    ? 'h-full w-full object-cover'
                    : mobileClient
                    ? 'h-auto w-auto max-h-full max-w-full object-contain'
                    : shouldRenderInMetadataAspect
                      ? 'h-full max-w-none object-fill'
                      : 'h-auto w-auto max-h-full max-w-full object-contain'
                }`}
                style={{
                  ...(encodedFrameCropStyle ?? {}),
                  ...(zoom !== 1 ? { transform: `scale(${zoom})`, transformOrigin: 'center' } : {}),
                  ...(prefersConnectedVideoSurface || hasRenderableVideo ? null : { opacity: 0 }),
                }}
                muted
                playsInline
                autoPlay
                onLoadedMetadata={handleVideoMeasurement}
                onLoadedData={handleVideoMeasurement}
                onCanPlay={handleVideoMeasurement}
                onPlaying={handleVideoMeasurement}
              />
            </div>
            {statusOverlay ? (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
                {statusOverlay}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="relative flex h-full w-full items-center justify-center">
            {showFallbackFrame ? (
              <div
                data-testid="webrtc-live-stream-fallback-surface"
                className={`relative z-10 flex items-center justify-center ${
                  isInteractive ? 'cursor-crosshair' : ''
                }`}
                style={{
                  ...(isInteractive ? { touchAction: 'none' as const } : null),
                  ...(renderSurfaceAspectRatio
                    ? {
                        aspectRatio: renderSurfaceAspectRatio,
                        width: '100%',
                        maxWidth: '100%',
                        maxHeight: '100%',
                      }
                    : { height: '100%', width: '100%' }),
                }}
              >
                {hideWindowChrome ? (
                  <div className="absolute inset-0 overflow-hidden">
                    <SecureImage
                      src={lastVisibleFrameSrc}
                      alt=""
                      aria-hidden="true"
                      className="absolute inset-0 h-full w-full scale-110 object-cover opacity-60 blur-2xl"
                      draggable={false}
                    />
                  </div>
                ) : null}
                <div
                  className={`relative flex h-full w-full items-center justify-center ${
                    hideWindowChrome ? 'px-0 py-2 sm:py-3' : ''
                  }`}
                >
                  {renderFallbackFrame()}
                </div>
              </div>
            ) : null}
            {statusOverlay}
          </div>
        )}
      </div>

      {showTimeline ? (
        <div className="flex-shrink-0 border-t border-slate-700/85 bg-[linear-gradient(180deg,rgba(15,23,42,0.74),rgba(2,6,23,0.92))] backdrop-blur-xl">
          <div className="flex gap-1 overflow-x-auto px-2 py-2.5 scrollbar-thin scrollbar-thumb-slate-700 scrollbar-track-slate-900">
            {visualFrames.length === 0 ? (
              <div className="flex min-h-[43px] items-center px-2 text-[11px] text-slate-400">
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
                  <div className="text-center text-[7px] text-slate-500 mb-0.5 font-mono">
                    {formatTimestamp(frame.timestamp).slice(3)}
                  </div>
                  <div className="relative" style={{ width: 56, height: 35 }}>
                    <SecureImage
                      src={thumbSrc ?? ''}
                      assetId={frame.path}
                      alt={t('liveStream.visualWindow.frameAlt', { index: idx + 1 })}
                      className="h-[35px] w-[56px] object-contain rounded border border-slate-700 bg-black"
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
                <div className="text-center text-[7px] text-emerald-400 mb-0.5 font-mono">LIVE</div>
                <div className="flex h-[35px] w-[56px] items-center justify-center rounded border border-emerald-400 bg-black text-[10px] font-semibold uppercase tracking-[0.14em] text-emerald-300 ring-1 ring-emerald-400">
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
