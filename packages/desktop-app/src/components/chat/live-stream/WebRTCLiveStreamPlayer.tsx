import { SecureImage, resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { getRemoteDeviceId, getRemoteWorkspaceIdFromLocation } from '@/config/api';
import { getRemoteRuntime } from '@/config/remote-runtime';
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
import { ChevronDown, GripHorizontal, Loader2, MousePointer2 } from 'lucide-react';

import { LiveStreamWindowFooter } from './LiveStreamWindowFooter';
import { LiveStreamWindowHeader } from './LiveStreamWindowHeader';
import type { LiveStreamWindowVariant } from './live-stream-props';
import type { VisualStreamType } from './useVisualStreamInteraction';

type WebRTCLiveStreamPlayerProps = {
  title: string;
  browserProfileId?: string;
  variant?: LiveStreamWindowVariant;
  status: LiveStream['status'];
  showControls?: boolean;
  onClose?: () => void;
  stream: LiveStream;
  rightContent?: ReactNode;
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

const isMobileClient = (): boolean =>
  typeof window !== 'undefined' && (window as any).__AGLIT_MOBILE_CLIENT__ === true;

const getInitialDesktopDockPosition = (): { x: number; y: number } => ({
  x: 16,
  y: isMobileClient() ? 56 : 16,
});

const getDesktopDockMinY = (): number => (isMobileClient() ? 56 : 8);

export const WebRTCLiveStreamPlayer = memo(function WebRTCLiveStreamPlayer({
  title,
  browserProfileId,
  variant = 'full',
  status,
  showControls = true,
  onClose,
  stream,
  rightContent,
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
  const hideWindowChrome = !isPreview && streamType === 'desktop' && !forceWindowChrome;
  const [desktopDockCollapsed, setDesktopDockCollapsed] = useState(false);
  const [desktopDockPosition, setDesktopDockPosition] = useState(getInitialDesktopDockPosition);
  const [stableLastVisibleFramePath, setStableLastVisibleFramePath] = useState<string | null>(
    lastVisibleFramePath ?? null
  );
  const [hasRenderableVideo, setHasRenderableVideo] = useState(false);
  const [renderSurfaceSize, setRenderSurfaceSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [fallbackFrameRefreshTick, setFallbackFrameRefreshTick] = useState(0);
  const webRtcBackgroundVideoRef = useRef<HTMLVideoElement | null>(null);
  const desktopDockDragStateRef = useRef<{
    pointerId: number;
    originX: number;
    originY: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const suppressDesktopDockClickRef = useRef(false);

  useEffect(() => {
    if (!hideWindowChrome) {
      return;
    }
    setDesktopDockCollapsed(false);
    setDesktopDockPosition(getInitialDesktopDockPosition());
  }, [hideWindowChrome, stream.sessionId, stream.streamId]);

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
  const prefersConnectedVideoSurface =
    webRtcConnected && Boolean(webRtcRemoteStream) && hasLiveRemoteVideoTrack && hasRenderableVideo;
  const normalizedStreamStatus = typeof status === 'string' ? status.trim().toLowerCase() : '';
  const isDeadStreamStatus =
    normalizedStreamStatus === 'ended' ||
    normalizedStreamStatus === 'stopped' ||
    normalizedStreamStatus === 'completed' ||
    normalizedStreamStatus === 'error';
  const shouldRefreshFallbackFrame = false;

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
    if (!shouldUseImageFallback) {
      return undefined;
    }
    if (!stream.sessionId || !stream.streamId) {
      return undefined;
    }
    const prefix = getRemoteRuntime().apiBasePath;
    if (!prefix) {
      return undefined;
    }
    const url =
      typeof window !== 'undefined'
        ? new URL(
            `${prefix}/session-assets/${encodeURIComponent(stream.sessionId)}/live-streams/frame/${encodeURIComponent(stream.streamId)}`,
            window.location.origin
          )
        : null;
    if (!url) {
      return undefined;
    }
    if (typeof window !== 'undefined') {
      const locationParams = new URLSearchParams(window.location.search);
      const workspaceId = getRemoteWorkspaceIdFromLocation();
      const deviceId = getRemoteDeviceId();
      const agentId =
        typeof stream.agentId === 'string' && stream.agentId.trim().length > 0
          ? stream.agentId.trim()
          : null;

      if (workspaceId && !url.searchParams.has('workspaceId')) {
        url.searchParams.set('workspaceId', workspaceId);
      }
      if (deviceId && !url.searchParams.has('deviceId')) {
        url.searchParams.set('deviceId', deviceId);
      }
      if (agentId && !url.searchParams.has('agentId')) {
        url.searchParams.set('agentId', agentId);
      }
      if (stream.sessionId && !url.searchParams.has('sessionId')) {
        url.searchParams.set('sessionId', stream.sessionId);
      }
      const surface = locationParams.get('surface')?.trim();
      const mode = locationParams.get('mode')?.trim();
      if (surface && !url.searchParams.has('surface')) {
        url.searchParams.set('surface', surface);
      }
      if (mode && !url.searchParams.has('mode')) {
        url.searchParams.set('mode', mode);
      }
      if (shouldRefreshFallbackFrame) {
        url.searchParams.set('frameTs', String(fallbackFrameRefreshTick));
      }
    }
    return url.toString();
  };
  const scopedLatestFrameSrc = buildScopedLatestFrameSrc();
  const resolvedDisplayFallbackFrameSrc = displayFallbackFramePath
    ? resolveSessionAssetSrc([displayFallbackFramePath])
    : undefined;
  const lastVisibleFrameSrc =
    appendFrameRefreshTick(resolvedDisplayFallbackFrameSrc) ?? scopedLatestFrameSrc;
  const renderSurfaceAspectRatio =
    renderSurfaceSize && renderSurfaceSize.width > 0 && renderSurfaceSize.height > 0
      ? `${renderSurfaceSize.width} / ${renderSurfaceSize.height}`
      : undefined;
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
  const showFallbackFrame =
    Boolean(lastVisibleFrameSrc) && isDeadStreamStatus && !prefersConnectedVideoSurface;
  const showStatusOverlay =
    !isPreview &&
    !showFallbackFrame &&
    (Boolean(webRtcUnavailableMessage) || !prefersConnectedVideoSurface);
  const statusOverlay = showStatusOverlay ? (
    <div
      className={`relative z-10 flex items-center gap-2 rounded-md px-3 py-2 text-slate-300 ${
        showFallbackFrame ? 'bg-slate-950/78 shadow-lg backdrop-blur' : ''
      }`}
    >
      {webRtcBootstrapping ? <Loader2 className="h-8 w-8 animate-spin" /> : null}
      <span className="text-xs">
        {webRtcBootstrapping
          ? t('liveStream.visualWindow.connectingLiveStream')
          : (webRtcUnavailableMessage ?? 'Live stream unavailable.')}
      </span>
    </div>
  ) : null;

  const clampDesktopDockPosition = useCallback((x: number, y: number) => {
    if (typeof window === 'undefined') {
      return { x, y };
    }
    const minY = getDesktopDockMinY();
    const maxX = Math.max(8, window.innerWidth - 300);
    const maxY = Math.max(minY, window.innerHeight - 112);
    return {
      x: Math.min(Math.max(8, x), maxX),
      y: Math.min(Math.max(minY, y), maxY),
    };
  }, []);

  const handleDesktopDockPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!hideWindowChrome) {
        return;
      }
      desktopDockDragStateRef.current = {
        pointerId: event.pointerId,
        originX: desktopDockPosition.x,
        originY: desktopDockPosition.y,
        startX: event.clientX,
        startY: event.clientY,
        moved: false,
      };
      (event.currentTarget as HTMLDivElement).setPointerCapture(event.pointerId);
    },
    [desktopDockPosition.x, desktopDockPosition.y, hideWindowChrome]
  );

  const handleDesktopDockPointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const dragState = desktopDockDragStateRef.current;
      if (!dragState || dragState.pointerId !== event.pointerId) {
        return;
      }
      const nextX = dragState.originX + (event.clientX - dragState.startX);
      const nextY = dragState.originY + (event.clientY - dragState.startY);
      if (
        !dragState.moved &&
        Math.abs(nextX - dragState.originX) + Math.abs(nextY - dragState.originY) > 4
      ) {
        dragState.moved = true;
      }
      setDesktopDockPosition(clampDesktopDockPosition(nextX, nextY));
    },
    [clampDesktopDockPosition]
  );

  const handleDesktopDockPointerUp = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const dragState = desktopDockDragStateRef.current;
    if (!dragState || dragState.pointerId !== event.pointerId) {
      return;
    }
    if (dragState.moved) {
      suppressDesktopDockClickRef.current = true;
      window.setTimeout(() => {
        suppressDesktopDockClickRef.current = false;
      }, 0);
    }
    desktopDockDragStateRef.current = null;
    if ((event.currentTarget as HTMLDivElement).hasPointerCapture(event.pointerId)) {
      (event.currentTarget as HTMLDivElement).releasePointerCapture(event.pointerId);
    }
  }, []);

  const handleDesktopDockClickCapture = useCallback((event: MouseEvent<HTMLDivElement>) => {
    if (!suppressDesktopDockClickRef.current) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    suppressDesktopDockClickRef.current = false;
  }, []);

  const floatingDesktopControls = useMemo(() => {
    if (!hideWindowChrome || !showControls) {
      return null;
    }
    const dockStyle = {
      left: `${desktopDockPosition.x}px`,
      top: `${desktopDockPosition.y}px`,
    };
    return (
      <div className="absolute z-40 pointer-events-auto" style={dockStyle}>
        <div
          className="flex cursor-grab flex-col items-start gap-2 rounded-[1.4rem] border border-white/12 bg-slate-950/72 px-2 py-2 text-white shadow-2xl backdrop-blur-xl active:cursor-grabbing"
          onClickCapture={handleDesktopDockClickCapture}
          onPointerDown={handleDesktopDockPointerDown}
          onPointerMove={handleDesktopDockPointerMove}
          onPointerUp={handleDesktopDockPointerUp}
          onPointerCancel={handleDesktopDockPointerUp}
        >
          <div className="flex items-center gap-1">
            <div
              className="flex items-center justify-center rounded-full px-1.5 py-1 text-slate-300"
              aria-hidden="true"
            >
              <GripHorizontal className="h-4 w-4" />
            </div>
            {onBack ? (
              <button
                type="button"
                data-dock-action="true"
                onClick={onBack}
                className="inline-flex min-w-[54px] flex-col items-center justify-center gap-0.5 rounded-xl px-1.5 py-1 text-white/95 transition hover:bg-white/10 hover:text-white focus-visible:outline-none"
                aria-label={t('chatHeader.goBack')}
              >
                <span className="text-[10px] font-semibold leading-none tracking-normal text-white/70">
                  Back
                </span>
                <span className="text-2xl leading-none">‹</span>
              </button>
            ) : null}
            <button
              type="button"
              data-dock-action="true"
              onClick={() => setDesktopDockCollapsed(current => !current)}
              className="inline-flex min-w-[54px] flex-col items-center justify-center gap-1 rounded-xl px-1.5 py-1 text-white/90 transition hover:bg-white/10 hover:text-white focus-visible:outline-none"
              aria-expanded={!desktopDockCollapsed}
              aria-label={desktopDockCollapsed ? 'Open controls menu' : 'Collapse controls menu'}
            >
              <span className="text-[10px] font-semibold leading-none tracking-normal text-white/70">
                Expand
              </span>
              <ChevronDown
                className={`h-4 w-4 transition-transform ${desktopDockCollapsed ? '' : 'rotate-180'}`}
              />
            </button>
          </div>
          {!desktopDockCollapsed ? (
            <div
              data-dock-action="true"
              className="flex w-full flex-col items-stretch gap-1 border-t border-white/10 pt-2"
            >
              {rightContent}
            </div>
          ) : null}
        </div>
      </div>
    );
  }, [
    desktopDockCollapsed,
    desktopDockPosition.x,
    desktopDockPosition.y,
    handleDesktopDockClickCapture,
    handleDesktopDockPointerDown,
    handleDesktopDockPointerMove,
    handleDesktopDockPointerUp,
    hideWindowChrome,
    onBack,
    rightContent,
    showControls,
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
      webRtcConnected,
      webRtcBootstrapping,
      hasRenderableVideo,
      hasRemoteStream: Boolean(webRtcRemoteStream),
      hasLiveRemoteVideoTrack,
      prefersConnectedVideoSurface,
      shouldUseImageFallback,
      scopedLatestFrameSrc: scopedLatestFrameSrc ?? null,
      lastVisibleFrameSrc: lastVisibleFrameSrc ?? null,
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
    displayFallbackFramePath,
    fallbackFrameRefreshTick,
    hasRenderableVideo,
    hasLiveRemoteVideoTrack,
    lastVisibleFrameSrc,
    prefersConnectedVideoSurface,
    scopedLatestFrameSrc,
    showFallbackFrame,
    showStatusOverlay,
    shouldRefreshFallbackFrame,
    shouldUseImageFallback,
    stream.sessionId,
    stream.streamId,
    visualFrames.length,
    webRtcBootstrapping,
    webRtcConnected,
    webRtcRemoteStream,
    webRtcUnavailableMessage,
  ]);

  return (
    <div
      data-testid="webrtc-live-stream-player"
      className={`${containerClasses} ${className ?? ''}`}
      style={{
        ...(isPreview && !borderless
          ? { height: `${previewHeight - 10}px`, minHeight: `${previewHeight - 10}px` }
          : {}),
        ...(fitPreviewToContent && isPreview
          ? { width: 'fit-content', maxWidth: '100%' }
          : { width: '100%' }),
        ...(zIndex !== undefined ? { zIndex, position: 'relative' as const } : {}),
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
        className={`${isPreview ? (borderless ? 'flex-1' : '') : borderless ? 'min-h-0 flex-1' : 'min-h-[420px] flex-1'} ${isInteractive ? 'cursor-none' : ''} relative flex items-center justify-center bg-black outline-none overflow-hidden`}
        style={{
          ...(isPreview && !borderless ? { height: `${previewBodyHeight}px` } : {}),
          ...(isInteractive ? { touchAction: 'none' as const } : {}),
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
              hideWindowChrome ? 'px-0 py-2 sm:py-3' : 'p-2'
            }`}
          >
            {hideWindowChrome ? (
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
              className={`relative z-10 flex items-center justify-center ${
                isInteractive ? 'cursor-none' : ''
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
              <video
                ref={webRtcVideoRef}
                data-testid="webrtc-live-stream-video"
                className="h-auto w-auto max-h-full max-w-full select-none object-contain transition-opacity duration-150"
                style={{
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
