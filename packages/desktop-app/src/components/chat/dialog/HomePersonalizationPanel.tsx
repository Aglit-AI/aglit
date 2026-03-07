import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { HomeMusicPersonalization, HomePersonalization } from '@aglit-ai/types';
import {
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Music4,
  Pause,
  Play,
  SkipBack,
  SkipForward,
} from 'lucide-react';

import { useToast } from '../../../hooks/useToast';
import { executeTool } from '../../../hooks/useToolsAPI';
import { runPersonalizationRefresh } from '../../../utils/personalizationRefresh';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { AnchoredDialog } from '../../AnchoredDialog';
import { SecureAudio, SecureImage, SecureVideo } from '../../shared/SecureMedia';

interface HomePersonalizationPanelProps {
  agentId: string;
  sessionId?: string | null;
  compact?: boolean;
  personalizationRunning?: boolean;
  onPersonalizationChange?: (personalization: HomePersonalization | null) => void;
  personalization?: HomePersonalization | null;
}

type ToolResult = {
  success?: boolean;
  personalization?: HomePersonalization | null;
  summary?: string;
};

const WAVEFORM_BAR_COUNT = 24;
const WAVEFORM_INTERVAL_MS = 140;
const BACKGROUND_ROTATE_INTERVAL_MS = 22000;
const BACKGROUND_FADE_DURATION_MS = 900;

type ResolvedBackgroundLayer = {
  key: string;
  assetUrl: string;
  mediaType: 'image' | 'video';
};

const toResolvedAssetUrl = (raw?: string | null): string | null => {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }
  const trimmed = raw.trim();
  return resolveSessionAssetSrc([trimmed]) ?? trimmed;
};

const extractSpotifyTrackId = (rawValue?: string): string | null => {
  if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
    return null;
  }
  const value = rawValue.trim();
  const uriMatch = /^spotify:track:([A-Za-z0-9]+)$/i.exec(value);
  if (uriMatch?.[1]) {
    return uriMatch[1];
  }
  const pathMatch = /open\.spotify\.com\/track\/([A-Za-z0-9]+)/i.exec(value);
  return pathMatch?.[1] ?? null;
};

const toSpotifyTrackUrl = (rawValue?: string): string | null => {
  if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
    return null;
  }
  const trackId = extractSpotifyTrackId(rawValue);
  return trackId ? `https://open.spotify.com/track/${trackId}` : rawValue.trim();
};

const deriveTitleFromAsset = (raw?: string | null): string | null => {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }
  const normalized = raw.replace(/\\/g, '/').trim();
  const fileName = normalized.split('/').pop() ?? normalized;
  const withoutExtension = fileName.replace(/\.[a-z0-9]+$/i, '').trim();
  const cleaned = withoutExtension.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > 0 ? cleaned : null;
};

const createInitialWaveform = (size = WAVEFORM_BAR_COUNT): number[] =>
  Array.from({ length: size }, (_, index) => {
    const centerDistance = Math.abs(index - (size - 1) / 2) / size;
    return 0.22 + Math.max(0, 0.46 - centerDistance * 0.7);
  });

const subtleRefreshButtonClassName =
  'inline-flex min-h-10 items-center justify-center rounded-full border border-sky-300/20 bg-slate-950/76 px-3 py-2 text-sky-100 shadow-[0_10px_28px_-18px_rgba(56,189,248,0.9),inset_0_1px_0_rgba(255,255,255,0.05)] backdrop-blur-xl transition hover:border-sky-200/35 hover:bg-slate-900/82 hover:text-white disabled:cursor-not-allowed disabled:opacity-50';

export function HomePersonalizationPanel({
  agentId,
  compact = false,
  personalizationRunning = false,
  onPersonalizationChange,
  personalization,
}: HomePersonalizationPanelProps) {
  const { showToast } = useToast();
  const [loading, setLoading] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [musicPanelOpen, setMusicPanelOpen] = useState(false);
  const [activeBackgroundIndex, setActiveBackgroundIndex] = useState(0);
  const [activeMusicIndex, setActiveMusicIndex] = useState(0);
  const [isLocalPlaying, setIsLocalPlaying] = useState(false);
  const [spotifyAlbumArtUrl, setSpotifyAlbumArtUrl] = useState<string | null>(null);
  const [waveformBars, setWaveformBars] = useState<number[]>(() => createInitialWaveform());
  const [currentBackgroundLayer, setCurrentBackgroundLayer] =
    useState<ResolvedBackgroundLayer | null>(null);
  const [previousBackgroundLayer, setPreviousBackgroundLayer] =
    useState<ResolvedBackgroundLayer | null>(null);
  const [currentBackgroundVisible, setCurrentBackgroundVisible] = useState(true);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const handlePersonalize = useCallback(async () => {
    if (loading || resetting || personalizationRunning) {
      return;
    }
    setLoading(true);
    try {
      const result = await runPersonalizationRefresh({
        kind: 'background',
        agentId,
      });
      const data = (result.data ?? {}) as ToolResult;
      if (data.personalization) {
        onPersonalizationChange?.(data.personalization);
      }
      setPanelOpen(false);
      showToast(data.summary || 'Background personalization started.', 'success');
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : 'Failed to start background refresh task.',
        'error'
      );
    } finally {
      setLoading(false);
    }
  }, [agentId, loading, onPersonalizationChange, personalizationRunning, resetting, showToast]);

  const handleResetDesign = useCallback(async () => {
    if (loading || resetting || personalizationRunning) {
      return;
    }
    setResetting(true);
    try {
      const result = await executeTool({
        toolName: 'p1_system',
        args: {
          action: 'update_home_background',
          agentId,
          items: [],
        },
        x_aglit_ai_tool_reason: `UI: Reset personalized backgrounds for ${agentId}`,
      });
      const resultData = (result.data ?? {}) as ToolResult;
      if (resultData.personalization) {
        onPersonalizationChange?.(resultData.personalization);
      }
      setPanelOpen(false);
      showToast('Background reset.', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Failed to reset background.', 'error');
    } finally {
      setResetting(false);
    }
  }, [agentId, loading, onPersonalizationChange, personalizationRunning, resetting, showToast]);

  const handleResetMusic = useCallback(async () => {
    if (loading || resetting || personalizationRunning) {
      return;
    }
    setResetting(true);
    try {
      const result = await executeTool({
        toolName: 'p1_system',
        args: {
          action: 'update_home_music',
          agentId,
          items: [],
        },
        x_aglit_ai_tool_reason: `UI: Reset personalized music for ${agentId}`,
      });
      const resultData = (result.data ?? {}) as ToolResult;
      if (resultData.personalization) {
        onPersonalizationChange?.(resultData.personalization);
      }
      setMusicPanelOpen(false);
      showToast('Music reset.', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Failed to reset music.', 'error');
    } finally {
      setResetting(false);
    }
  }, [agentId, loading, onPersonalizationChange, personalizationRunning, resetting, showToast]);

  const handleRefreshMusic = useCallback(async () => {
    if (loading || resetting || personalizationRunning) {
      return;
    }
    setLoading(true);
    try {
      const result = await runPersonalizationRefresh({
        kind: 'music',
        agentId,
      });
      const data = (result.data ?? {}) as ToolResult;
      if (data.personalization) {
        onPersonalizationChange?.(data.personalization);
      }
      setMusicPanelOpen(false);
      showToast(data.summary || 'Music personalization started.', 'success');
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : 'Failed to start music refresh task.',
        'error'
      );
    } finally {
      setLoading(false);
    }
  }, [agentId, loading, onPersonalizationChange, personalizationRunning, resetting, showToast]);

  const backgroundItems = useMemo(() => {
    const candidates = personalization?.backgrounds ?? [];
    return candidates.filter(item => Boolean(toResolvedAssetUrl(item.assetUrl)));
  }, [personalization?.backgrounds]);
  const activeBackground = backgroundItems[activeBackgroundIndex] ?? null;
  const musicItems = useMemo(() => {
    const candidates = personalization?.music ?? [];
    return candidates.filter(item => {
      const hasLocalAudio = Boolean(toResolvedAssetUrl(item.assetUrl));
      const hasSpotifyTrack = Boolean(toSpotifyTrackUrl(item.spotifyTrackUrl));
      return hasLocalAudio || hasSpotifyTrack;
    });
  }, [personalization?.music]);
  const activeMusic: HomeMusicPersonalization | null = musicItems[activeMusicIndex] ?? null;
  const hasMusicQueue = musicItems.length > 0;

  const backgroundAssetUrl = useMemo(() => {
    return toResolvedAssetUrl(activeBackground?.assetUrl);
  }, [activeBackground?.assetUrl]);
  const resolvedActiveBackground = useMemo<ResolvedBackgroundLayer | null>(() => {
    if (!backgroundAssetUrl || !activeBackground) {
      return null;
    }
    return {
      key: `${activeBackground.mediaType}:${backgroundAssetUrl}`,
      assetUrl: backgroundAssetUrl,
      mediaType: activeBackground.mediaType,
    };
  }, [activeBackground, backgroundAssetUrl]);

  const localMusicAssetUrl = useMemo(
    () => toResolvedAssetUrl(activeMusic?.assetUrl),
    [activeMusic?.assetUrl]
  );
  const albumArtAssetUrl = useMemo(
    () => toResolvedAssetUrl(activeMusic?.albumArtAssetUrl ?? activeMusic?.albumArtUrl),
    [activeMusic?.albumArtAssetUrl, activeMusic?.albumArtUrl]
  );
  const spotifyTrackUrl = useMemo(
    () => toSpotifyTrackUrl(activeMusic?.spotifyTrackUrl),
    [activeMusic?.spotifyTrackUrl]
  );
  useEffect(() => {
    if (albumArtAssetUrl) {
      setSpotifyAlbumArtUrl(albumArtAssetUrl);
      return;
    }
    if (!spotifyTrackUrl) {
      setSpotifyAlbumArtUrl(null);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    const resolveAlbumArt = async () => {
      try {
        const response = await fetch(
          `https://open.spotify.com/oembed?url=${encodeURIComponent(spotifyTrackUrl)}`,
          { signal: controller.signal }
        );
        if (!response.ok) {
          if (!cancelled) {
            setSpotifyAlbumArtUrl(null);
          }
          return;
        }
        const payload = (await response.json()) as { thumbnail_url?: string };
        const thumbnail =
          typeof payload.thumbnail_url === 'string' ? payload.thumbnail_url.trim() : '';
        if (!cancelled) {
          setSpotifyAlbumArtUrl(thumbnail.length > 0 ? thumbnail : null);
        }
      } catch {
        if (!cancelled) {
          setSpotifyAlbumArtUrl(null);
        }
      }
    };

    void resolveAlbumArt();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [albumArtAssetUrl, spotifyTrackUrl]);
  const isSpotifyTrack = Boolean(spotifyTrackUrl);
  const hasLocalAudio = Boolean(localMusicAssetUrl);
  const isSpotifyOnlyTrack = isSpotifyTrack && !hasLocalAudio;
  const providerLabel = (activeMusic?.provider ?? '').trim().toLowerCase();
  const isSunoLikeTrack =
    hasLocalAudio &&
    (providerLabel.includes('suno') ||
      activeMusic?.source === 'generated' ||
      activeMusic?.source === 'mixed' ||
      !isSpotifyTrack);
  const sourceLabel = isSpotifyOnlyTrack ? 'Spotify' : isSunoLikeTrack ? 'Suno' : 'Generated';
  const effectiveAlbumArtUrl = spotifyAlbumArtUrl ?? albumArtAssetUrl;
  useEffect(() => {
    if (backgroundItems.length === 0) {
      setActiveBackgroundIndex(0);
      return;
    }
    setActiveBackgroundIndex(current => (current < backgroundItems.length ? current : 0));
  }, [backgroundItems.length]);

  useEffect(() => {
    if (backgroundItems.length <= 1) {
      return;
    }
    const timer = window.setInterval(() => {
      setActiveBackgroundIndex(current => (current + 1) % backgroundItems.length);
    }, BACKGROUND_ROTATE_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [backgroundItems.length]);

  useEffect(() => {
    if (!resolvedActiveBackground) {
      setCurrentBackgroundLayer(null);
      setPreviousBackgroundLayer(null);
      setCurrentBackgroundVisible(true);
      return;
    }

    if (!currentBackgroundLayer) {
      setCurrentBackgroundLayer(resolvedActiveBackground);
      setPreviousBackgroundLayer(null);
      setCurrentBackgroundVisible(true);
      return;
    }

    if (currentBackgroundLayer.key === resolvedActiveBackground.key) {
      return;
    }

    setPreviousBackgroundLayer(currentBackgroundLayer);
    setCurrentBackgroundLayer(resolvedActiveBackground);
    setCurrentBackgroundVisible(false);

    const revealTimer = window.setTimeout(() => {
      setCurrentBackgroundVisible(true);
    }, 24);
    const cleanupTimer = window.setTimeout(() => {
      setPreviousBackgroundLayer(null);
    }, BACKGROUND_FADE_DURATION_MS);

    return () => {
      window.clearTimeout(revealTimer);
      window.clearTimeout(cleanupTimer);
    };
  }, [currentBackgroundLayer, resolvedActiveBackground]);

  useEffect(() => {
    if (musicItems.length === 0) {
      setActiveMusicIndex(0);
      return;
    }
    setActiveMusicIndex(current => {
      if (current < musicItems.length) {
        return current;
      }
      return 0;
    });
  }, [musicItems.length]);

  useEffect(() => {
    setIsLocalPlaying(false);
  }, [activeMusicIndex]);

  useEffect(() => {
    if (!isLocalPlaying) {
      setWaveformBars(createInitialWaveform());
      return;
    }

    let tick = 0;
    const waveformBoost = 1;
    const timer = window.setInterval(() => {
      tick += 1;
      setWaveformBars(previous =>
        previous.map((_, index) => {
          const centerDistance =
            Math.abs(index - (WAVEFORM_BAR_COUNT - 1) / 2) / WAVEFORM_BAR_COUNT;
          const centerBias = Math.max(0.2, 1 - centerDistance * 1.4);
          const pulse = Math.abs(Math.sin((tick + index) * 0.38));
          const shimmer = Math.abs(Math.cos((tick * 0.22 + index * 0.67) * 0.8));
          const value = (0.2 + pulse * 0.5 + shimmer * 0.3) * centerBias * waveformBoost;
          return Math.max(0.08, Math.min(1, value));
        })
      );
    }, WAVEFORM_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [isLocalPlaying, activeMusicIndex]);

  const handleToggleLocalPlayback = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) {
      return;
    }
    if (audio.paused) {
      void audio.play().catch(() => {
        setIsLocalPlaying(false);
      });
      return;
    }
    audio.pause();
  }, []);

  const trackTitle =
    activeMusic?.title?.trim() ||
    deriveTitleFromAsset(activeMusic?.assetUrl ?? activeMusic?.filePath) ||
    (isSpotifyOnlyTrack ? 'Spotify song' : 'Generated song');
  const transportButtonClassName = `relative inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition ${
    isSpotifyOnlyTrack
      ? 'border-emerald-300/50 bg-emerald-300/15 text-emerald-100 hover:border-emerald-200/80 hover:bg-emerald-300/25'
      : 'border-cyan-300/50 bg-cyan-300/15 text-cyan-100 hover:border-cyan-200/80 hover:bg-cyan-300/25'
  }`;
  const playButtonLabel = hasLocalAudio
    ? `${isLocalPlaying ? 'Pause' : 'Play'} ${trackTitle}`
    : `Open ${trackTitle} on Spotify`;
  const handlePlayButton = useCallback(() => {
    if (hasLocalAudio) {
      handleToggleLocalPlayback();
      return;
    }
    if (spotifyTrackUrl) {
      window.open(spotifyTrackUrl, '_blank', 'noopener,noreferrer');
      return;
    }
    showToast('No playable track is available yet. Run Daily Glint again.', 'error');
  }, [handleToggleLocalPlayback, hasLocalAudio, showToast, spotifyTrackUrl]);
  const handlePreviousTrack = useCallback(() => {
    if (musicItems.length <= 1) {
      return;
    }
    setActiveMusicIndex(current => (current - 1 + musicItems.length) % musicItems.length);
  }, [musicItems.length]);
  const handleNextTrack = useCallback(() => {
    if (musicItems.length <= 1) {
      return;
    }
    setActiveMusicIndex(current => (current + 1) % musicItems.length);
  }, [musicItems.length]);

  return (
    <>
      {currentBackgroundLayer ? (
        <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
          {previousBackgroundLayer ? (
            <div
              className="absolute inset-0 transition-opacity ease-out"
              style={{
                opacity: currentBackgroundVisible ? 0 : 1,
                transitionDuration: `${BACKGROUND_FADE_DURATION_MS}ms`,
              }}
            >
              {previousBackgroundLayer.mediaType === 'video' ? (
                <SecureVideo
                  src={previousBackgroundLayer.assetUrl}
                  className="h-full w-full object-cover opacity-24"
                  muted
                  autoPlay
                  loop
                  playsInline
                />
              ) : (
                <SecureImage
                  src={previousBackgroundLayer.assetUrl}
                  className="h-full w-full object-cover opacity-20"
                  alt=""
                />
              )}
            </div>
          ) : null}
          <div
            className="absolute inset-0 transition-opacity ease-out"
            style={{
              opacity: currentBackgroundVisible ? 1 : 0,
              transitionDuration: `${BACKGROUND_FADE_DURATION_MS}ms`,
            }}
          >
            {currentBackgroundLayer.mediaType === 'video' ? (
              <SecureVideo
                src={currentBackgroundLayer.assetUrl}
                className="h-full w-full object-cover opacity-26"
                muted
                autoPlay
                loop
                playsInline
              />
            ) : (
              <SecureImage
                src={currentBackgroundLayer.assetUrl}
                className="h-full w-full object-cover opacity-20"
                alt=""
              />
            )}
          </div>
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(251,191,36,0.12),transparent_32%),linear-gradient(180deg,rgba(15,23,42,0.15),rgba(15,23,42,0.72))]" />
        </div>
      ) : null}

      <div
        className={`fixed left-4 z-30 flex flex-col gap-2 ${
          compact ? 'bottom-20' : 'bottom-6 sm:bottom-8'
        }`}
      >
        <AnchoredDialog
          isOpen={musicPanelOpen}
          onClose={() => setMusicPanelOpen(false)}
          title="Personalize music"
          description="Generate or collect a tighter personalized queue from your recent taste and connected providers."
          widthClassName="w-[304px]"
          footer={
            <div className="flex items-center justify-center gap-3">
              <button
                type="button"
                className="min-w-[118px] rounded-full border border-slate-600/80 bg-slate-900/70 px-5 py-2.5 text-xs font-medium text-slate-100 transition hover:border-slate-400 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => void handleResetMusic()}
                disabled={loading || resetting || personalizationRunning}
              >
                {resetting ? 'Resetting...' : 'Reset'}
              </button>
              <button
                type="button"
                className="min-w-[118px] rounded-full border border-cyan-300/30 bg-gradient-to-r from-cyan-300 via-sky-300 to-blue-300 px-5 py-2.5 text-xs font-semibold text-slate-950 shadow-[0_16px_30px_-20px_rgba(125,211,252,0.9)] transition hover:from-cyan-200 hover:via-sky-200 hover:to-blue-200 disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => void handleRefreshMusic()}
                disabled={loading || resetting || personalizationRunning}
              >
                {loading || personalizationRunning ? 'Starting...' : 'Personalize'}
              </button>
            </div>
          }
        />
        <div className="flex items-center gap-2">
          {hasMusicQueue && activeMusic ? (
            <div
              className={`relative flex items-center gap-2.5 rounded-full px-3 py-2 backdrop-blur-xl ${
                isSpotifyOnlyTrack
                  ? 'border border-emerald-300/45 bg-slate-950/86 shadow-[0_10px_30px_rgba(5,46,22,0.35)]'
                  : 'border border-cyan-300/40 bg-slate-950/84 shadow-[0_10px_30px_rgba(2,6,23,0.42)]'
              }`}
            >
              {effectiveAlbumArtUrl ? (
                <div className="pointer-events-none absolute inset-0 rounded-full opacity-40">
                  <SecureImage
                    src={effectiveAlbumArtUrl}
                    className="h-full w-full rounded-full object-cover blur-lg"
                    alt=""
                  />
                </div>
              ) : null}
              {effectiveAlbumArtUrl ? (
                <span className="relative inline-flex h-7 w-7 shrink-0 overflow-hidden rounded-md border border-white/20 bg-slate-900/70">
                  <SecureImage
                    src={effectiveAlbumArtUrl}
                    className="h-full w-full object-cover"
                    alt=""
                  />
                </span>
              ) : null}
              <button
                type="button"
                className={`${transportButtonClassName} disabled:cursor-not-allowed disabled:opacity-40`}
                onClick={handlePreviousTrack}
                aria-label="Previous track"
                disabled={musicItems.length <= 1}
              >
                <SkipBack size={11} />
              </button>
              <button
                type="button"
                className={transportButtonClassName}
                onClick={handlePlayButton}
                aria-label={playButtonLabel}
              >
                {isSpotifyOnlyTrack ? (
                  <ExternalLink size={11} />
                ) : isLocalPlaying ? (
                  <Pause size={12} />
                ) : (
                  <Play size={12} />
                )}
              </button>
              <button
                type="button"
                className={`${transportButtonClassName} disabled:cursor-not-allowed disabled:opacity-40`}
                onClick={handleNextTrack}
                aria-label="Next track"
                disabled={musicItems.length <= 1}
              >
                <SkipForward size={11} />
              </button>
              <div className="relative flex h-6 items-end gap-[2px]">
                {waveformBars.map((level, index) => (
                  <span
                    key={`wave-${index}`}
                    className={`w-[2px] rounded-full ${
                      isSpotifyOnlyTrack
                        ? 'bg-gradient-to-t from-emerald-500 via-emerald-300 to-lime-100 shadow-[0_0_8px_rgba(74,222,128,0.45)]'
                        : 'bg-gradient-to-t from-blue-500 via-sky-400 to-cyan-200 shadow-[0_0_8px_rgba(56,189,248,0.45)]'
                    }`}
                    style={{
                      height: `${Math.round(6 + level * 17)}px`,
                      opacity: 0.52 + level * 0.48,
                    }}
                  />
                ))}
              </div>
              <div className="relative flex min-w-0 flex-col">
                <span
                  className={`text-[9px] uppercase tracking-[0.14em] ${
                    isSpotifyOnlyTrack ? 'text-emerald-200/90' : 'text-cyan-200/90'
                  }`}
                >
                  {sourceLabel}
                </span>
                <span className="max-w-[132px] truncate text-[10px] text-slate-100">
                  {trackTitle}
                </span>
              </div>
              {hasLocalAudio ? (
                <SecureAudio
                  ref={audioRef}
                  key={`${activeMusicIndex}-${localMusicAssetUrl ?? 'none'}`}
                  src={localMusicAssetUrl ?? undefined}
                  preload="none"
                  className="hidden"
                  onPlay={() => setIsLocalPlaying(true)}
                  onPause={() => setIsLocalPlaying(false)}
                  onEnded={() => setIsLocalPlaying(false)}
                />
              ) : null}
            </div>
          ) : null}
          <button
            type="button"
            className={`${subtleRefreshButtonClassName} ${!hasMusicQueue ? 'shadow-[0_18px_42px_-24px_rgba(56,189,248,0.95),inset_0_1px_0_rgba(255,255,255,0.05)]' : 'min-h-8 px-2.5 py-1.5'}`}
            onClick={() => setMusicPanelOpen(open => !open)}
            disabled={loading || resetting || personalizationRunning}
            title="Refresh music"
            aria-label="Refresh music"
          >
            {loading || personalizationRunning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Music4 className={`${!hasMusicQueue ? 'h-4 w-4' : 'h-3.5 w-3.5'}`} />
            )}
          </button>
        </div>
      </div>

      <div
        className={`fixed right-5 z-30 flex flex-col items-end gap-2 ${
          compact ? 'bottom-20' : 'bottom-6 sm:bottom-8'
        }`}
      >
        <AnchoredDialog
          isOpen={panelOpen}
          onClose={() => setPanelOpen(false)}
          title="Personalize background"
          description="Generate a fresh chat background from your recent chats, local photos, browser activity, and connected image providers when needed."
          widthClassName="w-[338px]"
          footer={
            <div className="flex items-center justify-center gap-3">
              <button
                type="button"
                className="min-w-[118px] rounded-full border border-slate-600/80 bg-slate-900/70 px-5 py-2.5 text-xs font-medium text-slate-100 transition hover:border-slate-400 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => void handleResetDesign()}
                disabled={loading || resetting || personalizationRunning}
              >
                {resetting ? 'Resetting...' : 'Reset'}
              </button>
              <button
                type="button"
                className="min-w-[118px] rounded-full border border-cyan-300/30 bg-gradient-to-r from-cyan-300 via-sky-300 to-blue-300 px-5 py-2.5 text-xs font-semibold text-slate-950 shadow-[0_16px_30px_-20px_rgba(125,211,252,0.9)] transition hover:from-cyan-200 hover:via-sky-200 hover:to-blue-200 disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => void handlePersonalize()}
                disabled={loading || resetting || personalizationRunning}
              >
                {loading || personalizationRunning ? 'Starting...' : 'Personalize'}
              </button>
            </div>
          }
        />

        <button
          type="button"
          className={`${subtleRefreshButtonClassName} group relative shadow-[0_18px_42px_-24px_rgba(56,189,248,0.95),inset_0_1px_0_rgba(255,255,255,0.05)]`}
          onClick={() => setPanelOpen(open => !open)}
          disabled={loading || resetting || personalizationRunning}
          title="Personalize background"
          aria-label="Personalize background"
        >
          <span className="pointer-events-none absolute inset-0 rounded-full bg-[radial-gradient(circle_at_top_left,rgba(125,211,252,0.16),transparent_50%)]" />
          {loading || personalizationRunning ? (
            <Loader2 className="relative h-4 w-4 animate-spin" />
          ) : (
            <ImageIcon className="relative h-4 w-4" />
          )}
        </button>
      </div>
    </>
  );
}
