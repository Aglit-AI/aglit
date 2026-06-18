import { getRuntimeAPI } from '@/api/runtime-api';
import { SecureImage, resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { getRemoteWorkspaceIdFromLocation } from '@/config/api';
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
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { LiveStream, VisualFrame } from '@aglit-ai/types';
import { RuntimeApiEndpoint } from '@aglit-ai/types';
import { GripVertical, Loader2, Maximize, Minimize } from 'lucide-react';

import { detectMobileEmbed } from '../../../utils/mobileEmbed';
import { LiveStreamWindowFooter } from './LiveStreamWindowFooter';
import type { LiveStreamWindowVariant } from './live-stream-props';
import { shouldUseTinyLandscapeVisualStreamLayout } from './tinyLandscapeVisualStreamLayout';
import type { VisualStreamType } from './useVisualStreamInteraction';
import type { LocalCursorOverlayState } from './useWebRtcLiveStreamInteractions';
import { getLatestVisualFramePath } from './webRtcLiveStreamPlayerFrames';
import { resolveWebRtcLiveStreamRenderState } from './webRtcLiveStreamRenderState';

type WebRTCLiveStreamPlayerProps = {
  variant?: LiveStreamWindowVariant;
  showControls?: boolean;
  stream: LiveStream;
  rightContent?: ReactNode;
  floatingRightContent?: ReactNode;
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
  localCursorOverlay?: LocalCursorOverlayState;
  interactionBlocked?: boolean;
  suppressInteractionBlockedNotice?: boolean;
  streamType: VisualStreamType;
  interactiveContainerRef: RefObject<HTMLDivElement | null>;
  onClick?: (event: MouseEvent<HTMLDivElement>) => void;
  onMouseDown?: (event: MouseEvent<HTMLDivElement>) => void;
  onMouseMove?: (event: MouseEvent<HTMLDivElement>) => void;
  onMouseUp?: (event: MouseEvent<HTMLDivElement>) => void;
  onPointerDown?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerEnter?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerLeave?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerMove?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerCancel?: (event: PointerEvent<HTMLDivElement>) => void;
  onDoubleClick?: (event: MouseEvent<HTMLDivElement>) => void;
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
  onWheel?: (event: WheelEvent<HTMLDivElement>) => void;
  onTouchStart?: (event: TouchEvent<HTMLDivElement>) => void;
  onTouchMove?: (event: TouchEvent<HTMLDivElement>) => void;
  onTouchEnd?: (event: TouchEvent<HTMLDivElement>) => void;
  onTouchCancel?: (event: TouchEvent<HTMLDivElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  /** Called when local files are dropped onto the interactive stream area.
   * Coordinates are client-relative to the container; caller converts + forwards to remote + attachments.
   */
  onDropFiles?: (files: File[], clientX: number, clientY: number) => void;
  /** Optional session key for wiring dropped remote files into the chat attachment composer. */
  attachmentSessionId?: string;
  webRtcConnected: boolean;
  webRtcRemoteStream: MediaStream | null;
  speakerAudioEnabled?: boolean;
  webRtcBootstrapping: boolean;
  webRtcUnavailableMessage?: string | null;
  webRtcVideoRef: RefObject<HTMLVideoElement | null>;
  onLoadedMetadata: () => void;
  zoom: number;
  panOffset?: { x: number; y: number };
  allowFrameFallback?: boolean;
  suppressInternalLandscapeRotation?: boolean;
  suppressStatusOverlay?: boolean;
  lastVisibleFramePath?: string | null;
  latestAnnotationReason?: string | null;
  showTimeline: boolean;
  visualFrames: VisualFrame[];
  onSelectFrame?: (timestamp: number) => void;
  onSelectLive?: () => void;
  formatTimestamp: (timestamp: number) => string;
  footerText?: string | null;
  showFooter?: boolean;
  onToggleFullscreen?: () => void;
  isFullscreenOverride?: boolean;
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

const getDecodedVideoFrameCount = (video: HTMLVideoElement): number => {
  const webkitDecodedFrameCount = (video as HTMLVideoElement & { webkitDecodedFrameCount?: number })
    .webkitDecodedFrameCount;
  const playbackQualityFrames =
    typeof video.getVideoPlaybackQuality === 'function'
      ? video.getVideoPlaybackQuality().totalVideoFrames
      : 0;
  return Math.max(
    typeof webkitDecodedFrameCount === 'number' ? webkitDecodedFrameCount : 0,
    typeof playbackQualityFrames === 'number' ? playbackQualityFrames : 0
  );
};

const hasLiveVideoTrack = (stream: MediaStream | null | undefined): boolean =>
  Boolean(stream?.getVideoTracks().some(track => track.readyState === 'live'));

const applyWebRtcVideoAudioState = (
  video: HTMLVideoElement,
  speakerAudioEnabled: boolean
): void => {
  video.muted = !speakerAudioEnabled;
  video.defaultMuted = !speakerAudioEnabled;
  video.volume = speakerAudioEnabled ? 1 : 0;
};

const WEBRTC_HOST_STATUS_POLL_INTERVAL_MS = 2_500;
const VIDEO_FRAME_FALLBACK_CAPTURE_INTERVAL_MS = 1_000;
const VIDEO_FRAME_FALLBACK_MAX_WIDTH = 1280;

type WebRtcHostActiveSession = {
  sessionId?: string;
  chatSessionId?: string;
  streamId?: string;
  hasAnswer?: boolean;
  target?: {
    streamType?: string;
    windowId?: string;
    displayId?: number;
  };
};

const getDesktopStreamPeerCount = (
  activeSessions: unknown,
  streamType: VisualStreamType,
  streamIdentity: {
    sessionId?: string;
    streamId?: string;
    displayId?: number;
  }
): number => {
  if (streamType !== 'desktop' || !Array.isArray(activeSessions)) {
    return 0;
  }
  const chatSessionId = streamIdentity.sessionId ?? '';
  const streamId = streamIdentity.streamId ?? '';
  const currentDisplayId = streamIdentity.displayId ?? null;

  return activeSessions.filter((candidate): candidate is WebRtcHostActiveSession => {
    if (!candidate || typeof candidate !== 'object') {
      return false;
    }
    const session = candidate as WebRtcHostActiveSession;
    if (!session.hasAnswer) {
      return false;
    }
    if (session.target?.streamType && session.target.streamType !== 'desktop') {
      return false;
    }
    if (chatSessionId && session.chatSessionId && session.chatSessionId !== chatSessionId) {
      return false;
    }
    if (streamId && session.streamId && session.streamId !== streamId) {
      return false;
    }
    if (
      currentDisplayId !== null &&
      typeof session.target?.displayId === 'number' &&
      session.target.displayId !== currentDisplayId
    ) {
      return false;
    }
    return true;
  }).length;
};

export const WebRTCLiveStreamPlayer = memo(function WebRTCLiveStreamPlayer({
  variant = 'full',
  showControls = true,
  stream,
  rightContent,
  floatingRightContent,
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
  localCursorOverlay,
  interactionBlocked = false,
  suppressInteractionBlockedNotice = false,
  streamType,
  interactiveContainerRef,
  onClick,
  onMouseDown,
  onMouseMove,
  onMouseUp,
  onPointerDown,
  onPointerEnter,
  onPointerLeave,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onDoubleClick,
  onContextMenu,
  onWheel,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
  onTouchCancel,
  onKeyDown,
  onDropFiles,
  webRtcConnected,
  webRtcRemoteStream,
  speakerAudioEnabled = false,
  webRtcBootstrapping,
  webRtcUnavailableMessage,
  webRtcVideoRef,
  onLoadedMetadata,
  zoom,
  panOffset = { x: 0, y: 0 },
  allowFrameFallback = true,
  suppressInternalLandscapeRotation = false,
  suppressStatusOverlay = false,
  lastVisibleFramePath,
  showTimeline,
  visualFrames,
  onSelectFrame,
  onSelectLive,
  formatTimestamp,
  footerText,
  showFooter = true,
  onToggleFullscreen,
  isFullscreenOverride = false,
}: WebRTCLiveStreamPlayerProps) {
  const { t } = useTypedTranslation();
  const mobileClient = detectMobileEmbed();
  const hideWindowChrome = !isPreview && streamType === 'desktop' && !forceWindowChrome;
  const useStableDesktopMediaSurface = streamType === 'desktop' && !isPreview;
  const streamSessionId = stream.sessionId;
  const streamStreamId = stream.streamId;
  const streamDisplayId =
    typeof (stream as LiveStream & { displayId?: unknown }).displayId === 'number'
      ? (stream as LiveStream & { displayId?: number }).displayId
      : undefined;
  const [stableLastVisibleFramePath, setStableLastVisibleFramePath] = useState<string | null>(
    lastVisibleFramePath ?? null
  );
  const latestVisualFramePath = useMemo(
    () => getLatestVisualFramePath(visualFrames),
    [visualFrames]
  );
  const [stableLastVideoFrameSrc, setStableLastVideoFrameSrc] = useState<string | null>(null);
  const [hasRenderableVideo, setHasRenderableVideo] = useState(false);
  const [renderSurfaceSize, setRenderSurfaceSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number } | null>(() =>
    typeof window === 'undefined' ? null : { width: window.innerWidth, height: window.innerHeight }
  );
  const [actionRailOffset, setActionRailOffset] = useState({ x: 0, y: 0 });
  const [desktopStreamPeerCount, setDesktopStreamPeerCount] = useState(0);
  const actionRailDragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startOffsetX: number;
    startOffsetY: number;
  } | null>(null);
  const [webRtcVideoElement, setWebRtcVideoElement] = useState<HTMLVideoElement | null>(null);
  const playerRootRef = useRef<HTMLDivElement | null>(null);
  const lastVideoFrameCaptureAtRef = useRef(0);
  const speakerAudioEnabledRef = useRef(speakerAudioEnabled);

  const [isFullscreen, setIsFullscreen] = useState(false);

  const toggleFullScreen = useCallback(async () => {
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
  }, [onToggleFullscreen]);

  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(
        !!document.fullscreenElement && document.fullscreenElement === playerRootRef.current
      );
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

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
    if (typeof window === 'undefined' || streamType !== 'desktop' || isPreview) {
      setDesktopStreamPeerCount(0);
      return;
    }

    let disposed = false;
    let timerId: number | null = null;

    const pollHostStatus = async () => {
      try {
        const body = await getRuntimeAPI().requestEndpoint(
          RuntimeApiEndpoint.GET_REMOTE_DESKTOP_WEB_RTC_HOST_STATUS,
          { input: {} }
        );
        if (disposed) {
          return;
        }
        const activeSessions = (body as { activeSessions?: unknown })?.activeSessions;
        setDesktopStreamPeerCount(
          getDesktopStreamPeerCount(activeSessions, streamType, {
            sessionId: streamSessionId,
            streamId: streamStreamId,
            displayId: streamDisplayId,
          })
        );
      } catch {
        if (!disposed) {
          setDesktopStreamPeerCount(0);
        }
      } finally {
        if (!disposed) {
          timerId = window.setTimeout(pollHostStatus, WEBRTC_HOST_STATUS_POLL_INTERVAL_MS);
        }
      }
    };

    void pollHostStatus();
    return () => {
      disposed = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [isPreview, streamDisplayId, streamSessionId, streamStreamId, streamType]);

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
    !mobileClient &&
    streamType === 'desktop' &&
    renderSurfaceSize == null &&
    metadataSurfaceSize != null;
  const shouldRenderInMetadataAspect =
    !mobileClient &&
    streamType === 'desktop' &&
    aspectRatioMismatch(renderSurfaceSize, metadataSurfaceSize);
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
    setStableLastVisibleFramePath(lastVisibleFramePath ?? null);
  }, [stream.sessionId, stream.streamId]);

  useEffect(() => {
    if (typeof lastVisibleFramePath === 'string' && lastVisibleFramePath.trim().length > 0) {
      setStableLastVisibleFramePath(lastVisibleFramePath);
    }
  }, [lastVisibleFramePath]);

  useEffect(() => {
    setHasRenderableVideo(false);
    setStableLastVideoFrameSrc(null);
    lastVideoFrameCaptureAtRef.current = 0;
  }, [stream.sessionId, stream.streamId]);

  const captureStableVideoFrame = useCallback((video: HTMLVideoElement) => {
    const now = Date.now();
    if (now - lastVideoFrameCaptureAtRef.current < VIDEO_FRAME_FALLBACK_CAPTURE_INTERVAL_MS) {
      return;
    }
    if (video.videoWidth <= 0 || video.videoHeight <= 0) {
      return;
    }
    try {
      const scale = Math.min(1, VIDEO_FRAME_FALLBACK_MAX_WIDTH / video.videoWidth);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) {
        return;
      }
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
      if (dataUrl && dataUrl !== 'data:,') {
        lastVideoFrameCaptureAtRef.current = now;
        setStableLastVideoFrameSrc(dataUrl);
      }
    } catch {
      // Some platforms can reject frame reads during renderer teardown. The
      // existing session-asset fallback remains available in that case.
    }
  }, []);

  const handleVideoMeasurement = useCallback(() => {
    onLoadedMetadata();
    const video = webRtcVideoElement ?? webRtcVideoRef.current;
    if (!video) {
      return;
    }
    const decodedFrameCount = getDecodedVideoFrameCount(video);
    const hasDecodedVideoFrames = decodedFrameCount > 0 || video.currentTime > 0;
    const renderable =
      video.videoWidth > 0 &&
      video.videoHeight > 0 &&
      (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA || hasDecodedVideoFrames);
    const hasAttachedLiveVideoTrack = hasLiveVideoTrack(video.srcObject as MediaStream | null);
    setHasRenderableVideo(previous => {
      if (renderable) {
        return true;
      }
      return previous && hasAttachedLiveVideoTrack;
    });
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      setRenderSurfaceSize(prev =>
        prev?.width === video.videoWidth && prev?.height === video.videoHeight
          ? prev
          : { width: video.videoWidth, height: video.videoHeight }
      );
    }
    if (renderable) {
      captureStableVideoFrame(video);
    }
    if (typeof video.play === 'function' && video.paused) {
      applyWebRtcVideoAudioState(video, speakerAudioEnabledRef.current);
      void video.play().catch(error => {
        console.warn('[WebRTCLiveStreamWindow] Failed to resume WebRTC media element:', {
          speakerAudioEnabled: speakerAudioEnabledRef.current,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }, [
    captureStableVideoFrame,
    onLoadedMetadata,
    stream.sessionId,
    webRtcVideoElement,
    webRtcVideoRef,
  ]);

  useEffect(() => {
    if (!webRtcRemoteStream) {
      setHasRenderableVideo(false);
    }
  }, [webRtcRemoteStream]);

  useEffect(() => {
    if (!webRtcRemoteStream) {
      setRenderSurfaceSize(null);
    }
  }, [webRtcRemoteStream, stream.sessionId, stream.streamId]);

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
    const scheduleVideoFrameMeasurement = () => {
      if (disposed || typeof requestVideoFrameCallback !== 'function') {
        return;
      }
      videoFrameCallbackId = requestVideoFrameCallback.call(video, () => {
        measure();
        scheduleVideoFrameMeasurement();
      });
    };

    measure();
    scheduleVideoFrameMeasurement();
    const rafId = window.requestAnimationFrame(measure);
    const delayedTimer = window.setTimeout(measure, 120);
    const intervalId = window.setInterval(measure, 250);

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
    video.addEventListener('loadeddata', measure);
    video.addEventListener('canplay', measure);
    video.addEventListener('playing', measure);
    video.addEventListener('timeupdate', measure);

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
      window.clearInterval(intervalId);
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
      video.removeEventListener('loadeddata', measure);
      video.removeEventListener('canplay', measure);
      video.removeEventListener('playing', measure);
      video.removeEventListener('timeupdate', measure);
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
      if (video.srcObject !== webRtcRemoteStream) {
        video.srcObject = webRtcRemoteStream;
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
      applyWebRtcVideoAudioState(video, speakerAudioEnabledRef.current);
      void video.play().catch(error => {
        console.warn('[WebRTCLiveStreamWindow] Failed to play WebRTC media element:', {
          speakerAudioEnabled: speakerAudioEnabledRef.current,
          error: error instanceof Error ? error.message : String(error),
        });
      });
      return;
    }

    if (video.srcObject) {
      video.srcObject = null;
    }
  }, [webRtcRemoteStream, webRtcVideoElement, webRtcVideoRef]);

  useEffect(() => {
    speakerAudioEnabledRef.current = speakerAudioEnabled;
    const video = webRtcVideoElement ?? webRtcVideoRef.current;
    if (!video) {
      return;
    }
    applyWebRtcVideoAudioState(video, speakerAudioEnabled);
    if (speakerAudioEnabled && typeof video.play === 'function' && video.paused) {
      void video.play().catch(error => {
        console.warn('[WebRTCLiveStreamWindow] Remote audio playback was blocked:', {
          speakerAudioEnabled,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }, [speakerAudioEnabled, webRtcVideoElement, webRtcVideoRef]);

  const setPrimaryVideoRef = useCallback(
    (node: HTMLVideoElement | null) => {
      (webRtcVideoRef as unknown as { current: HTMLVideoElement | null }).current = node;
      setWebRtcVideoElement(node);
      if (node) {
        applyWebRtcVideoAudioState(node, speakerAudioEnabledRef.current);
        node.playsInline = true;
        node.setAttribute('playsinline', 'true');
        node.setAttribute('webkit-playsinline', 'true');
      }
      if (node && webRtcRemoteStream && node.srcObject !== webRtcRemoteStream) {
        node.srcObject = webRtcRemoteStream;
        applyWebRtcVideoAudioState(node, speakerAudioEnabledRef.current);
        void node.play().catch(error => {
          console.warn('[WebRTCLiveStreamWindow] Failed to play WebRTC media element:', {
            speakerAudioEnabled: speakerAudioEnabledRef.current,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
    },
    [webRtcRemoteStream, webRtcVideoRef]
  );

  const shouldUseImageFallback =
    allowFrameFallback && (!useStableDesktopMediaSurface || streamType === 'desktop');
  const displayFallbackFramePath = shouldUseImageFallback
    ? (lastVisibleFramePath ?? stableLastVisibleFramePath ?? latestVisualFramePath)
    : null;
  const hasLiveRemoteVideoTrack = hasLiveVideoTrack(webRtcRemoteStream);
  const hasConnectedRemoteVideoTrack = Boolean(webRtcRemoteStream) && hasLiveRemoteVideoTrack;
  const prefersConnectedVideoSurface = hasConnectedRemoteVideoTrack;
  const shouldRevealVideoSurface = hasRenderableVideo;

  const buildScopedLatestFrameSrc = (): string | undefined => {
    return undefined;
  };
  const scopedLatestFrameSrc = buildScopedLatestFrameSrc();
  const resolvedDisplayFallbackFrameSrc = displayFallbackFramePath
    ? resolveSessionAssetSrc([displayFallbackFramePath])
    : undefined;
  const lastVisibleFrameSrc = resolvedDisplayFallbackFrameSrc ?? scopedLatestFrameSrc;
  const effectiveLastVisibleFrameSrc = stableLastVideoFrameSrc ?? lastVisibleFrameSrc;
  const {
    waitingForDecodedVideo,
    showFallbackFrame,
    showStatusOverlay: shouldShowStatusOverlay,
    shouldRefreshFallbackFrame,
  } = resolveWebRtcLiveStreamRenderState({
    hasFallbackFrame: Boolean(effectiveLastVisibleFrameSrc),
    hasConnectedRemoteVideoTrack,
    hasRenderableVideo,
    allowLiveFrameFallback:
      (isPreview && !useStableDesktopMediaSurface) ||
      streamType === 'desktop' ||
      streamType === 'app' ||
      streamType === 'browser',
  });

  const renderSurfaceAspectRatio =
    !useStableDesktopMediaSurface &&
    !mobileClient &&
    effectiveRenderSurfaceSize &&
    effectiveRenderSurfaceSize.width > 0 &&
    effectiveRenderSurfaceSize.height > 0
      ? `${effectiveRenderSurfaceSize.width} / ${effectiveRenderSurfaceSize.height}`
      : undefined;
  const shouldUseTinyLandscapeStreamLayout = shouldUseTinyLandscapeVisualStreamLayout({
    suppressInternalLandscapeRotation,
    isPreview,
    streamType,
    viewportSize,
  });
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
      if (!effectiveLastVisibleFrameSrc) {
        return null;
      }
    }

    if (!effectiveLastVisibleFrameSrc) {
      return null;
    }

    return (
      <SecureImage
        src={effectiveLastVisibleFrameSrc}
        alt={t('liveStream.visualWindow.frameAlt', { index: visualFrames.length || 1 })}
        className="h-full w-full max-h-full max-w-full rounded-[inherit] object-contain"
        style={mediaTransformStyle ?? undefined}
        draggable={false}
      />
    );
  };
  const effectiveSuppressStatusOverlay = suppressStatusOverlay && hasRenderableVideo;
  const suppressDesktopConnectingStatusOverlay =
    streamType === 'desktop' &&
    !webRtcUnavailableMessage &&
    (webRtcBootstrapping || waitingForDecodedVideo || !hasConnectedRemoteVideoTrack);
  const showStatusOverlay =
    !effectiveSuppressStatusOverlay &&
    !suppressDesktopConnectingStatusOverlay &&
    !isPreview &&
    shouldShowStatusOverlay &&
    (Boolean(webRtcUnavailableMessage) ||
      (!prefersConnectedVideoSurface && !hasConnectedRemoteVideoTrack));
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
      {webRtcBootstrapping || (waitingForDecodedVideo && !webRtcUnavailableMessage) ? (
        <Loader2 className="h-8 w-8 animate-spin" />
      ) : null}
      <span className="text-xs">
        {webRtcUnavailableMessage ??
          (webRtcBootstrapping || waitingForDecodedVideo
            ? connectingStatusText
            : 'Live stream unavailable.')}
      </span>
    </div>
  ) : null;

  const handleActionRailDragPointerDown = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      actionRailDragRef.current = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startOffsetX: actionRailOffset.x,
        startOffsetY: actionRailOffset.y,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [actionRailOffset.x, actionRailOffset.y]
  );

  const handleActionRailDragPointerMove = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    const drag = actionRailDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const nextX = Math.max(
      -280,
      Math.min(96, drag.startOffsetX + event.clientX - drag.startClientX)
    );
    const nextY = Math.max(
      -160,
      Math.min(220, drag.startOffsetY + event.clientY - drag.startClientY)
    );
    setActionRailOffset({ x: nextX, y: nextY });
  }, []);

  const handleActionRailDragPointerUp = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    const drag = actionRailDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    actionRailDragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer capture may already be released by the browser.
    }
  }, []);

  const floatingDesktopControls = useMemo(() => {
    if (!showControls || isPreview) {
      return null;
    }
    const controlsContent = floatingRightContent ?? rightContent;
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
              className="pointer-events-none absolute right-3 top-[9rem] z-[80] w-[5.75rem] rounded-2xl px-1.5 py-1.5 backdrop-blur-md"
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
                background: 'rgba(30, 41, 59, 0.92)',
                border: '1px solid rgba(15, 23, 42, 0.5)',
                boxShadow:
                  '0 14px 34px rgba(15, 23, 42, 0.38), 0 0 0 1px rgba(255, 255, 255, 0.22) inset',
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
        {hideWindowChrome && onBack ? (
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
            className={`pointer-events-none absolute z-[70] touch-none max-h-[calc(100%-4.5rem)] ${dockPositionClassName}`}
            style={{
              transform: `translate(${actionRailOffset.x}px, ${actionRailOffset.y}px)`,
            }}
            onPointerDown={stopControlEvent}
            onPointerUp={stopControlEvent}
            onClick={stopControlEvent}
            onTouchStart={stopControlEvent}
            onTouchMove={stopControlEvent}
            onTouchEnd={stopControlEvent}
            onTouchCancel={stopControlEvent}
            onMouseDown={stopControlEvent}
            onMouseUp={stopControlEvent}
          >
            <div
              className="pointer-events-auto flex max-h-[inherit] w-14 flex-col items-center overflow-visible rounded-2xl px-1 py-1 backdrop-blur-md"
              style={{
                background: 'rgba(30, 41, 59, 0.92)',
                border: '1px solid rgba(15, 23, 42, 0.5)',
                boxShadow:
                  '0 14px 34px rgba(15, 23, 42, 0.38), 0 0 0 1px rgba(255, 255, 255, 0.22) inset',
                color: '#ffffff',
              }}
            >
              <button
                type="button"
                className="mb-1 flex h-5 w-8 cursor-grab items-center justify-center rounded-full border border-white/10 bg-white/5 text-white/70 active:cursor-grabbing"
                aria-label="Drag stream controls"
                title="Drag controls"
                onPointerDown={handleActionRailDragPointerDown}
                onPointerMove={handleActionRailDragPointerMove}
                onPointerUp={handleActionRailDragPointerUp}
                onPointerCancel={handleActionRailDragPointerUp}
              >
                <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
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
    rightContent,
    actionRailOffset.x,
    actionRailOffset.y,
    showControls,
    shouldUseTinyLandscapeStreamLayout,
    t,
    handleActionRailDragPointerDown,
    handleActionRailDragPointerMove,
    handleActionRailDragPointerUp,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const summarizeFrameSourceForDebug = (value: string | null | undefined) => {
      if (!value) {
        return null;
      }
      if (value.startsWith('data:')) {
        const commaIndex = value.indexOf(',');
        const metadata = commaIndex >= 0 ? value.slice(0, commaIndex) : value.slice(0, 64);
        return `${metadata},...[${value.length} chars]`;
      }
      return value.length > 240 ? `${value.slice(0, 240)}...[${value.length} chars]` : value;
    };
    const debugState = {
      component: 'WebRTCLiveStreamPlayer',
      workspaceId: getRemoteWorkspaceIdFromLocation(),
      sessionId: stream.sessionId ?? null,
      streamId: stream.streamId ?? null,
      allowFrameFallback,
      hideWindowChrome,
      showControls,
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
      hasScopedLatestFrameSrc: Boolean(scopedLatestFrameSrc),
      scopedLatestFrameSrc: summarizeFrameSourceForDebug(scopedLatestFrameSrc),
      hasLastVisibleFrameSrc: Boolean(lastVisibleFrameSrc),
      lastVisibleFrameSrc: summarizeFrameSourceForDebug(lastVisibleFrameSrc),
      hasStableLastVideoFrameSrc: Boolean(stableLastVideoFrameSrc),
      renderSurfaceSize,
      metadataSurfaceSize,
      shouldRenderInMetadataAspect,
      encodedFrameCropStyle,
      shouldRefreshFallbackFrame,
      showFallbackFrame,
      showStatusOverlay,
      stableDesktopMediaSurface: useStableDesktopMediaSurface,
      suppressStatusOverlay: effectiveSuppressStatusOverlay,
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
    floatingDesktopControls,
    floatingRightContent,
    hasRenderableVideo,
    hasLiveRemoteVideoTrack,
    hasConnectedRemoteVideoTrack,
    hideWindowChrome,
    lastVisibleFrameSrc,
    stableLastVideoFrameSrc,
    metadataSurfaceSize,
    prefersConnectedVideoSurface,
    renderSurfaceSize,
    encodedFrameCropStyle,
    effectiveSuppressStatusOverlay,
    scopedLatestFrameSrc,
    showFallbackFrame,
    showStatusOverlay,
    shouldRenderInMetadataAspect,
    shouldRefreshFallbackFrame,
    shouldUseImageFallback,
    shouldUseTinyLandscapeStreamLayout,
    useStableDesktopMediaSurface,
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

  const streamSurfaceRadiusClass =
    isFullscreen || isFullscreenOverride
      ? 'rounded-none'
      : streamType === 'desktop'
        ? 'rounded-[10px]'
        : hideWindowChrome || isFullscreen || isFullscreenOverride
          ? 'rounded-none'
          : 'rounded-[24px]';
  const showDesktopFrameFallback = showFallbackFrame;
  const isFullscreenLike = isFullscreen || isFullscreenOverride;
  const otherDesktopControllerCount =
    streamType === 'desktop' ? Math.max(0, desktopStreamPeerCount - (webRtcConnected ? 1 : 0)) : 0;
  const desktopControllerMessage =
    otherDesktopControllerCount === 1
      ? '1 other is controlling this desktop'
      : `${otherDesktopControllerCount} others are controlling this desktop`;

  return (
    <div
      ref={playerRootRef}
      data-testid="webrtc-live-stream-player"
      className={`${containerClasses} ${className ?? ''}`}
      style={{
        ...(isFullscreenLike
          ? {
              position: 'fixed' as const,
              inset: 0,
              height: '100dvh',
              minHeight: '100dvh',
              width: '100dvw',
              maxWidth: '100dvw',
              background: '#000',
              zIndex: zIndex ?? 2_147_483_000,
            }
          : {}),
        ...(isPreview && !borderless
          ? { height: `${previewHeight - 10}px`, minHeight: `${previewHeight - 10}px` }
          : {}),
        ...(fitPreviewToContent && isPreview
          ? { width: 'fit-content', maxWidth: '100%' }
          : { width: '100%' }),
        ...(!isFullscreenLike && (!isPreview || hideWindowChrome || zIndex !== undefined)
          ? { position: 'relative' as const }
          : {}),
        ...(zIndex !== undefined ? { zIndex } : {}),
      }}
    >
      {floatingDesktopControls}
      {!mobileClient && !isPreview && !floatingDesktopControls && (
        <button
          type="button"
          onClick={toggleFullScreen}
          className="absolute top-2 right-2 z-[60] flex h-7 w-7 items-center justify-center rounded bg-black/60 text-white hover:bg-black/80 focus:outline-none focus:ring-1 focus:ring-white/50"
          title={isFullscreenLike ? 'Exit full screen' : 'Enter full screen'}
          aria-label={isFullscreenLike ? 'Exit full screen' : 'Enter full screen'}
        >
          {isFullscreenLike ? <Minimize size={14} /> : <Maximize size={14} />}
        </button>
      )}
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
        } ${isInteractive ? 'cursor-none' : ''} ${streamSurfaceRadiusClass} relative flex items-center justify-center overflow-hidden bg-black outline-none`}
        style={{
          ...(isFullscreenLike ? { height: '100dvh', minHeight: '100dvh', width: '100dvw' } : {}),
          ...(isPreview && !borderless ? { height: `${previewBodyHeight}px` } : {}),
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
        }}
        onClick={onClick}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onPointerDown={onPointerDown}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onWheelCapture={isInteractive ? onWheel : undefined}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchCancel}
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
        {otherDesktopControllerCount > 0 ? (
          <div className="pointer-events-none absolute inset-x-4 top-4 z-40 flex justify-center">
            <div className="max-w-[min(28rem,calc(100vw-2rem))] rounded-full border border-cyan-300/35 bg-slate-950/88 px-3 py-1.5 text-center text-[11px] font-medium text-cyan-100 shadow-lg backdrop-blur">
              {desktopControllerMessage}
            </div>
          </div>
        ) : null}
        {interactionBlocked && !suppressInteractionBlockedNotice ? (
          <div
            className={`pointer-events-none absolute inset-x-4 z-20 flex justify-center ${
              otherDesktopControllerCount > 0 ? 'top-12' : 'top-4'
            }`}
          >
            <div className="rounded-full border border-amber-400/40 bg-slate-950/88 px-3 py-1 text-[11px] font-medium text-amber-200 shadow-lg backdrop-blur">
              Remote control is paused until the pending approval is resolved.
            </div>
          </div>
        ) : null}
        {isInteractive && localCursorOverlay?.visible ? (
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
              <svg
                viewBox="0 0 24 24"
                className="absolute -left-0.5 -top-0.5 h-5 w-5 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]"
              >
                <path
                  d="M4 2.5 18.5 13 12 14.25 15.5 21 12.75 22.4 9.25 15.8 4 20.2z"
                  fill="white"
                  stroke="black"
                  strokeWidth="1.4"
                  strokeLinejoin="round"
                />
              </svg>
              {localCursorOverlay.pressed ? (
                <span className="absolute left-1 top-1 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/70 bg-white/10" />
              ) : null}
            </div>
          </div>
        ) : null}
        {webRtcRemoteStream || !showDesktopFrameFallback ? (
          <div
            className={`relative flex h-full w-full items-center justify-center ${
              useStableDesktopMediaSurface || (hideWindowChrome && !mobileClient)
                ? 'p-0'
                : hideWindowChrome
                  ? ''
                  : 'p-2'
            }`}
          >
            {showDesktopFrameFallback ? (
              <div
                data-testid="webrtc-live-stream-fallback-surface"
                className={`absolute inset-0 z-0 flex items-center justify-center ${streamSurfaceRadiusClass}`}
              >
                {renderFallbackFrame()}
              </div>
            ) : null}
            <div
              data-testid="webrtc-live-stream-surface"
              className={`relative z-10 flex items-center justify-center overflow-hidden ${streamSurfaceRadiusClass} ${
                isInteractive ? 'cursor-none' : ''
              }`}
              style={{
                ...(isInteractive ? { touchAction: 'none' as const } : null),
                ...(useStableDesktopMediaSurface
                  ? { height: '100%', width: '100%' }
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
              <video
                ref={setPrimaryVideoRef}
                data-testid="webrtc-live-stream-video"
                data-aglit-remote-stream-media="true"
                className={`select-none transition-opacity duration-150 ${streamSurfaceRadiusClass} ${
                  useStableDesktopMediaSurface
                    ? 'h-full w-full object-contain'
                    : shouldUseTinyLandscapeStreamLayout
                      ? 'h-full w-full object-cover'
                      : mobileClient
                        ? 'h-auto w-auto max-h-full max-w-full object-contain'
                        : shouldRenderInMetadataAspect
                          ? 'h-full max-w-none object-fill'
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
                autoPlay
                onLoadedMetadata={handleVideoMeasurement}
                onLoadedData={handleVideoMeasurement}
                onCanPlay={handleVideoMeasurement}
                onPlaying={handleVideoMeasurement}
              />
            </div>
            {statusOverlay && !webRtcRemoteStream ? (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
                {statusOverlay}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="relative flex h-full w-full items-center justify-center">
            {showDesktopFrameFallback ? (
              <div
                data-testid="webrtc-live-stream-fallback-surface"
                className={`relative z-10 flex items-center justify-center ${streamSurfaceRadiusClass} ${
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
                {hideWindowChrome ? (
                  <div className={`absolute inset-0 overflow-hidden ${streamSurfaceRadiusClass}`}>
                    <SecureImage
                      src={effectiveLastVisibleFrameSrc}
                      alt=""
                      aria-hidden="true"
                      className={`absolute inset-0 h-full w-full scale-110 object-cover opacity-60 blur-2xl ${streamSurfaceRadiusClass}`}
                      draggable={false}
                    />
                  </div>
                ) : null}
                <div
                  className={`relative flex h-full w-full items-center justify-center ${streamSurfaceRadiusClass} ${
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

      {showTimeline && !(streamType === 'desktop' && hideWindowChrome) ? (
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
