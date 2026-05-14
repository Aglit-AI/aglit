import { AnchoredDialog } from '@/components/AnchoredDialog';
import {
  HOME_PERSONALIZATION_PLAY_MUSIC_EVENT,
  type HomePersonalizationPlayMusicDetail,
} from '@/components/chat/dialog/homePersonalizationEvents';
import { SecureAudio, SecureImage } from '@/components/shared/SecureMedia';
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import React from 'react';

import type { LucideIcon } from 'lucide-react';
import { ChevronRight, Music4, Pause, Play, Sparkles } from 'lucide-react';

const SUGGESTION_CARD_WIDTH_CLASS = 'w-[232px]';
const SUGGESTION_CARD_HEIGHT_CLASS = 'h-[60px]';
const FALLBACK_AUTO_SCROLL_PX_PER_SECOND = 1.2;
const LOOP_COPY_COUNT = 3;
const NEED_MORE_REQUEST_MIN_INTERVAL_MS = 1400;
const MAX_INLINE_CARD_MEDIA_URL_CHARS = 32_000;

const isOversizedInlineCardMediaUrl = (value: string): boolean =>
  /^data:image\//i.test(value) && value.length > MAX_INLINE_CARD_MEDIA_URL_CHARS;

const isInvalidCardMediaUrl = (value: string): boolean =>
  /\/live-streams\/state\.json(?:[?#]|$)/i.test(value) ||
  /\/events\/stream(?:[?#]|$)/i.test(value);

const isDocumentActive = (): boolean => {
  if (typeof document === 'undefined') {
    return true;
  }
  return !document.hidden && document.hasFocus();
};

const isInteractiveEventTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof Element)) {
    return false;
  }
  return Boolean(target.closest('button, a, input, select, textarea, [role="button"]'));
};

type RailCardProps = {
  item: AglitCardRailItem;
  index: number;
  handleItemClick: (event: React.MouseEvent<HTMLButtonElement>, onClick?: () => void) => void;
};

export interface AglitCardRailItem {
  id: string;
  title: string;
  description?: string;
  eyebrow?: string;
  actionLabel?: string;
  imageUrl?: string;
  backgroundImageUrl?: string;
  thumbUrl?: string;
  icon?: LucideIcon;
  centerContent?: boolean;
  compact?: boolean;
  italicTitle?: boolean;
  disabled?: boolean;
  variant?: 'default' | 'image-pill' | 'music-wave' | 'news-tile';
  pillLocation?: string;
  waveformBars?: number[];
  musicPreview?: {
    title: string;
    prompt?: string;
    artist?: string;
    audioUrl: string;
    albumArtUrl?: string;
  };
  surfaceStyle?: 'default' | 'terminal';
  isPersonalized?: boolean;
  onClick?: () => void;
}

interface AglitCardRailProps {
  items: readonly AglitCardRailItem[];
  animationSeconds?: number;
  autoScrollPxPerSecond?: number;
  centerTrack?: boolean;
  autoScrollMode?: 'loop' | 'bounce';
  autoScrollDirection?: 'left' | 'right';
  scrollWithVerticalWheel?: boolean;
  onNeedMoreItems?: () => void;
  needMoreAheadPx?: number;
}

type RenderedRailItem = {
  item: AglitCardRailItem;
  key: string;
};

type WheelLikeEvent = Pick<WheelEvent, 'shiftKey' | 'deltaX' | 'deltaY' | 'deltaMode'>;

const resolveCardMediaUrl = (...candidates: Array<string | undefined>): string | undefined => {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const normalized = candidate.trim();
    if (!normalized) {
      continue;
    }
    if (isInvalidCardMediaUrl(normalized)) {
      continue;
    }
    if (isOversizedInlineCardMediaUrl(normalized)) {
      continue;
    }
    const resolved = resolveSessionAssetSrc([normalized]) ?? normalized;
    if (isInvalidCardMediaUrl(resolved)) {
      continue;
    }
    if (isOversizedInlineCardMediaUrl(resolved)) {
      continue;
    }
    return resolved;
  }
  return undefined;
};

const glassCardSurfaceClassName =
  'border border-white/[0.18] bg-white/[0.07] shadow-[0_24px_60px_-34px_rgba(0,0,0,0.82),inset_0_1px_0_rgba(255,255,255,0.18)] backdrop-blur-[24px] saturate-150';
const glassCardOverlayClassName =
  'bg-[radial-gradient(circle_at_top_left,rgba(255,255,255,0.24),transparent_34%),radial-gradient(circle_at_bottom_right,rgba(125,211,252,0.14),transparent_28%),linear-gradient(135deg,rgba(15,23,42,0.14),rgba(15,23,42,0.04))]';
const compactBadgeClassName =
  'inline-flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-white/[0.16] bg-white/[0.08] shadow-[0_12px_24px_-18px_rgba(15,23,42,0.95),inset_0_1px_0_rgba(255,255,255,0.16)] backdrop-blur-[16px]';

const renderCompactCardVisual = (
  item: AglitCardRailItem,
  options: {
    resolvedImageUrl?: string;
    resolvedBackgroundImageUrl?: string;
    setImageFailed: React.Dispatch<React.SetStateAction<boolean>>;
    icon: LucideIcon | undefined;
    personalizedBadge: React.ReactNode;
  }
) => {
  const {
    resolvedImageUrl,
    resolvedBackgroundImageUrl,
    setImageFailed,
    icon: Icon,
    personalizedBadge,
  } = options;
  const isMusicWave = item.variant === 'music-wave';
  const isNewsTile = item.variant === 'news-tile';
  const backgroundImageUrl = resolvedBackgroundImageUrl ?? resolvedImageUrl;
  const badgeImageUrl =
    resolvedImageUrl ??
    resolveCardMediaUrl(
      typeof item.thumbUrl === 'string' && item.thumbUrl.trim().length > 0
        ? item.thumbUrl
        : undefined
    );
  const FallbackIcon = Icon ?? (isMusicWave ? Music4 : undefined);
  const waveformBars =
    isMusicWave && Array.isArray(item.waveformBars) && item.waveformBars.length > 0
      ? item.waveformBars
      : isMusicWave
        ? [0.3, 0.48, 0.72, 0.58, 0.38, 0.65, 0.54, 0.34, 0.52, 0.4, 0.6, 0.44]
        : [];

  return (
    <div
      className={`relative flex ${SUGGESTION_CARD_HEIGHT_CLASS} ${SUGGESTION_CARD_WIDTH_CLASS} overflow-hidden rounded-[16px] text-slate-100 ${glassCardSurfaceClassName}`}
    >
      {personalizedBadge}
      {backgroundImageUrl ? (
        <>
          <SecureImage
            src={backgroundImageUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
            loading="lazy"
            onError={() => setImageFailed(true)}
          />
          <div className="absolute inset-0 bg-[linear-gradient(90deg,rgba(2,6,23,0.34),rgba(2,6,23,0.10),rgba(2,6,23,0.38))]" />
        </>
      ) : null}
      <div className="absolute inset-0 rounded-[inherit] bg-white/[0.015]" />
      <div className="absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/[0.10]" />
      <div
        className={`absolute inset-0 ${
          isMusicWave
            ? 'bg-[radial-gradient(circle_at_top_left,rgba(34,211,238,0.20),transparent_34%),radial-gradient(circle_at_bottom_right,rgba(56,189,248,0.14),transparent_30%),linear-gradient(135deg,rgba(15,23,42,0.14),rgba(15,23,42,0.04))]'
            : isNewsTile
              ? 'bg-[radial-gradient(circle_at_top_left,rgba(96,165,250,0.20),transparent_36%),linear-gradient(135deg,rgba(15,23,42,0.16),rgba(30,41,59,0.06))]'
              : glassCardOverlayClassName
        }`}
      />
      {isMusicWave ? (
        <div className="absolute inset-0 flex items-center justify-center gap-[2px] overflow-hidden px-3 py-2 opacity-65">
          {waveformBars.map((level, waveIndex) => (
            <span
              key={`${item.id}-wave-${waveIndex}`}
              className="w-[4px] rounded-full bg-gradient-to-t from-slate-950/96 via-sky-900/88 to-sky-500/70 shadow-[0_0_8px_rgba(8,47,73,0.32)]"
              style={{
                height: `${Math.round(12 + level * 24)}px`,
                opacity: 0.42 + level * 0.28,
              }}
            />
          ))}
        </div>
      ) : null}
      <div
        className={`relative flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-3 ${
          item.isPersonalized ? 'pr-6' : 'pr-3'
        }`}
      >
        <div className={compactBadgeClassName}>
          {badgeImageUrl ? (
            <SecureImage
              src={badgeImageUrl}
              alt=""
              className="h-full w-full object-cover"
              loading="lazy"
            />
          ) : FallbackIcon ? (
            <FallbackIcon className="h-4 w-4 text-sky-100" />
          ) : null}
        </div>
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-[10px] font-medium leading-4 text-slate-100">
            {item.title}
          </p>
        </div>
      </div>
    </div>
  );
};

const RailCard = React.memo(function RailCard({ item, index, handleItemClick }: RailCardProps) {
  const Icon = item.icon;
  const [imageFailed, setImageFailed] = React.useState(false);
  const [isMusicPreviewOpen, setIsMusicPreviewOpen] = React.useState(false);
  const [isPlaying, setIsPlaying] = React.useState(false);
  const [isAudioReady, setIsAudioReady] = React.useState(false);
  const [audioLoadFailed, setAudioLoadFailed] = React.useState(false);
  const [pendingPreviewPlayback, setPendingPreviewPlayback] = React.useState(false);
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const resolvedImageUrl = React.useMemo(() => resolveCardMediaUrl(item.imageUrl), [item.imageUrl]);
  const resolvedBackgroundImageUrl = React.useMemo(
    () => resolveCardMediaUrl(item.backgroundImageUrl),
    [item.backgroundImageUrl]
  );
  const hasPrimaryImageAsset = Boolean(resolvedBackgroundImageUrl || resolvedImageUrl);
  const hasImage = !imageFailed && Boolean(resolvedImageUrl);
  const shouldCenterContent = item.centerContent === true;
  const isCompact = item.compact === true;
  const isItalicTitle = item.italicTitle === true;
  const isSimpleCenteredCard =
    shouldCenterContent && !hasImage && !item.eyebrow && !item.actionLabel;
  const baseCardClassName = hasImage
    ? isCompact
      ? 'h-[3.25rem] w-[15.5rem] p-0'
      : 'h-[5.5rem] w-[14rem] p-0'
    : isCompact
      ? 'h-[3.25rem] w-[15.5rem] px-3 py-1.5'
      : 'h-[5.5rem] w-[14rem] px-3 py-2.5';
  const isImagePill = item.variant === 'image-pill';
  const isMusicWave = item.variant === 'music-wave';
  const isNewsTile = item.variant === 'news-tile';
  const isTerminalSurface = item.surfaceStyle === 'terminal';
  const defaultSurfaceClassName = isTerminalSurface
    ? 'bg-white/[0.07] shadow-[0_18px_44px_-30px_rgba(0,0,0,0.8),inset_0_1px_0_rgba(255,255,255,0.07)] backdrop-blur-[18px] hover:bg-white/[0.10]'
    : `${glassCardSurfaceClassName} hover:bg-white/[0.13]`;
  const musicPreview = React.useMemo(() => {
    if (!item.musicPreview) {
      return null;
    }
    const audioUrl = resolveCardMediaUrl(item.musicPreview.audioUrl);
    if (!audioUrl) {
      return null;
    }
    return {
      ...item.musicPreview,
      audioUrl,
      albumArtUrl: resolveCardMediaUrl(item.musicPreview.albumArtUrl),
      prompt: item.musicPreview.prompt?.trim() || undefined,
      artist: item.musicPreview.artist?.trim() || undefined,
    };
  }, [item.musicPreview]);
  const logCardMusicDebug = React.useCallback(
    (event: string, details?: Record<string, unknown>) => {
      const audio = audioRef.current;
      console.log('[AglitCardRailMusic]', event, {
        cardId: item.id,
        title: item.title,
        previewTitle: musicPreview?.title,
        previewAudioUrl: musicPreview?.audioUrl,
        audioCurrentSrc: audio?.currentSrc,
        audioPaused: audio?.paused,
        audioReadyState: audio?.readyState,
        audioErrorCode: audio?.error?.code,
        ...details,
      });
    },
    [item.id, item.title, musicPreview?.audioUrl, musicPreview?.title]
  );
  const personalizedBadge = item.isPersonalized ? (
    <div className="pointer-events-none absolute right-1.5 top-1.5 z-10 inline-flex h-6 w-6 items-center justify-center rounded-full bg-slate-950/52 text-sky-100/92 shadow-[0_10px_28px_-18px_rgba(255,255,255,0.32)]">
      <Sparkles className="h-3 w-3" />
    </div>
  ) : null;

  React.useEffect(() => {
    if (!isMusicPreviewOpen) {
      audioRef.current?.pause();
      setIsPlaying(false);
      setIsAudioReady(false);
      setAudioLoadFailed(false);
      setPendingPreviewPlayback(false);
    }
  }, [isMusicPreviewOpen]);

  React.useEffect(() => {
    if (!isMusicPreviewOpen) {
      return;
    }
    setIsAudioReady(false);
    setAudioLoadFailed(false);
  }, [isMusicPreviewOpen, musicPreview?.audioUrl]);

  React.useEffect(() => {
    if (!isMusicPreviewOpen || !pendingPreviewPlayback || !isAudioReady || audioLoadFailed) {
      return;
    }
    const audio = audioRef.current;
    if (!audio) {
      return;
    }
    void audio.play().then(
      () => {
        setPendingPreviewPlayback(false);
        setIsPlaying(true);
      },
      () => {
        setIsPlaying(false);
      }
    );
  }, [audioLoadFailed, isAudioReady, isMusicPreviewOpen, pendingPreviewPlayback]);

  React.useEffect(() => {
    return () => {
      audioRef.current?.pause();
    };
  }, []);

  const handleCloseMusicPreview = React.useCallback(() => {
    audioRef.current?.pause();
    setIsPlaying(false);
    setIsAudioReady(false);
    setAudioLoadFailed(false);
    setPendingPreviewPlayback(false);
    setIsMusicPreviewOpen(false);
  }, []);

  const handleTogglePlayback = React.useCallback(async () => {
    const audio = audioRef.current;
    logCardMusicDebug('toggle_playback_clicked');
    if (!audio) {
      setPendingPreviewPlayback(true);
      return;
    }
    if (audioLoadFailed) {
      return;
    }
    if (audio.paused) {
      try {
        setPendingPreviewPlayback(false);
        setAudioLoadFailed(false);
        audio.muted = false;
        audio.volume = 1;
        await audio.play();
        logCardMusicDebug('toggle_playback_play_resolved');
        setIsPlaying(true);
      } catch (error) {
        logCardMusicDebug('toggle_playback_play_rejected', {
          error: error instanceof Error ? error.message : String(error),
        });
        setPendingPreviewPlayback(true);
        setIsPlaying(false);
      }
      return;
    }
    setPendingPreviewPlayback(false);
    audio.pause();
    setIsPlaying(false);
  }, [audioLoadFailed, isAudioReady, logCardMusicDebug]);

  const handleOpenMusicPreview = React.useCallback(() => {
    setAudioLoadFailed(false);
    setPendingPreviewPlayback(true);
    setIsMusicPreviewOpen(true);
  }, []);

  // Hide cards when their primary visual asset fails, rather than rendering a broken placeholder.
  if (imageFailed && hasPrimaryImageAsset) {
    return null;
  }

  if (isMusicWave) {
    const musicWaveContent = renderCompactCardVisual(item, {
      resolvedImageUrl,
      resolvedBackgroundImageUrl,
      setImageFailed,
      icon: Icon,
      personalizedBadge,
    });
    const previewWaveformBars =
      Array.isArray(item.waveformBars) && item.waveformBars.length > 0
        ? item.waveformBars
        : [0.3, 0.48, 0.72, 0.58, 0.38, 0.65, 0.54, 0.34, 0.52, 0.4, 0.6, 0.44];

    if (musicPreview) {
      return (
        <div
          key={`${item.id}-${index}`}
          className={`relative inline-flex shrink-0 bg-transparent p-0 text-left ${isMusicPreviewOpen ? 'z-[80]' : 'z-0'}`}
        >
          {isMusicPreviewOpen ? (
            <div className="absolute bottom-full left-0 z-[90] mb-2">
              <AnchoredDialog
                isOpen={true}
                onClose={handleCloseMusicPreview}
                title={musicPreview.title}
                description={musicPreview.artist || 'Personalized Glint music'}
                widthClassName="w-[320px]"
                bodyClassName="space-y-3 bg-slate-900 px-4 py-4"
                headerClassName="bg-slate-900 px-4"
                className="border-slate-600/95 bg-slate-900 shadow-[0_28px_80px_-20px_rgba(0,0,0,0.92)] ring-1 ring-black/45"
                compact={true}
                uniformSurface
              >
                <div className="space-y-3">
                  <div className="flex items-start gap-3">
                    <div className="inline-flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-slate-700/80 bg-slate-900/88 shadow-[0_18px_34px_-24px_rgba(14,165,233,0.95)]">
                      {musicPreview.albumArtUrl ? (
                        <SecureImage
                          src={musicPreview.albumArtUrl}
                          alt={musicPreview.title}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <Music4 className="h-6 w-6 text-sky-200" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-sky-300/75">
                        Custom music
                      </div>
                      <div className="mt-1 text-sm font-semibold text-white">
                        {musicPreview.title}
                      </div>
                      {musicPreview.artist ? (
                        <div className="mt-1 text-[11px] text-slate-300">{musicPreview.artist}</div>
                      ) : null}
                    </div>
                  </div>

                  <div className="rounded-[20px] border border-slate-800/90 bg-slate-900/78 px-3 py-3">
                    <SecureAudio
                      ref={audioRef}
                      src={musicPreview.audioUrl}
                      preload="metadata"
                      controls
                      className="mb-3 w-full"
                      onEnded={() => {
                        logCardMusicDebug('audio_on_ended');
                        setIsPlaying(false);
                      }}
                      onPause={() => {
                        logCardMusicDebug('audio_on_pause');
                        setIsPlaying(false);
                      }}
                      onPlay={() => {
                        logCardMusicDebug('audio_on_play');
                        setIsPlaying(true);
                      }}
                      onLoadedData={() => {
                        logCardMusicDebug('audio_on_loaded_data');
                        setIsAudioReady(true);
                        setAudioLoadFailed(false);
                      }}
                      onCanPlay={() => {
                        logCardMusicDebug('audio_on_can_play');
                        setIsAudioReady(true);
                        setAudioLoadFailed(false);
                      }}
                      onLoadedMetadata={() => {
                        logCardMusicDebug('audio_on_loaded_metadata');
                        setIsAudioReady(true);
                        setAudioLoadFailed(false);
                      }}
                      onError={() => {
                        logCardMusicDebug('audio_on_error');
                        setAudioLoadFailed(true);
                        setIsAudioReady(false);
                        setIsPlaying(false);
                      }}
                    />
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-sky-200/35 bg-sky-300/12 text-sky-100 transition hover:border-sky-100 hover:bg-sky-300/20 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                        onClick={() => void handleTogglePlayback()}
                        disabled={!isAudioReady || audioLoadFailed}
                        aria-label={
                          isPlaying ? `Pause ${musicPreview.title}` : `Play ${musicPreview.title}`
                        }
                      >
                        {isPlaying ? (
                          <Pause className="h-4 w-4" />
                        ) : (
                          <Play className="ml-[1px] h-4 w-4" />
                        )}
                      </button>
                      <div className="flex min-w-0 flex-1 items-end gap-1">
                        {previewWaveformBars.map((level, waveIndex) => (
                          <span
                            key={`${item.id}-preview-wave-${waveIndex}`}
                            className={`w-[5px] rounded-full bg-gradient-to-t from-slate-950/96 via-sky-900/88 to-sky-500/72 ${
                              isPlaying ? 'animate-pulse' : ''
                            }`}
                            style={{
                              height: `${Math.round(10 + level * 20)}px`,
                              opacity: 0.42 + level * 0.3,
                              animationDelay: `${waveIndex * 70}ms`,
                            }}
                          />
                        ))}
                      </div>
                    </div>
                    <div className="mt-2 text-[10px] text-slate-300/85">
                      {audioLoadFailed
                        ? 'Audio unavailable'
                        : isAudioReady
                          ? 'Ready to play'
                          : 'Loading audio...'}
                    </div>
                  </div>

                  {musicPreview.prompt ? (
                    <div className="rounded-[18px] border border-slate-800/85 bg-slate-900/58 px-3 py-3">
                      <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-sky-300/72">
                        Prompt
                      </div>
                      <p className="mt-2 text-[12px] leading-5 text-slate-200">
                        {musicPreview.prompt}
                      </p>
                    </div>
                  ) : null}
                </div>
              </AnchoredDialog>
            </div>
          ) : null}
          <button
            type="button"
            onClick={event =>
              handleItemClick(event, () => {
                if (item.isPersonalized) {
                  const personalizedPlayEvent = new CustomEvent<HomePersonalizationPlayMusicDetail>(
                    HOME_PERSONALIZATION_PLAY_MUSIC_EVENT,
                    {
                      cancelable: true,
                      detail: {
                        audioUrl: musicPreview.audioUrl,
                        title: musicPreview.title,
                      },
                    }
                  );
                  const handledByHomePanel = !window.dispatchEvent(personalizedPlayEvent);
                  logCardMusicDebug('personalized_play_event_dispatched', { handledByHomePanel });
                  if (handledByHomePanel) {
                    return;
                  }
                }
                if (isMusicPreviewOpen) {
                  void handleTogglePlayback();
                  return;
                }
                handleOpenMusicPreview();
              })
            }
            disabled={item.disabled}
            className="group inline-flex shrink-0 bg-transparent p-0 text-left transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {musicWaveContent}
          </button>
        </div>
      );
    }

    if (item.onClick) {
      return (
        <button
          key={`${item.id}-${index}`}
          type="button"
          onClick={event => handleItemClick(event, item.onClick)}
          disabled={item.disabled}
          className="group inline-flex shrink-0 bg-transparent p-0 text-left transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {musicWaveContent}
        </button>
      );
    }

    return (
      <div
        key={`${item.id}-${index}`}
        className="inline-flex shrink-0 bg-transparent p-0 text-left"
      >
        {musicWaveContent}
      </div>
    );
  }

  if (isImagePill || isNewsTile || isCompact) {
    const compactContent = renderCompactCardVisual(item, {
      resolvedImageUrl,
      resolvedBackgroundImageUrl,
      setImageFailed,
      icon: Icon,
      personalizedBadge,
    });

    if (item.onClick) {
      return (
        <button
          key={`${item.id}-${index}`}
          type="button"
          onClick={event => handleItemClick(event, item.onClick)}
          disabled={item.disabled}
          className="group inline-flex shrink-0 bg-transparent p-0 text-left transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {compactContent}
        </button>
      );
    }

    return (
      <div
        key={`${item.id}-${index}`}
        className="inline-flex shrink-0 bg-transparent p-0 text-left"
      >
        {compactContent}
      </div>
    );
  }
  const content = isSimpleCenteredCard ? (
    <div className="flex h-full w-full items-center justify-center">
      <div className="flex w-full max-w-[13.25rem] items-center justify-center gap-2 text-center">
        {Icon ? <Icon className="h-3.5 w-3.5 shrink-0 text-slate-300" /> : null}
        <p
          className={`line-clamp-2 max-w-[12rem] text-center text-[12px] font-medium leading-[1.2rem] text-slate-100 ${
            isItalicTitle ? 'italic' : ''
          }`}
        >
          {item.title}
        </p>
      </div>
    </div>
  ) : (
    <div className="relative flex h-full w-full overflow-hidden rounded-[inherit]">
      {hasImage ? (
        <>
          <SecureImage
            src={resolvedImageUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
            loading="lazy"
            onError={() => setImageFailed(true)}
          />
          <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(2,6,23,0.22),rgba(2,6,23,0.88))]" />
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(125,211,252,0.12),transparent_34%)]" />
        </>
      ) : null}
      <div
        className={`relative flex min-w-0 flex-1 flex-col ${
          hasImage
            ? 'items-center justify-end p-3 text-center'
            : shouldCenterContent
              ? 'items-center justify-center text-center'
              : ''
        }`}
      >
        {item.eyebrow ? (
          <div className="mb-2 flex items-center gap-2">
            {Icon ? <Icon className="h-2.5 w-2.5 text-slate-50" /> : null}
            <span className="text-[9px] font-semibold uppercase tracking-[0.16em] text-sky-300/80">
              {item.eyebrow}
            </span>
          </div>
        ) : (
          <div
            className={`flex w-full items-center gap-2 ${
              shouldCenterContent || hasImage ? 'justify-center text-center' : ''
            }`}
          >
            {Icon ? (
              <Icon
                className={`h-3.5 w-3.5 shrink-0 ${hasImage ? 'text-white/90' : 'text-slate-300'}`}
              />
            ) : null}
            <p
              className={`text-[12px] font-medium leading-[1.2rem] ${
                hasImage ? 'text-white drop-shadow-[0_1px_6px_rgba(2,6,23,0.65)]' : 'text-slate-100'
              } ${
                shouldCenterContent || hasImage
                  ? 'text-center line-clamp-2 max-w-[12rem]'
                  : 'line-clamp-2'
              } ${isItalicTitle ? 'italic' : ''}`}
            >
              {item.title}
            </p>
          </div>
        )}
        {item.eyebrow ? (
          <p
            className={`text-[12px] font-semibold leading-[1.1rem] text-slate-50 line-clamp-3 ${
              isItalicTitle ? 'italic' : ''
            }`}
          >
            {item.title}
          </p>
        ) : null}
        {item.actionLabel ? (
          <div className="mt-auto inline-flex items-center gap-1 self-center rounded-lg border border-sky-400/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-200 transition group-hover:border-sky-400/50 group-hover:bg-sky-500/20 group-hover:text-sky-100">
            <span>{item.actionLabel}</span>
            <ChevronRight className="h-3 w-3 transition group-hover:translate-x-0.5" />
          </div>
        ) : null}
      </div>
    </div>
  );

  if (item.onClick) {
    return (
      <button
        key={`${item.id}-${index}`}
        type="button"
        onClick={event => handleItemClick(event, item.onClick)}
        disabled={item.disabled}
        className={`group flex ${baseCardClassName} shrink-0 flex-col rounded-2xl transition disabled:cursor-not-allowed disabled:opacity-60 ${defaultSurfaceClassName} ${
          shouldCenterContent ? 'items-center justify-center text-center' : 'text-left'
        }`}
      >
        {content}
      </button>
    );
  }

  return (
    <div
      key={`${item.id}-${index}`}
      className={`flex ${baseCardClassName} shrink-0 flex-col rounded-2xl ${isTerminalSurface ? 'bg-white/[0.07] shadow-[0_18px_44px_-30px_rgba(0,0,0,0.8),inset_0_1px_0_rgba(255,255,255,0.07)] backdrop-blur-[18px]' : glassCardSurfaceClassName} ${
        shouldCenterContent ? 'items-center justify-center text-center' : 'text-left'
      }`}
    >
      {content}
    </div>
  );
});

export const AglitCardRail = React.memo(function AglitCardRail({
  items,
  animationSeconds,
  autoScrollPxPerSecond,
  centerTrack = false,
  autoScrollMode = 'loop',
  autoScrollDirection = 'left',
  scrollWithVerticalWheel = false,
  onNeedMoreItems,
  needMoreAheadPx,
}: AglitCardRailProps) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const trackRef = React.useRef<HTMLDivElement | null>(null);
  const autoScrollResumeAtRef = React.useRef(0);
  const isHoveringRef = React.useRef(false);
  const lastNeedMoreRequestAtRef = React.useRef(0);
  const dragStateRef = React.useRef({
    pointerId: -1,
    startX: 0,
    startY: 0,
    startScrollLeft: 0,
    suppressClickUntil: 0,
  });
  const visibleItems = React.useMemo(
    () => items.filter(item => item.title.trim().length > 0),
    [items]
  );
  const hasActionableItems = React.useMemo(
    () => visibleItems.some(item => typeof item.onClick === 'function' && item.disabled !== true),
    [visibleItems]
  );
  const [isRailActive, setIsRailActive] = React.useState<boolean>(() => isDocumentActive());
  const isAnimatedCarousel = Boolean(
    !hasActionableItems && (animationSeconds || autoScrollPxPerSecond) && visibleItems.length > 1
  );
  const shouldRunAutoScroll = isAnimatedCarousel && isRailActive;
  const useLoopCopies =
    isAnimatedCarousel && autoScrollMode === 'loop' && typeof onNeedMoreItems !== 'function';
  const loopCopyCount = useLoopCopies ? LOOP_COPY_COUNT : 1;
  const keyedVisibleItems = React.useMemo(() => {
    const idOccurrences = new Map<string, number>();
    return visibleItems.map(item => {
      const normalizedId = item.id.trim() || 'item';
      const duplicateIndex = idOccurrences.get(normalizedId) ?? 0;
      idOccurrences.set(normalizedId, duplicateIndex + 1);
      const stableKey = duplicateIndex === 0 ? normalizedId : `${normalizedId}__${duplicateIndex}`;
      return { item, stableKey };
    });
  }, [visibleItems]);
  const renderedItems = React.useMemo<RenderedRailItem[]>(() => {
    if (!useLoopCopies) {
      return keyedVisibleItems.map(({ item, stableKey }) => ({
        item,
        key: stableKey,
      }));
    }
    return Array.from({ length: loopCopyCount }, (_, copyIndex) =>
      keyedVisibleItems.map(({ item, stableKey }) => ({
        item,
        key: `${stableKey}--copy-${copyIndex}`,
      }))
    ).flat();
  }, [keyedVisibleItems, loopCopyCount, useLoopCopies]);
  const renderedItemsSignature = React.useMemo(
    () => renderedItems.map(item => item.key).join('|'),
    [renderedItems]
  );
  const [layoutVersion, setLayoutVersion] = React.useState(0);

  React.useEffect(() => {
    const updateRailActivity = () => {
      setIsRailActive(isDocumentActive());
    };
    updateRailActivity();
    document.addEventListener('visibilitychange', updateRailActivity);
    window.addEventListener('focus', updateRailActivity);
    window.addEventListener('blur', updateRailActivity);
    return () => {
      document.removeEventListener('visibilitychange', updateRailActivity);
      window.removeEventListener('focus', updateRailActivity);
      window.removeEventListener('blur', updateRailActivity);
    };
  }, []);

  React.useEffect(() => {
    const container = scrollRef.current;
    const track = trackRef.current;
    if (!container || !track || typeof ResizeObserver === 'undefined') {
      return;
    }
    let frameId = 0;
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(frameId);
      frameId = window.requestAnimationFrame(() => {
        setLayoutVersion(version => version + 1);
      });
    });
    observer.observe(container);
    observer.observe(track);
    return () => {
      window.cancelAnimationFrame(frameId);
      observer.disconnect();
    };
  }, [renderedItemsSignature]);

  React.useEffect(() => {
    if (!shouldRunAutoScroll) {
      return;
    }
    const container = scrollRef.current;
    const track = trackRef.current;
    if (!container || !track) {
      return;
    }

    const totalTrackWidth = track.scrollWidth;
    if (!Number.isFinite(totalTrackWidth) || totalTrackWidth <= 0) {
      return;
    }
    const maxScrollLeft = Math.max(0, totalTrackWidth - container.clientWidth);
    if (maxScrollLeft <= 0) {
      return;
    }
    const loopWidth = useLoopCopies && loopCopyCount > 0 ? totalTrackWidth / loopCopyCount : 0;
    const loopRightBoundary = useLoopCopies
      ? Math.min(loopWidth * 2, maxScrollLeft)
      : maxScrollLeft;
    const nearingBoundaryThresholdPx =
      useLoopCopies && loopWidth > 0 ? Math.max(140, loopWidth * 0.18) : 160;
    const effectiveNeedMoreThresholdPx =
      typeof needMoreAheadPx === 'number' && Number.isFinite(needMoreAheadPx)
        ? Math.max(nearingBoundaryThresholdPx, needMoreAheadPx)
        : nearingBoundaryThresholdPx;

    let frameId = 0;
    let lastTimestamp = performance.now();
    const speedDistancePx = autoScrollMode === 'loop' && loopWidth > 0 ? loopWidth : maxScrollLeft;
    const speedPxPerSecond =
      typeof autoScrollPxPerSecond === 'number' && autoScrollPxPerSecond > 0
        ? autoScrollPxPerSecond
        : animationSeconds && animationSeconds > 0
          ? speedDistancePx / animationSeconds
          : FALLBACK_AUTO_SCROLL_PX_PER_SECOND;
    // 'right' = new items enter from the right = scrollLeft increases (content moves left)
    // 'left'  = new items enter from the left  = scrollLeft decreases (content moves right)
    const forwardDirection = autoScrollDirection === 'right' ? 1 : -1;
    let direction = forwardDirection;
    let virtualScrollLeft = container.scrollLeft;
    const maybeRequestMoreItems = (scrollLeft: number) => {
      if (!isRailActive || typeof onNeedMoreItems !== 'function') {
        return;
      }
      const isNearBoundary =
        useLoopCopies && loopWidth > 0
          ? forwardDirection > 0
            ? scrollLeft >= loopRightBoundary - effectiveNeedMoreThresholdPx
            : scrollLeft <= effectiveNeedMoreThresholdPx
          : maxScrollLeft > 0 &&
            scrollLeft >= Math.max(0, maxScrollLeft - effectiveNeedMoreThresholdPx);

      if (isNearBoundary) {
        const now = Date.now();
        if (now - lastNeedMoreRequestAtRef.current >= NEED_MORE_REQUEST_MIN_INTERVAL_MS) {
          lastNeedMoreRequestAtRef.current = now;
          onNeedMoreItems();
        }
      }
    };

    if (useLoopCopies && loopWidth > 0) {
      const preferredStart = Math.min(loopWidth, maxScrollLeft);
      // Only reset if the position is clearly invalid (negative or beyond max).
      // Don't reset just because it's outside the preferred range — that causes
      // random jumps when the effect re-runs due to items changing.
      if (container.scrollLeft < 0 || container.scrollLeft > maxScrollLeft) {
        container.scrollLeft = preferredStart;
      } else if (container.scrollLeft === 0 && forwardDirection > 0) {
        // Fresh mount: start at the preferred position so the loop has runway in both directions
        container.scrollLeft = preferredStart;
      }
      virtualScrollLeft = container.scrollLeft;
    } else if (autoScrollMode === 'bounce' && maxScrollLeft > 0) {
      container.scrollLeft = forwardDirection > 0 ? 0 : maxScrollLeft;
      virtualScrollLeft = container.scrollLeft;
    }
    maybeRequestMoreItems(virtualScrollLeft);

    const tick = (timestamp: number) => {
      const elapsedMs = Math.min(timestamp - lastTimestamp, 100);
      lastTimestamp = timestamp;
      const paused = isHoveringRef.current || Date.now() < autoScrollResumeAtRef.current;
      if (paused) {
        virtualScrollLeft = container.scrollLeft;
      }

      if (!paused) {
        if (Math.abs(container.scrollLeft - virtualScrollLeft) > 1) {
          virtualScrollLeft = container.scrollLeft;
        }
        if (useLoopCopies && loopWidth > 0) {
          virtualScrollLeft += (forwardDirection * (speedPxPerSecond * elapsedMs)) / 1000;
          if (forwardDirection > 0 && virtualScrollLeft >= loopRightBoundary) {
            virtualScrollLeft -= loopWidth;
          } else if (forwardDirection < 0 && virtualScrollLeft <= 0) {
            virtualScrollLeft += loopWidth;
          }
          if (virtualScrollLeft < 0) {
            virtualScrollLeft = 0;
          } else if (virtualScrollLeft > maxScrollLeft) {
            virtualScrollLeft = maxScrollLeft;
          }
          container.scrollLeft = virtualScrollLeft;
        } else if (typeof onNeedMoreItems === 'function' && maxScrollLeft > 0) {
          virtualScrollLeft += (forwardDirection * (speedPxPerSecond * elapsedMs)) / 1000;
          if (virtualScrollLeft < 0) {
            virtualScrollLeft = 0;
          } else if (virtualScrollLeft > maxScrollLeft) {
            virtualScrollLeft = maxScrollLeft;
          }
          container.scrollLeft = virtualScrollLeft;
        } else if (maxScrollLeft > 0) {
          virtualScrollLeft += (direction * (speedPxPerSecond * elapsedMs)) / 1000;
          if (virtualScrollLeft >= maxScrollLeft) {
            virtualScrollLeft = maxScrollLeft;
            direction = -1;
          } else if (virtualScrollLeft <= 0) {
            virtualScrollLeft = 0;
            direction = 1;
          }
          container.scrollLeft = virtualScrollLeft;
        }
      }

      maybeRequestMoreItems(container.scrollLeft);

      frameId = window.requestAnimationFrame(tick);
    };

    frameId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [
    animationSeconds,
    autoScrollDirection,
    autoScrollMode,
    autoScrollPxPerSecond,
    isRailActive,
    layoutVersion,
    loopCopyCount,
    needMoreAheadPx,
    useLoopCopies,
    renderedItemsSignature,
    onNeedMoreItems,
    shouldRunAutoScroll,
  ]);
  const beginInteraction = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    if (isInteractiveEventTarget(event.target)) {
      autoScrollResumeAtRef.current = Date.now() + 900;
      return;
    }
    const container = scrollRef.current;
    dragStateRef.current.pointerId = event.pointerId;
    dragStateRef.current.startX = event.clientX;
    dragStateRef.current.startY = event.clientY;
    dragStateRef.current.startScrollLeft = container?.scrollLeft ?? 0;
    autoScrollResumeAtRef.current = Date.now() + 1800;
    event.currentTarget.setPointerCapture(event.pointerId);
  }, []);
  const trackInteraction = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (dragStateRef.current.pointerId !== event.pointerId) {
      return;
    }
    const container = scrollRef.current;
    if (!container) {
      return;
    }
    const deltaX = event.clientX - dragStateRef.current.startX;
    const deltaY = event.clientY - dragStateRef.current.startY;
    container.scrollLeft = dragStateRef.current.startScrollLeft - deltaX;
    autoScrollResumeAtRef.current = Date.now() + 1800;
    if (Math.abs(deltaX) > 8 || Math.abs(deltaY) > 8) {
      dragStateRef.current.suppressClickUntil = Date.now() + 250;
    }
  }, []);
  const endInteraction = React.useCallback((event?: React.PointerEvent<HTMLDivElement>) => {
    if (
      event &&
      dragStateRef.current.pointerId === event.pointerId &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragStateRef.current.pointerId = -1;
    autoScrollResumeAtRef.current = Date.now() + 1400;
  }, []);
  const getWheelScrollDelta = React.useCallback(
    (event: WheelLikeEvent) => {
      if (event.shiftKey) {
        return event.deltaY;
      }

      const absDeltaX = Math.abs(event.deltaX);
      const absDeltaY = Math.abs(event.deltaY);
      if (absDeltaX > 2 && absDeltaX >= absDeltaY * 2) {
        return event.deltaX;
      }
      if (scrollWithVerticalWheel) {
        return event.deltaY;
      }
      if (absDeltaY > 0) {
        return 0;
      }
      return event.deltaX;
    },
    [scrollWithVerticalWheel]
  );
  const handleItemClick = React.useCallback(
    (event: React.MouseEvent<HTMLButtonElement>, onClick?: () => void) => {
      if (!onClick) {
        return;
      }
      if (Date.now() < dragStateRef.current.suppressClickUntil) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      onClick();
    },
    []
  );

  React.useEffect(() => {
    const container = scrollRef.current;
    if (!container) {
      return;
    }

    const handleWheel = (event: WheelEvent) => {
      const maxScrollLeft = container.scrollWidth - container.clientWidth;
      if (maxScrollLeft <= 0) {
        return;
      }
      const scrollDelta = getWheelScrollDelta(event);
      if (scrollDelta === 0) {
        return;
      }
      if (
        (scrollDelta < 0 && container.scrollLeft <= 0) ||
        (scrollDelta > 0 && container.scrollLeft >= maxScrollLeft)
      ) {
        return;
      }
      const pixelDelta =
        event.deltaMode === 1
          ? scrollDelta * 40
          : event.deltaMode === 2
            ? scrollDelta * 400
            : scrollDelta;
      if (pixelDelta === 0) {
        return;
      }
      autoScrollResumeAtRef.current = Date.now() + 1800;
      container.scrollLeft += pixelDelta;
      event.preventDefault();
      event.stopPropagation();
    };

    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      container.removeEventListener('wheel', handleWheel);
    };
  }, [getWheelScrollDelta]);

  if (visibleItems.length === 0) {
    return null;
  }

  return (
    <div
      ref={scrollRef}
      className="scrollbar-hide overflow-x-auto pb-1"
      onMouseEnter={() => {
        isHoveringRef.current = true;
      }}
      onMouseLeave={() => {
        isHoveringRef.current = false;
      }}
      onPointerDown={beginInteraction}
      onPointerMove={trackInteraction}
      onPointerUp={event => endInteraction(event)}
      onPointerCancel={event => endInteraction(event)}
    >
      <div
        ref={trackRef}
        className={`flex w-max gap-3 pr-2 ${centerTrack && !isAnimatedCarousel ? 'mx-auto' : ''}`}
      >
        {renderedItems.map(({ item, key }, index) => (
          <RailCard key={key} item={item} index={index} handleItemClick={handleItemClick} />
        ))}
      </div>
    </div>
  );
});
