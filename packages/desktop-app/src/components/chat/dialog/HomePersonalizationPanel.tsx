import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { HomeMusicPersonalization, HomePersonalization } from '@aglit-ai/types';
import { ExternalLink, Pause, Play } from 'lucide-react';

import { useToast } from '../../../hooks/useToast';
import { executeTool } from '../../../hooks/useToolsAPI';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { SecureAudio, SecureImage, SecureVideo } from '../../shared/SecureMedia';

interface HomePersonalizationPanelProps {
  agentId: string;
  sessionId?: string | null;
  compact?: boolean;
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
const PLAYLIST_ROTATE_INTERVAL_MS = 26000;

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

const createInitialWaveform = (size = WAVEFORM_BAR_COUNT): number[] =>
  Array.from({ length: size }, (_, index) => {
    const centerDistance = Math.abs(index - (size - 1) / 2) / size;
    return 0.22 + Math.max(0, 0.46 - centerDistance * 0.7);
  });

export function HomePersonalizationPanel({
  agentId,
  sessionId,
  compact = false,
  onPersonalizationChange,
  personalization,
}: HomePersonalizationPanelProps) {
  const { showToast } = useToast();
  const [loading, setLoading] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [activeMusicIndex, setActiveMusicIndex] = useState(0);
  const [isLocalPlaying, setIsLocalPlaying] = useState(false);
  const [waveformBars, setWaveformBars] = useState<number[]>(() => createInitialWaveform());
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const handlePersonalize = useCallback(async () => {
    if (loading || resetting) {
      return;
    }
    setLoading(true);
    try {
      const clearMusicResult = await executeTool({
        toolName: 'p1_system',
        args: {
          action: 'update_home_music',
          agentId,
          items: [],
        },
        x_aglit_ai_tool_reason: `UI: Clear stale Daily Glint music for ${agentId} before regeneration`,
      });
      if (clearMusicResult.success) {
        const clearMusicData = (clearMusicResult.data ?? {}) as ToolResult;
        if (clearMusicData.personalization) {
          onPersonalizationChange?.(clearMusicData.personalization);
        }
      }

      const result = await executeTool({
        toolName: 'p1_chat',
        args: {
          action: 'send_message',
          agent_id: 'myra-personalization',
          session_id: sessionId ?? undefined,
          await_response: true,
          enable_autopilot: true,
          focus: false,
          message:
            `Create a Daily Glint for agent "${agentId}". ` +
            'Use p1_system action="update_home_background" with an items list. ' +
            'Use p1_system action="update_home_music" with an items list. ' +
            'For music items, set source="spotify" for Spotify tracks and source="generated" for downloaded Suno tracks. ' +
            'If no playable music was produced, explicitly call update_home_music with items: []. ' +
            'Use p1_system action="update_home_theme" for dynamic colors and fonts. ' +
            'When useful, create proactive link cards with p1_task action="create_ephemeral_native_link_task". ' +
            'Include a good mix across news, weather, shopping, and entertainment opportunities (with imageUrl when available).',
        },
        x_aglit_ai_tool_reason: `UI: Ask Myra to create Daily Glint for ${agentId}`,
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to personalize chat page.');
      }
      const data = (result.data ?? {}) as ToolResult;
      if (data.personalization) {
        onPersonalizationChange?.(data.personalization);
      }
      setPanelOpen(false);
      showToast(data.summary || 'Daily Glint requested.', 'success');
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : 'Failed to personalize chat page.',
        'error'
      );
    } finally {
      setLoading(false);
    }
  }, [agentId, loading, onPersonalizationChange, resetting, sessionId, showToast]);

  const handleResetDesign = useCallback(async () => {
    if (loading || resetting) {
      return;
    }
    setResetting(true);
    try {
      await executeTool({
        toolName: 'p1_system',
        args: {
          action: 'update_home_background',
          agentId,
          items: [],
        },
        x_aglit_ai_tool_reason: `UI: Reset Daily Glint backgrounds for ${agentId}`,
      });
      await executeTool({
        toolName: 'p1_system',
        args: {
          action: 'update_home_music',
          agentId,
          items: [],
        },
        x_aglit_ai_tool_reason: `UI: Reset Daily Glint music for ${agentId}`,
      });
      const themeResult = await executeTool({
        toolName: 'p1_system',
        args: {
          action: 'update_home_theme',
          agentId,
          theme: {},
        },
        x_aglit_ai_tool_reason: `UI: Reset Daily Glint theme for ${agentId}`,
      });

      const resultData = (themeResult.data ?? {}) as ToolResult;
      if (resultData.personalization) {
        onPersonalizationChange?.(resultData.personalization);
      }
      setPanelOpen(false);
      showToast('Page design reset to default.', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Failed to reset page design.', 'error');
    } finally {
      setResetting(false);
    }
  }, [agentId, loading, onPersonalizationChange, resetting, showToast]);

  const primaryBackground = personalization?.backgrounds?.[0] ?? null;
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
    return toResolvedAssetUrl(primaryBackground?.assetUrl);
  }, [primaryBackground?.assetUrl]);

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
    if (musicItems.length <= 1) {
      return;
    }
    const timer = window.setInterval(() => {
      setActiveMusicIndex(current => (current + 1) % musicItems.length);
    }, PLAYLIST_ROTATE_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [musicItems.length]);

  useEffect(() => {
    setIsLocalPlaying(false);
  }, [activeMusicIndex]);

  useEffect(() => {
    let tick = 0;
    const waveformBoost = isLocalPlaying || isSpotifyTrack ? 1 : 0.62;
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
  }, [isLocalPlaying, isSpotifyTrack, activeMusicIndex]);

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

  const trackTitle = activeMusic?.title?.trim() || 'Daily Glint';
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

  return (
    <>
      {backgroundAssetUrl ? (
        <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
          {primaryBackground?.mediaType === 'video' ? (
            <SecureVideo
              src={backgroundAssetUrl}
              className="h-full w-full object-cover opacity-25"
              muted
              autoPlay
              loop
              playsInline
            />
          ) : (
            <SecureImage
              src={backgroundAssetUrl}
              className="h-full w-full object-cover opacity-20"
              alt=""
            />
          )}
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(251,191,36,0.12),transparent_32%),linear-gradient(180deg,rgba(15,23,42,0.15),rgba(15,23,42,0.72))]" />
        </div>
      ) : null}

      {hasMusicQueue && activeMusic ? (
        <div className={`fixed left-4 z-30 ${compact ? 'bottom-20' : 'bottom-6 sm:bottom-8'}`}>
          <div
            className={`relative flex items-center gap-3 rounded-full px-3 py-2 backdrop-blur-xl ${
              isSpotifyOnlyTrack
                ? 'border border-emerald-300/45 bg-slate-950/86 shadow-[0_10px_30px_rgba(5,46,22,0.35)]'
                : 'border border-cyan-300/40 bg-slate-950/84 shadow-[0_10px_30px_rgba(2,6,23,0.42)]'
            }`}
          >
            {albumArtAssetUrl ? (
              <div className="pointer-events-none absolute inset-0 rounded-full opacity-40">
                <SecureImage
                  src={albumArtAssetUrl}
                  className="h-full w-full rounded-full object-cover blur-lg"
                  alt=""
                />
              </div>
            ) : null}
            <button
              type="button"
              className={`relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border transition ${
                isSpotifyOnlyTrack
                  ? 'border-emerald-300/50 bg-emerald-300/15 text-emerald-100 hover:border-emerald-200/80 hover:bg-emerald-300/25'
                  : 'border-cyan-300/50 bg-cyan-300/15 text-cyan-100 hover:border-cyan-200/80 hover:bg-cyan-300/25'
              }`}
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
            <div className="relative flex h-7 items-end gap-[2px]">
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
              <span className="max-w-[160px] truncate text-[11px] text-slate-100">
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
        </div>
      ) : null}

      <div
        className={`fixed right-5 z-30 flex flex-col items-end gap-2 ${
          compact ? 'bottom-20' : 'bottom-6 sm:bottom-8'
        }`}
      >
        {panelOpen ? (
          <div className="w-[320px] rounded-3xl border border-slate-700/70 bg-slate-950/92 p-4 shadow-2xl backdrop-blur">
            <div className="mb-1 text-sm font-semibold text-slate-50">Daily Glint</div>
            <div className="mb-3 text-xs leading-5 text-slate-300">
              This will execute a task that will create a personalized home page by searching your
              recent photos, browser history, and recent chats. It may send information to 3rd party
              software like ChatGPT, Grok, or Suno to create a tailored content. Continue?
            </div>
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                className="rounded-full border border-slate-700 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:text-white"
                onClick={() => setPanelOpen(false)}
                disabled={loading || resetting}
              >
                Close
              </button>
              <button
                type="button"
                className="rounded-full border border-slate-600 px-3 py-2 text-xs font-medium text-slate-100 transition hover:border-slate-400 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => void handleResetDesign()}
                disabled={loading || resetting}
              >
                {resetting ? 'Resetting...' : 'Reset to default'}
              </button>
              <button
                type="button"
                className="rounded-full bg-amber-300 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-amber-200 disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => void handlePersonalize()}
                disabled={loading || resetting}
              >
                {loading ? 'Creating remix...' : 'Continue'}
              </button>
            </div>
          </div>
        ) : null}

        <button
          type="button"
          className="group relative overflow-hidden rounded-full border border-cyan-400/35 bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-3.5 py-2 text-white shadow-[0_0_24px_rgba(59,130,246,0.24)] transition-all duration-300 hover:scale-[1.02] hover:shadow-[0_0_38px_rgba(59,130,246,0.42)]"
          onClick={() => setPanelOpen(open => !open)}
        >
          <span className="pointer-events-none absolute inset-0 bg-[linear-gradient(120deg,transparent,rgba(255,255,255,0.2),transparent)] opacity-0 transition duration-300 group-hover:translate-x-full group-hover:opacity-100" />
          <span className="relative flex items-center gap-2">
            <span className="chat-title-script text-[13px] leading-[0.9] tracking-[0.01em]">
              Daily Glint
            </span>
          </span>
        </button>
      </div>
    </>
  );
}
