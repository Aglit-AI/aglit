import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  type TouchEvent,
  type WheelEvent,
  memo,
  useEffect,
  useState,
} from 'react';

import type { LiveStream, VisualFrame } from '@aglit-ai/types';
import { Loader2 } from 'lucide-react';

import { SecureImage } from '../../shared/SecureMedia';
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
  className?: string;
  borderless?: boolean;
  fitPreviewToContent?: boolean;
  zIndex?: number;
  containerClasses: string;
  previewHeight: number;
  previewBodyHeight: number;
  isPreview: boolean;
  isInteractive: boolean;
  streamType: VisualStreamType;
  interactiveContainerRef: RefObject<HTMLDivElement | null>;
  onClick?: (event: MouseEvent<HTMLDivElement>) => void;
  onPointerDown?: () => void;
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
  onFocus,
  className,
  borderless = false,
  fitPreviewToContent = false,
  zIndex,
  containerClasses,
  previewHeight,
  previewBodyHeight,
  isPreview,
  isInteractive,
  streamType,
  interactiveContainerRef,
  onClick,
  onPointerDown,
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
  lastVisibleFramePath,
  showTimeline,
  framesVisible,
  onToggleFramesVisible,
  visualFrames,
  onSelectFrame,
  onSelectLive,
  formatTimestamp,
  footerText,
}: WebRTCLiveStreamPlayerProps) {
  const { t } = useTypedTranslation();
  const [stableLastVisibleFramePath, setStableLastVisibleFramePath] = useState<string | null>(
    lastVisibleFramePath ?? null
  );

  useEffect(() => {
    setStableLastVisibleFramePath(lastVisibleFramePath ?? null);
  }, [stream.sessionId, stream.streamId]);

  useEffect(() => {
    if (typeof lastVisibleFramePath === 'string' && lastVisibleFramePath.trim().length > 0) {
      setStableLastVisibleFramePath(lastVisibleFramePath);
    }
  }, [lastVisibleFramePath]);

  const hostFileContext = {
    agentId: stream.agentId,
    sessionId: stream.sessionId,
  };
  const displayFallbackFramePath = lastVisibleFramePath ?? stableLastVisibleFramePath;
  const lastVisibleFrameSrc = displayFallbackFramePath
    ? resolveSessionAssetSrc([displayFallbackFramePath], { hostFileContext })
    : undefined;
  const showFallbackFrame = Boolean(lastVisibleFrameSrc);
  const showStatusOverlay = !isPreview && !showFallbackFrame;

  return (
    <div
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
      {!borderless && (
        <LiveStreamWindowHeader
          title={title}
          browserProfileId={browserProfileId}
          variant={variant}
          status={status}
          showControls={showControls}
          onClose={onClose}
          stream={stream}
          rightContent={rightContent}
          onFocus={onFocus}
          framesVisible={framesVisible}
          onToggleFramesVisible={onToggleFramesVisible}
        />
      )}

      <div
        ref={interactiveContainerRef}
        className={`${isPreview ? (borderless ? 'flex-1' : '') : 'min-h-[200px] flex-1'} ${isInteractive ? 'cursor-crosshair' : ''} relative flex items-center justify-center bg-black outline-none overflow-hidden`}
        style={{
          ...(isPreview && !borderless ? { height: `${previewBodyHeight}px` } : {}),
          ...(isInteractive ? { touchAction: 'none' as const } : {}),
        }}
        onKeyDown={onKeyDown}
        tabIndex={isInteractive ? 0 : undefined}
        role={isInteractive ? 'application' : undefined}
        aria-label={
          isInteractive
            ? t('liveStream.visualWindow.interactiveAriaLabel', { streamType })
            : undefined
        }
      >
        {webRtcConnected && webRtcRemoteStream ? (
          <div className="relative flex h-full w-full items-center justify-center p-2">
            <div
              className={`relative inline-flex max-h-full max-w-full items-center justify-center ${
                isInteractive ? 'cursor-crosshair' : ''
              }`}
              style={isInteractive ? { touchAction: 'none' as const } : undefined}
              onClick={onClick}
              onPointerDown={onPointerDown}
              onDoubleClick={onDoubleClick}
              onContextMenu={onContextMenu}
              onWheel={onWheel}
              onTouchStart={onTouchStart}
              onTouchMove={onTouchMove}
              onTouchEnd={onTouchEnd}
              onTouchCancel={onTouchCancel}
            >
              <video
                ref={webRtcVideoRef}
                className="max-h-full max-w-full select-none object-contain transition-opacity duration-150"
                style={zoom !== 1 ? { transform: `scale(${zoom})`, transformOrigin: 'center' } : {}}
                muted
                playsInline
                autoPlay
                onLoadedMetadata={onLoadedMetadata}
              />
            </div>
          </div>
        ) : (
          <div className="relative flex h-full w-full items-center justify-center">
            {showFallbackFrame ? (
              <>
                <SecureImage
                  src={lastVisibleFrameSrc}
                  assetId={displayFallbackFramePath ?? undefined}
                  alt={t('liveStream.visualWindow.frameAlt', { index: visualFrames.length || 1 })}
                  className="absolute inset-0 h-full w-full object-contain"
                  draggable={false}
                />
              </>
            ) : null}
            {showStatusOverlay ? (
              <div className="relative z-10 flex items-center gap-2 text-slate-300">
                {webRtcBootstrapping ? <Loader2 className="h-8 w-8 animate-spin" /> : null}
                <span className="text-xs">
                  {webRtcBootstrapping
                    ? t('liveStream.visualWindow.connectingLiveStream')
                    : (webRtcUnavailableMessage ?? 'Live stream unavailable.')}
                </span>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {showTimeline ? (
        <div className="flex-shrink-0 border-t border-slate-700/85 bg-[linear-gradient(180deg,rgba(15,23,42,0.74),rgba(2,6,23,0.92))] backdrop-blur-xl">
          <div className="flex gap-1 overflow-x-auto px-2 py-2.5 scrollbar-thin scrollbar-thumb-slate-700 scrollbar-track-slate-900">
            {visualFrames.map((frame, idx) => {
              const thumbSrc = resolveSessionAssetSrc([frame.path], { hostFileContext });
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
          </div>
        </div>
      ) : null}

      {!borderless && <LiveStreamWindowFooter text={footerText} variant={variant} />}
    </div>
  );
});
