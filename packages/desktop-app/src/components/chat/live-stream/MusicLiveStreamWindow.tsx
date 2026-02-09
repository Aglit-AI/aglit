import { memo, useMemo, useRef, useState } from 'react';

import type { LiveStream, VisualFrame } from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS, deriveStreamTitle } from '@aglit-ai/types';
import { Pause, Play } from 'lucide-react';

import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { SecureAudio } from '../../shared/SecureMedia';
import { LiveStreamWindowHeader } from './LiveStreamWindowHeader';
import type { LiveStreamWindowBaseProps } from './live-stream-props';
import {
  PREVIEW_HEADER_HEIGHT,
  PREVIEW_HEIGHT_BORDERLESS,
  PREVIEW_HEIGHT_SIDE,
  PREVIEW_HEIGHT_SIDE_COMPACT,
} from './live-stream-props';

export type MusicLiveStreamWindowProps = LiveStreamWindowBaseProps;

function getVisualFrames(frames: LiveStream['frames']): VisualFrame[] {
  if (!Array.isArray(frames) || frames.length === 0) {
    return [];
  }
  return frames.filter((frame): frame is VisualFrame => frame.type === 'visual');
}

function normalizePathForExt(pathLike: string): string {
  const trimmed = String(pathLike || '').trim();
  if (!trimmed) return '';
  const noHash = trimmed.split('#', 1)[0] ?? trimmed;
  const noQuery = (noHash.split('?', 1)[0] ?? noHash).toLowerCase();
  return noQuery;
}

function pickLatestByExt(frames: VisualFrame[], exts: string[]): string | null {
  if (!frames.length) return null;
  const normalizedExts = exts.map(e => e.toLowerCase());
  for (let i = frames.length - 1; i >= 0; i -= 1) {
    const p = frames[i]?.path;
    if (!p) continue;
    const normalized = normalizePathForExt(p);
    if (normalizedExts.some(ext => normalized.endsWith(ext))) {
      return p;
    }
  }
  return null;
}

function withHiddenPdfToolbar(src: string): string {
  // Chrome/Electron PDF viewer supports these fragment params to hide the toolbar (download/print/etc).
  // If a caller already provided a hash, preserve it and append via &.
  const cleaned = String(src || '').trim();
  if (!cleaned) return cleaned;
  const hasHash = cleaned.includes('#');
  const suffix = 'toolbar=0&navpanes=0&scrollbar=0';
  return hasHash ? `${cleaned}&${suffix}` : `${cleaned}#${suffix}`;
}

export const MusicLiveStreamWindow = memo(function MusicLiveStreamWindow({
  event,
  variant = 'full',
  onClose,
  showControls = true,
  className,
  compact,
  borderless = false,
}: MusicLiveStreamWindowProps) {
  const isPreview = variant === 'preview';
  const sideHeight = compact ? PREVIEW_HEIGHT_SIDE_COMPACT : PREVIEW_HEIGHT_SIDE;
  const previewHeight = borderless ? PREVIEW_HEIGHT_BORDERLESS : sideHeight;
  const containerHeight = previewHeight - 10;
  const previewBodyHeight = borderless ? containerHeight : containerHeight - PREVIEW_HEADER_HEIGHT;

  const visualFrames = useMemo(() => getVisualFrames(event.frames), [event.frames]);
  const pdfPath = useMemo(() => pickLatestByExt(visualFrames, ['.pdf']), [visualFrames]);
  const audioPath = useMemo(
    () => pickLatestByExt(visualFrames, ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac']),
    [visualFrames]
  );

  const pdfSrc = useMemo(
    () => (pdfPath ? (resolveSessionAssetSrc([pdfPath]) ?? pdfPath) : null),
    [pdfPath]
  );
  const audioSrc = useMemo(
    () => (audioPath ? (resolveSessionAssetSrc([audioPath]) ?? audioPath) : null),
    [audioPath]
  );

  const iframeSrc = useMemo(() => (pdfSrc ? withHiddenPdfToolbar(pdfSrc) : null), [pdfSrc]);

  const title = useMemo(
    () => deriveStreamTitle(event.appName || 'Music', event.windowName || 'Song'),
    [event.appName, event.windowName]
  );

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play();
      setIsPlaying(true);
      return;
    }
    el.pause();
    setIsPlaying(false);
  };

  const containerClasses = [
    'overflow-hidden rounded-xl border border-slate-700/60 bg-slate-900/95 shadow-[0_0_24px_rgba(15,23,42,0.55)]',
    isPreview ? 'w-full' : 'w-full h-full min-h-[420px] flex flex-col',
    className || '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={containerClasses}
      style={{
        ...(isPreview ? { height: `${containerHeight}px`, minHeight: `${containerHeight}px` } : {}),
      }}
    >
      {!borderless ? (
        <LiveStreamWindowHeader
          title={title}
          appId={WELL_KNOWN_APP_IDS.MUSIC}
          appIcon={event.appIcon ?? undefined}
          windowTitle={event.windowName || 'Song'}
          variant={variant}
          status={event.status}
          showControls={showControls}
          onClose={onClose}
          stream={event}
        />
      ) : null}

      <div
        className={`${isPreview ? 'flex flex-col w-full h-full' : 'min-h-[200px] flex-1'} overflow-hidden`}
        style={{
          ...(isPreview ? { height: `${previewBodyHeight}px` } : {}),
        }}
      >
        {/* Keep the audio element always present so the "simple play button" can control it */}
        {audioSrc ? (
          <audio
            ref={audioRef}
            src={audioSrc}
            preload="metadata"
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
          />
        ) : null}

        {iframeSrc ? (
          <div className="relative h-full w-full bg-white">
            <iframe
              src={iframeSrc}
              className="h-full w-full border-0 bg-white"
              title={event.windowName || 'Sheet music'}
              loading="lazy"
            />

            {/* Preview: simple play button on top of sheet music */}
            {isPreview && audioSrc ? (
              <button
                type="button"
                onClick={togglePlay}
                className="absolute left-1/2 top-1/2 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-slate-900/90 text-slate-100 shadow-[0_10px_30px_rgba(0,0,0,0.35)] ring-1 ring-white/10 hover:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-300/40"
                title={isPlaying ? 'Pause' : 'Play'}
                aria-label={isPlaying ? 'Pause audio' : 'Play audio'}
              >
                {isPlaying ? <Pause className="h-6 w-6" /> : <Play className="h-6 w-6" />}
              </button>
            ) : null}

            {/* Full window: audio player overlaid at the bottom (no separate footer) */}
            {!isPreview && !borderless && audioSrc ? (
              <div className="absolute inset-x-0 bottom-0 z-10">
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/60 to-transparent" />
                <div className="relative pointer-events-auto px-3 py-2">
                  <SecureAudio src={audioSrc} controls preload="metadata" className="h-9 w-full" />
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="flex h-full items-center justify-center text-slate-500 text-sm">
            No PDF attached to this music stream yet.
          </div>
        )}
      </div>
    </div>
  );
});
