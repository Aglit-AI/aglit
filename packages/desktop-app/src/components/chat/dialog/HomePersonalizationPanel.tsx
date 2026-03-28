import { runtimeAPI } from '@/api/runtime-api';
import { AnchoredDialog, anchoredDialogTopSectionClassName } from '@/components/AnchoredDialog';
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useRendererCoolingMode } from '@/hooks/useRendererCoolingMode';
import { useToast } from '@/hooks/useToast';
import { executeTool } from '@/hooks/useToolsAPI';
import { usePageStore } from '@/stores/pageStore';
import { navigateToRemoteScopedChatSession } from '@/utils/remoteScopedNavigation';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { HomePersonalization } from '@aglit-ai/types';
import log from 'electron-log/renderer';
import { MapPin, Music4, Pause, Play, StepForward, X } from 'lucide-react';

import { SecureAudio, SecureImage, SecureVideo } from '../../shared/SecureMedia';
import { sanitizeDisplayLocationLabel } from './HomeBackgroundMetadata';
import {
  HOME_PERSONALIZATION_PLAY_MUSIC_EVENT,
  type HomePersonalizationPlayMusicDetail,
} from './homePersonalizationEvents';
import {
  type HomePersonalizationSourceDescriptor,
  HomeSourceBadge,
  HomeSourceChips,
  buildGenerationPromptLabel,
  collectBackgroundSourceDescriptors,
  collectMusicSourceDescriptors,
} from './homePersonalizationSourceDisplay';

interface HomePersonalizationPanelProps {
  agentId: string;
  sessionId?: string | null;
  compact?: boolean;
  personalizationRunning?: boolean;
  onPersonalizationChange?: (personalization: HomePersonalization | null) => void;
  personalization?: HomePersonalization | null;
  renderBackgroundMedia?: boolean;
}

const BACKGROUND_ROTATE_INTERVAL_MS = 22000;
const BACKGROUND_FADE_DURATION_MS = 1600;
const MUSIC_WAVEFORM_BASE_LEVELS = [
  0.38, 0.6, 0.82, 0.54, 0.28, 0.7, 0.44, 0.76, 0.5, 0.34, 0.68, 0.42,
];
const ENABLE_HOME_MUSIC_WAVEFORM_ANALYSER = false;

type ResolvedBackgroundLayer = {
  key: string;
  assetUrl: string;
  filePath?: string;
  mediaType: 'image' | 'video';
  prompt?: string;
  locationLabel?: string;
  specialEventLabel?: string;
  originalPhotoAssetUrl?: string;
  sources: HomePersonalizationSourceDescriptor[];
};

type ResolvedMusicTrack = {
  key: string;
  title: string;
  artist?: string;
  prompt?: string;
  audioUrl: string;
  filePath?: string;
  assetUrl?: string;
  albumArtUrl?: string;
  originalAudioUrl?: string;
  sources: HomePersonalizationSourceDescriptor[];
};

const toResolvedAssetUrl = (raw?: string | null): string | null => {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return null;
  }
  const trimmed = raw.trim();
  return resolveSessionAssetSrc([trimmed]) ?? trimmed;
};

const normalizeText = (value?: string | null): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized || undefined;
};

const BACKGROUND_STYLE_SIGNAL_PATTERN =
  /\b(anime|ghibli|cubist|picasso|graphic[- ]novel|comic|storybook|travel poster|paper[- ]cut|van[- ]gogh|watercolor|oil painting|pencil sketch|cyberpunk|neon|pixel[- ]art|cel[- ]shaded|caricature|poster|lantern|balloon|confetti|flower|flowers)\b/i;

const scoreBackgroundItem = (
  item: NonNullable<HomePersonalization['backgrounds']>[number]
): number => {
  const provider = normalizeText(item.provider)?.toLowerCase();
  const toolName = normalizeText(item.toolName)?.toLowerCase();
  const imageGenProvider = normalizeText(item.imageGenProvider);
  const prompt = normalizeText(item.prompt);

  let score = 0;
  if (item.mediaType === 'video') {
    score += 14;
  }
  if (imageGenProvider) {
    score += 12;
  }
  if (provider && provider !== 'local') {
    score += 10;
  }
  if (toolName && toolName !== 'p1_file') {
    score += 8;
  }
  if (item.source === 'generated') {
    score += 6;
  }
  if (prompt && BACKGROUND_STYLE_SIGNAL_PATTERN.test(prompt)) {
    score += 5;
  }
  if (normalizeText(item.specialEventLabel)) {
    score += 2;
  }
  if (normalizeText(item.locationLabel)) {
    score += 1;
  }
  if (
    (!provider || provider === 'local') &&
    (!toolName || toolName === 'p1_file') &&
    !imageGenProvider
  ) {
    score -= 8;
  }
  return score;
};

const buildBackgroundTitle = (background: ResolvedBackgroundLayer | null): string => {
  const directTitle =
    normalizeText(background?.specialEventLabel) ||
    normalizeText(background?.prompt)?.split(/[.!?]/)[0]?.trim();
  return directTitle || 'Background Remix';
};

const buildBackgroundRemixPrompt = (background: ResolvedBackgroundLayer | null): string => {
  const prompt = normalizeText(background?.prompt);
  const location = normalizeText(background?.locationLabel);
  const title = buildBackgroundTitle(background);

  return [
    `Launch a task to remix my current home background image.`,
    `Choose a random art style that would be ideal for this image.`,
    `Do any cleanup needed so the final image looks polished and usable as a background.`,
    `Preserve the core subject and composition unless cleanup requires small corrections.`,
    `Current image title: ${title}.`,
    prompt ? `Current background prompt: ${prompt}.` : null,
    location ? `Location/context: ${location}.` : null,
  ]
    .filter(Boolean)
    .join(' ');
};

const createSeededRng = (seedInput: string): (() => number) => {
  let seed = 0;
  for (let index = 0; index < seedInput.length; index += 1) {
    seed = (seed * 31 + seedInput.charCodeAt(index)) >>> 0;
  }
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
};

export function HomePersonalizationPanel({
  agentId,
  sessionId,
  onPersonalizationChange,
  personalization,
  renderBackgroundMedia = true,
}: HomePersonalizationPanelProps) {
  const { coolingActive } = useRendererCoolingMode(45_000);
  const [activeBackgroundIndex, setActiveBackgroundIndex] = useState(0);
  const [activeTrackIndex, setActiveTrackIndex] = useState(0);
  const [isBackgroundDetailsOpen, setIsBackgroundDetailsOpen] = useState(false);
  const [isMusicDetailsOpen, setIsMusicDetailsOpen] = useState(false);
  const [currentBackgroundLayer, setCurrentBackgroundLayer] =
    useState<ResolvedBackgroundLayer | null>(null);
  const [previousBackgroundLayer, setPreviousBackgroundLayer] =
    useState<ResolvedBackgroundLayer | null>(null);
  const [currentBackgroundVisible, setCurrentBackgroundVisible] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [pendingPlayback, setPendingPlayback] = useState(false);
  const [isAudioReady, setIsAudioReady] = useState(false);
  const [audioLoadFailed, setAudioLoadFailed] = useState(false);
  const [waveformLevels, setWaveformLevels] = useState<number[]>(MUSIC_WAVEFORM_BASE_LEVELS);
  const [isLaunchingBackgroundRemix, setIsLaunchingBackgroundRemix] = useState(false);
  const [isRemovingBackground, setIsRemovingBackground] = useState(false);
  const [isRemovingMusic, setIsRemovingMusic] = useState(false);
  const [brokenBackgroundKeys, setBrokenBackgroundKeys] = useState<Set<string>>(new Set());
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveformAudioContextRef = useRef<AudioContext | null>(null);
  const waveformAnalyserRef = useRef<AnalyserNode | null>(null);
  const waveformSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const waveformAnimationFrameRef = useRef<number | null>(null);
  const waveformAudioElementRef = useRef<HTMLAudioElement | null>(null);
  const playbackProbeTimersRef = useRef<number[]>([]);
  const resumeOnTrackChangeRef = useRef(false);
  const backgroundDetailsBoundaryRef = useRef<HTMLDivElement | null>(null);
  const musicDetailsBoundaryRef = useRef<HTMLDivElement | null>(null);
  const toast = useToast();
  const setCurrentView = usePageStore(state => state.setCurrentView);

  const resetWaveformLevels = useCallback(() => {
    setWaveformLevels(MUSIC_WAVEFORM_BASE_LEVELS);
  }, []);

  const stopWaveformAnimation = useCallback(() => {
    if (waveformAnimationFrameRef.current !== null) {
      window.cancelAnimationFrame(waveformAnimationFrameRef.current);
      waveformAnimationFrameRef.current = null;
    }
  }, []);

  const teardownWaveformAnalyser = useCallback(() => {
    stopWaveformAnimation();
    waveformSourceRef.current?.disconnect();
    waveformAnalyserRef.current?.disconnect();
    waveformSourceRef.current = null;
    waveformAnalyserRef.current = null;
    waveformAudioElementRef.current = null;
    const audioContext = waveformAudioContextRef.current;
    waveformAudioContextRef.current = null;
    if (audioContext) {
      void audioContext.close().catch(() => undefined);
    }
    resetWaveformLevels();
  }, [resetWaveformLevels, stopWaveformAnimation]);

  const resumeWaveformAudioContext = useCallback(async () => {
    const audioContext = waveformAudioContextRef.current;
    if (!audioContext || audioContext.state !== 'suspended') {
      return;
    }
    try {
      await audioContext.resume();
    } catch {
      // Ignore waveform resume failures; playback still works via the media element.
    }
  }, []);

  const startWaveformAnimation = useCallback(() => {
    const analyser = waveformAnalyserRef.current;
    if (!analyser) {
      resetWaveformLevels();
      return;
    }

    stopWaveformAnimation();
    const data = new Uint8Array(analyser.frequencyBinCount);

    const updateLevels = () => {
      const currentAnalyser = waveformAnalyserRef.current;
      if (!currentAnalyser) {
        resetWaveformLevels();
        return;
      }

      currentAnalyser.getByteFrequencyData(data);
      const nextLevels = MUSIC_WAVEFORM_BASE_LEVELS.map((baseLevel, index, levels) => {
        const start = Math.floor((index / levels.length) * data.length);
        const end = Math.max(start + 1, Math.floor(((index + 1) / levels.length) * data.length));
        let sum = 0;
        for (let binIndex = start; binIndex < end; binIndex += 1) {
          sum += data[binIndex] ?? 0;
        }
        const average = sum / Math.max(1, end - start) / 255;
        const normalizedLevel = Math.min(
          1,
          Math.max(baseLevel * 0.36, Math.pow(average, 0.82) * 1.12 + baseLevel * 0.18)
        );
        return normalizedLevel;
      });

      setWaveformLevels(previousLevels =>
        nextLevels.every((level, index) => Math.abs(level - (previousLevels[index] ?? 0)) < 0.018)
          ? previousLevels
          : nextLevels
      );

      waveformAnimationFrameRef.current = window.requestAnimationFrame(updateLevels);
    };

    waveformAnimationFrameRef.current = window.requestAnimationFrame(updateLevels);
  }, [resetWaveformLevels, stopWaveformAnimation]);

  const ensureWaveformAnalyser = useCallback(async () => {
    if (!ENABLE_HOME_MUSIC_WAVEFORM_ANALYSER) {
      return;
    }
    const audioElement = audioRef.current;
    if (!audioElement || typeof window === 'undefined') {
      return;
    }
    if (
      waveformAudioElementRef.current === audioElement &&
      waveformAudioContextRef.current &&
      waveformAnalyserRef.current &&
      waveformSourceRef.current
    ) {
      return;
    }

    teardownWaveformAnalyser();

    try {
      const audioContext = new AudioContext();
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;

      const source = audioContext.createMediaElementSource(audioElement);
      source.connect(analyser);
      analyser.connect(audioContext.destination);

      waveformAudioContextRef.current = audioContext;
      waveformAnalyserRef.current = analyser;
      waveformSourceRef.current = source;
      waveformAudioElementRef.current = audioElement;

      if (!audioElement.paused) {
        await resumeWaveformAudioContext();
        startWaveformAnimation();
      }
    } catch {
      teardownWaveformAnalyser();
    }
  }, [resumeWaveformAudioContext, startWaveformAnimation, teardownWaveformAnalyser]);

  useEffect(() => {
    setBrokenBackgroundKeys(new Set());
  }, [personalization?.updatedAt]);

  const backgroundItems = useMemo(() => {
    const candidates = personalization?.backgrounds ?? [];
    const filtered = candidates
      .filter(item => Boolean(toResolvedAssetUrl(item.assetUrl)))
      .filter(item => {
        const assetUrl = toResolvedAssetUrl(item.assetUrl);
        if (!assetUrl) {
          return false;
        }
        return !brokenBackgroundKeys.has(`${item.mediaType}:${assetUrl}`);
      })
      .sort((left, right) => scoreBackgroundItem(right) - scoreBackgroundItem(left));
    const transformed = filtered.filter(item => scoreBackgroundItem(item) >= 10);
    const preferred =
      transformed.length >= 4
        ? transformed
        : transformed.length >= 2
          ? [...transformed, ...filtered.filter(item => !transformed.includes(item)).slice(0, 2)]
          : filtered;
    if (filtered.length <= 1) {
      return filtered;
    }
    const rng = createSeededRng(
      `${personalization?.updatedAt ?? 'backgrounds'}:${preferred
        .map(item => `${item.assetUrl ?? ''}:${item.filePath ?? ''}`)
        .join('|')}`
    );
    const shuffled = [...preferred];
    for (let index = shuffled.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(rng() * (index + 1));
      [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
    }
    return shuffled;
  }, [brokenBackgroundKeys, personalization?.backgrounds, personalization?.updatedAt]);
  const activeBackground = backgroundItems[activeBackgroundIndex] ?? null;

  const backgroundAssetUrl = useMemo(
    () => toResolvedAssetUrl(activeBackground?.assetUrl),
    [activeBackground?.assetUrl]
  );
  const resolvedActiveBackground = useMemo<ResolvedBackgroundLayer | null>(() => {
    if (!backgroundAssetUrl || !activeBackground) {
      return null;
    }
    return {
      key: `${activeBackground.mediaType}:${backgroundAssetUrl}`,
      assetUrl: backgroundAssetUrl,
      filePath: activeBackground.filePath,
      mediaType: activeBackground.mediaType,
      prompt: normalizeText(activeBackground.prompt),
      locationLabel: sanitizeDisplayLocationLabel(activeBackground.locationLabel) ?? undefined,
      specialEventLabel: normalizeText(activeBackground.specialEventLabel),
      originalPhotoAssetUrl:
        toResolvedAssetUrl(
          activeBackground.originalPhotoAssetUrl || activeBackground.originalPhotoFilePath
        ) ?? undefined,
      sources: collectBackgroundSourceDescriptors(activeBackground),
    };
  }, [activeBackground, backgroundAssetUrl]);
  const musicTracks = useMemo<ResolvedMusicTrack[]>(() => {
    const candidates = personalization?.music ?? [];
    const resolved = candidates
      .map<ResolvedMusicTrack | null>((item, index) => {
        const audioUrl = toResolvedAssetUrl(
          item.assetUrl || item.filePath || item.originalAudioAssetUrl || item.originalAudioFilePath
        );
        if (!audioUrl) {
          return null;
        }
        const title =
          normalizeText(item.title) ||
          normalizeText(item.prompt) ||
          normalizeText(item.artist) ||
          `Song ${index + 1}`;
        const albumArtUrl = toResolvedAssetUrl(item.albumArtAssetUrl || item.albumArtUrl);
        return {
          key: `${title}:${audioUrl}:${index}`,
          title,
          artist: normalizeText(item.artist),
          prompt: normalizeText(item.prompt),
          audioUrl,
          filePath: normalizeText(item.filePath),
          assetUrl: normalizeText(item.assetUrl),
          ...(albumArtUrl ? { albumArtUrl } : {}),
          ...(toResolvedAssetUrl(item.originalAudioAssetUrl || item.originalAudioFilePath)
            ? {
                originalAudioUrl:
                  toResolvedAssetUrl(item.originalAudioAssetUrl || item.originalAudioFilePath) ??
                  undefined,
              }
            : {}),
          sources: collectMusicSourceDescriptors(item),
        };
      })
      .filter((item): item is ResolvedMusicTrack => item !== null);
    return resolved;
  }, [personalization?.music]);
  const activeTrack = musicTracks[activeTrackIndex] ?? null;
  const logMusicPlaybackDebug = useCallback(
    (event: string, details?: Record<string, unknown>) => {
      const audio = audioRef.current;
      log.info('[HomePersonalizationMusic]', event, {
        activeTrackTitle: activeTrack?.title,
        activeTrackAudioUrl: activeTrack?.audioUrl,
        audioCurrentSrc: audio?.currentSrc,
        audioPaused: audio?.paused,
        audioMuted: audio?.muted,
        audioVolume: audio?.volume,
        audioReadyState: audio?.readyState,
        audioNetworkState: audio?.networkState,
        audioCurrentTime: audio?.currentTime,
        audioDuration: audio?.duration,
        audioErrorCode: audio?.error?.code,
        ...details,
      });
    },
    [activeTrack?.audioUrl, activeTrack?.title]
  );
  const clearPlaybackProbeTimers = useCallback(() => {
    for (const timer of playbackProbeTimersRef.current) {
      window.clearTimeout(timer);
    }
    playbackProbeTimersRef.current = [];
  }, []);
  const schedulePlaybackProbes = useCallback(() => {
    clearPlaybackProbeTimers();
    const delaysMs = [800, 2200];
    playbackProbeTimersRef.current = delaysMs.map(delayMs =>
      window.setTimeout(() => {
        logMusicPlaybackDebug('playback_probe', { delayMs });
      }, delayMs)
    );
  }, [clearPlaybackProbeTimers, logMusicPlaybackDebug]);

  const markBackgroundBroken = (layer: ResolvedBackgroundLayer | null) => {
    if (!layer) {
      return;
    }
    setBrokenBackgroundKeys(current => {
      if (current.has(layer.key)) {
        return current;
      }
      const next = new Set(current);
      next.add(layer.key);
      return next;
    });
  };

  const resolveBackgroundFallbackImage = (
    layer: ResolvedBackgroundLayer | null
  ): string | undefined => {
    if (!layer) {
      return undefined;
    }
    if (layer.originalPhotoAssetUrl) {
      return layer.originalPhotoAssetUrl;
    }
    return layer.mediaType === 'image' ? layer.assetUrl : undefined;
  };

  useEffect(() => {
    if (backgroundItems.length === 0) {
      setActiveBackgroundIndex(0);
      return;
    }
    setActiveBackgroundIndex(current => (current < backgroundItems.length ? current : 0));
  }, [backgroundItems.length]);

  useEffect(() => {
    if (musicTracks.length === 0) {
      setActiveTrackIndex(0);
      setIsPlaying(false);
      setPendingPlayback(false);
      audioRef.current?.pause();
      return;
    }
    setActiveTrackIndex(current => (current < musicTracks.length ? current : 0));
  }, [musicTracks.length]);

  useEffect(() => {
    if (backgroundItems.length <= 1 || coolingActive) {
      return;
    }
    const timer = window.setInterval(() => {
      setActiveBackgroundIndex(current => (current + 1) % backgroundItems.length);
    }, BACKGROUND_ROTATE_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [backgroundItems.length, coolingActive]);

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
    audioRef.current?.pause();
    setIsPlaying(false);
    setPendingPlayback(resumeOnTrackChangeRef.current);
    resumeOnTrackChangeRef.current = false;
    setIsAudioReady(false);
    setAudioLoadFailed(false);
    resetWaveformLevels();
  }, [activeTrack?.key]);

  useEffect(() => {
    void ensureWaveformAnalyser();
  }, [activeTrack?.key, ensureWaveformAnalyser]);

  useEffect(() => {
    if (audioLoadFailed || !isPlaying) {
      stopWaveformAnimation();
      resetWaveformLevels();
      return;
    }
    void resumeWaveformAudioContext();
    startWaveformAnimation();
    return () => {
      stopWaveformAnimation();
    };
  }, [
    audioLoadFailed,
    isPlaying,
    resetWaveformLevels,
    resumeWaveformAudioContext,
    startWaveformAnimation,
    stopWaveformAnimation,
  ]);

  useEffect(() => {
    return () => {
      clearPlaybackProbeTimers();
      teardownWaveformAnalyser();
    };
  }, [clearPlaybackProbeTimers, teardownWaveformAnalyser]);

  useEffect(() => {
    if (!pendingPlayback || !isAudioReady || audioLoadFailed) {
      return;
    }
    const audio = audioRef.current;
    if (!audio) {
      return;
    }
    void audio.play().then(
      () => {
        setPendingPlayback(false);
        setIsPlaying(true);
      },
      () => {
        setIsPlaying(false);
      }
    );
  }, [audioLoadFailed, isAudioReady, pendingPlayback, activeTrack?.audioUrl]);

  useEffect(() => {
    if (!isBackgroundDetailsOpen) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const boundary = backgroundDetailsBoundaryRef.current;
      if (!boundary || boundary.contains(event.target as Node)) {
        return;
      }
      setIsBackgroundDetailsOpen(false);
    };

    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [isBackgroundDetailsOpen]);

  useEffect(() => {
    if (!isMusicDetailsOpen) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const boundary = musicDetailsBoundaryRef.current;
      if (!boundary || boundary.contains(event.target as Node)) {
        return;
      }
      setIsMusicDetailsOpen(false);
    };

    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [isMusicDetailsOpen]);

  useEffect(() => {
    const handlePlayMusicRequest = (event: Event) => {
      const customEvent = event as CustomEvent<HomePersonalizationPlayMusicDetail>;
      const requestedAudioUrl = normalizeText(customEvent.detail?.audioUrl);
      logMusicPlaybackDebug('play_event_received', {
        requestedAudioUrl,
        requestedTitle: normalizeText(customEvent.detail?.title),
      });
      if (!requestedAudioUrl || musicTracks.length === 0) {
        return;
      }

      const nextIndex = musicTracks.findIndex(track => track.audioUrl === requestedAudioUrl);
      if (nextIndex < 0) {
        logMusicPlaybackDebug('play_event_track_not_found', {
          requestedAudioUrl,
          availableTrackUrls: musicTracks.map(track => track.audioUrl),
        });
        return;
      }

      customEvent.preventDefault();
      logMusicPlaybackDebug('play_event_track_matched', { nextIndex });
      setAudioLoadFailed(false);
      setIsMusicDetailsOpen(false);

      if (nextIndex === activeTrackIndex) {
        setPendingPlayback(true);
        if (!isAudioReady) {
          logMusicPlaybackDebug('play_event_waiting_for_audio_ready');
          audioRef.current?.load();
          return;
        }
        void audioRef.current?.play().then(
          () => {
            logMusicPlaybackDebug('play_event_play_resolved');
            setPendingPlayback(false);
            setIsPlaying(true);
          },
          error => {
            logMusicPlaybackDebug('play_event_play_rejected', {
              error: error instanceof Error ? error.message : String(error),
            });
            setIsPlaying(false);
          }
        );
        return;
      }

      resumeOnTrackChangeRef.current = true;
      setPendingPlayback(false);
      setIsPlaying(false);
      audioRef.current?.pause();
      setActiveTrackIndex(nextIndex);
    };

    window.addEventListener(HOME_PERSONALIZATION_PLAY_MUSIC_EVENT, handlePlayMusicRequest);
    return () => {
      window.removeEventListener(HOME_PERSONALIZATION_PLAY_MUSIC_EVENT, handlePlayMusicRequest);
    };
  }, [activeTrackIndex, isAudioReady, logMusicPlaybackDebug, musicTracks]);

  if ((!renderBackgroundMedia || !currentBackgroundLayer) && !activeTrack) {
    return null;
  }

  const visibleBackgroundLayer =
    !currentBackgroundVisible && previousBackgroundLayer
      ? previousBackgroundLayer
      : currentBackgroundLayer;
  const detailsBackgroundLayer = visibleBackgroundLayer ?? resolvedActiveBackground;
  const captionPrompt = visibleBackgroundLayer?.prompt;
  const primaryBackgroundSource =
    visibleBackgroundLayer?.sources[0] ?? detailsBackgroundLayer?.sources[0] ?? null;
  const hasCaption = Boolean(captionPrompt || primaryBackgroundSource);
  const showBackgroundCaption = renderBackgroundMedia && hasCaption;
  const hasBackgroundDetails = Boolean(
    detailsBackgroundLayer?.prompt ||
    detailsBackgroundLayer?.originalPhotoAssetUrl ||
    detailsBackgroundLayer?.locationLabel ||
    detailsBackgroundLayer?.specialEventLabel ||
    (detailsBackgroundLayer?.sources.length ?? 0) > 0
  );
  const dynamicWaveformHeights = waveformLevels.map(level => Math.round(7 + level * 12));

  const handleTogglePlayback = async () => {
    const audio = audioRef.current;
    logMusicPlaybackDebug('toggle_playback_clicked');
    if (!audio) {
      setPendingPlayback(true);
      return;
    }
    if (audioLoadFailed) {
      return;
    }
    if (audio.paused) {
      try {
        setPendingPlayback(false);
        setAudioLoadFailed(false);
        audio.muted = false;
        audio.volume = 1;
        await audio.play();
        logMusicPlaybackDebug('toggle_playback_play_resolved');
        setIsPlaying(true);
      } catch (error) {
        logMusicPlaybackDebug('toggle_playback_play_rejected', {
          error: error instanceof Error ? error.message : String(error),
        });
        setPendingPlayback(true);
        setIsPlaying(false);
      }
      return;
    }
    setPendingPlayback(false);
    audio.pause();
    setIsPlaying(false);
  };

  const handleNextTrack = async () => {
    if (musicTracks.length <= 1) {
      return;
    }
    const shouldResume = isPlaying;
    audioRef.current?.pause();
    setIsPlaying(false);
    setPendingPlayback(false);
    resumeOnTrackChangeRef.current = shouldResume;
    setActiveTrackIndex(current => (current + 1) % musicTracks.length);
  };

  const handleTrackEnded = () => {
    clearPlaybackProbeTimers();
    if (musicTracks.length > 1) {
      resumeOnTrackChangeRef.current = true;
      setIsPlaying(false);
      setPendingPlayback(false);
      setActiveTrackIndex(current => (current + 1) % musicTracks.length);
      return;
    }
    setIsPlaying(false);
    setPendingPlayback(false);
  };

  const handleBackgroundRemix = async () => {
    const remixPrompt = buildBackgroundRemixPrompt(detailsBackgroundLayer);
    setIsLaunchingBackgroundRemix(true);
    try {
      let targetSessionId = normalizeText(sessionId) ?? undefined;
      if (!targetSessionId) {
        const initResult = await runtimeAPI.initSession({
          agentId,
          userInitiated: true,
        });
        targetSessionId = initResult.sessionId;
      }
      if (!targetSessionId) {
        throw new Error('Failed to create a remix session');
      }

      const sendResult = await runtimeAPI.sendMessage(remixPrompt, agentId, targetSessionId);
      if (!sendResult?.success) {
        throw new Error(sendResult?.error || 'Failed to send remix request');
      }

      setIsBackgroundDetailsOpen(false);
      setCurrentView('chat');
      navigateToRemoteScopedChatSession(targetSessionId, { mode: 'text' });
      toast.success('Started background remix.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to start background remix.');
    } finally {
      setIsLaunchingBackgroundRemix(false);
    }
  };

  const handleRemoveBackground = async () => {
    if (!detailsBackgroundLayer) {
      return;
    }
    setIsRemovingBackground(true);
    try {
      const removeArgs = detailsBackgroundLayer.filePath
        ? {
            action: 'remove_home_background' as const,
            agentId,
            filePath: detailsBackgroundLayer.filePath,
          }
        : detailsBackgroundLayer.assetUrl
          ? {
              action: 'remove_home_background' as const,
              agentId,
              assetUrl: detailsBackgroundLayer.assetUrl,
            }
          : null;
      if (!removeArgs) {
        throw new Error('Selected background is missing filePath/assetUrl.');
      }
      const result = await executeTool({
        toolName: 'p1_system',
        args: removeArgs,
        x_aglit_ai_tool_reason: 'UI: Remove saved home background personalization item',
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to remove background.');
      }
      const nextPersonalization =
        (result.data as { personalization?: HomePersonalization } | undefined)?.personalization ??
        null;
      onPersonalizationChange?.(nextPersonalization);
      setIsBackgroundDetailsOpen(false);
      toast.success('Removed background.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to remove background.');
    } finally {
      setIsRemovingBackground(false);
    }
  };

  const handleRemoveMusic = async () => {
    if (!activeTrack) {
      return;
    }
    setIsRemovingMusic(true);
    try {
      const removeArgs = activeTrack.filePath
        ? {
            action: 'remove_home_music' as const,
            agentId,
            filePath: activeTrack.filePath,
          }
        : activeTrack.assetUrl
          ? {
              action: 'remove_home_music' as const,
              agentId,
              assetUrl: activeTrack.assetUrl,
            }
          : null;
      if (!removeArgs) {
        throw new Error('Selected music item is missing filePath/assetUrl.');
      }
      const result = await executeTool({
        toolName: 'p1_system',
        args: removeArgs,
        x_aglit_ai_tool_reason: 'UI: Remove saved home music personalization item',
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to remove music.');
      }
      const nextPersonalization =
        (result.data as { personalization?: HomePersonalization } | undefined)?.personalization ??
        null;
      onPersonalizationChange?.(nextPersonalization);
      setIsMusicDetailsOpen(false);
      toast.success('Removed song.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to remove song.');
    } finally {
      setIsRemovingMusic(false);
    }
  };

  return (
    <Fragment>
      {renderBackgroundMedia ? (
        <div className="fixed inset-0 overflow-hidden pointer-events-none">
          {previousBackgroundLayer ? (
            <div
              className="pointer-events-none absolute inset-0 ease-out"
              style={{
                opacity: currentBackgroundVisible ? 0 : 1,
                transitionDuration: `${BACKGROUND_FADE_DURATION_MS}ms`,
                transform: currentBackgroundVisible ? 'scale(1.012)' : 'scale(1)',
                transitionProperty: 'opacity, transform',
              }}
            >
              {previousBackgroundLayer.mediaType === 'video' && !coolingActive ? (
                <SecureVideo
                  src={previousBackgroundLayer.assetUrl}
                  className="h-full w-full object-cover opacity-38"
                  muted
                  autoPlay
                  loop
                  playsInline
                  preload="metadata"
                  onError={() => markBackgroundBroken(previousBackgroundLayer)}
                />
              ) : resolveBackgroundFallbackImage(previousBackgroundLayer) ? (
                <SecureImage
                  src={resolveBackgroundFallbackImage(previousBackgroundLayer)!}
                  className="h-full w-full object-cover opacity-34"
                  alt=""
                  onError={() => markBackgroundBroken(previousBackgroundLayer)}
                />
              ) : (
                <div className="h-full w-full bg-slate-950/70" />
              )}
            </div>
          ) : null}
          {currentBackgroundLayer ? (
            <div
              className="pointer-events-none absolute inset-0 ease-out"
              style={{
                opacity: currentBackgroundVisible ? 1 : 0,
                transitionDuration: `${BACKGROUND_FADE_DURATION_MS}ms`,
                transform: currentBackgroundVisible ? 'scale(1)' : 'scale(1.015)',
                transitionProperty: 'opacity, transform',
              }}
            >
              {currentBackgroundLayer.mediaType === 'video' && !coolingActive ? (
                <SecureVideo
                  src={currentBackgroundLayer.assetUrl}
                  className="h-full w-full object-cover opacity-48"
                  muted
                  autoPlay
                  loop
                  playsInline
                  preload="metadata"
                  onError={() => markBackgroundBroken(currentBackgroundLayer)}
                />
              ) : resolveBackgroundFallbackImage(currentBackgroundLayer) ? (
                <SecureImage
                  src={resolveBackgroundFallbackImage(currentBackgroundLayer)!}
                  className="h-full w-full object-cover opacity-42"
                  alt=""
                  onError={() => markBackgroundBroken(currentBackgroundLayer)}
                />
              ) : (
                <div className="h-full w-full bg-slate-950/78" />
              )}
            </div>
          ) : null}
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(251,191,36,0.1),transparent_34%),linear-gradient(180deg,rgba(15,23,42,0.08),rgba(15,23,42,0.56))]" />
        </div>
      ) : null}
      <div className="pointer-events-none fixed inset-0 z-20 overflow-hidden">
        {showBackgroundCaption ? (
          <div className="pointer-events-auto absolute bottom-5 left-5 z-30 w-[min(38rem,calc(100vw-2.75rem))] pr-4 sm:bottom-6 sm:left-6">
            <div ref={backgroundDetailsBoundaryRef} className="relative max-w-full">
              {hasBackgroundDetails && isBackgroundDetailsOpen ? (
                <div className="absolute bottom-full left-0 z-40 mb-2">
                  <AnchoredDialog
                    isOpen={true}
                    onClose={() => setIsBackgroundDetailsOpen(false)}
                    title=""
                    widthClassName="w-[320px]"
                    className="relative z-40"
                    compact
                    hideHeader
                    bodyClassName={`${anchoredDialogTopSectionClassName} px-3 py-3`}
                    secondaryAction={{
                      label: isRemovingBackground ? 'Removing...' : 'Remove',
                      onClick: () => void handleRemoveBackground(),
                      disabled: isRemovingBackground,
                    }}
                    primaryAction={{
                      label: isLaunchingBackgroundRemix ? 'Starting...' : 'Remix',
                      onClick: () => void handleBackgroundRemix(),
                      disabled: isLaunchingBackgroundRemix || isRemovingBackground,
                    }}
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="dashboard-title text-sm font-semibold text-white">
                            {buildBackgroundTitle(detailsBackgroundLayer)}
                          </div>
                          {detailsBackgroundLayer?.locationLabel ? (
                            <div className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-slate-300">
                              <MapPin className="h-3.5 w-3.5 text-sky-300/90" />
                              <span>{detailsBackgroundLayer.locationLabel}</span>
                            </div>
                          ) : null}
                          <HomeSourceChips
                            sources={detailsBackgroundLayer?.sources}
                            className="mt-2"
                          />
                        </div>
                        <button
                          type="button"
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-slate-700/80 bg-slate-900/85 text-slate-300 transition hover:border-slate-500 hover:text-white"
                          onClick={() => setIsBackgroundDetailsOpen(false)}
                          aria-label="Close dialog"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                      {detailsBackgroundLayer?.originalPhotoAssetUrl ? (
                        <div className="overflow-hidden rounded-[16px] border border-slate-800/85 bg-slate-950/65">
                          <SecureImage
                            src={detailsBackgroundLayer.originalPhotoAssetUrl}
                            className="h-36 w-full object-contain bg-slate-950/35"
                            alt="Original photo"
                            onError={event => {
                              event.currentTarget.style.display = 'none';
                            }}
                          />
                        </div>
                      ) : null}
                      {detailsBackgroundLayer?.prompt ? (
                        <div>
                          <div className="text-[10px] font-medium uppercase tracking-[0.14em] text-sky-300/90">
                            {buildGenerationPromptLabel(detailsBackgroundLayer?.sources[0] ?? null)}
                          </div>
                          <p className="mt-1.5 text-[12px] leading-5 text-slate-200">
                            {detailsBackgroundLayer.prompt}
                          </p>
                        </div>
                      ) : null}
                    </div>
                  </AnchoredDialog>
                </div>
              ) : null}
              <button
                type="button"
                className="group flex w-full max-w-full items-start gap-2 text-left"
                onClick={() => {
                  if (hasBackgroundDetails) {
                    setIsBackgroundDetailsOpen(open => !open);
                  }
                }}
              >
                <HomeSourceBadge
                  source={primaryBackgroundSource}
                  showLabel={false}
                  className="mt-[1px] shrink-0 text-white/78"
                />
                {captionPrompt ? (
                  <span className="min-w-0 flex-1 line-clamp-3 text-[clamp(10px,0.9vw,12px)] font-normal italic leading-[1.65] text-white/88 underline decoration-white/25 underline-offset-4 transition group-hover:text-white [text-shadow:0_8px_26px_rgba(2,6,23,0.82)]">
                    {captionPrompt}
                  </span>
                ) : null}
              </button>
            </div>
          </div>
        ) : null}
        {activeTrack ? (
          <div className="pointer-events-auto absolute bottom-4 right-4 z-40 sm:bottom-6 sm:right-6">
            <div className="pointer-events-auto transition-transform duration-200">
              <div ref={musicDetailsBoundaryRef} className="relative">
                {isMusicDetailsOpen ? (
                  <div className="absolute bottom-full right-0 mb-2">
                    <AnchoredDialog
                      isOpen={true}
                      onClose={() => setIsMusicDetailsOpen(false)}
                      title=""
                      widthClassName="w-[340px]"
                      compact
                      hideHeader
                      bodyClassName={`${anchoredDialogTopSectionClassName} px-3 py-3`}
                      secondaryAction={{
                        label: isRemovingMusic ? 'Removing...' : 'Remove',
                        onClick: () => void handleRemoveMusic(),
                        disabled: isRemovingMusic,
                      }}
                    >
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-white">
                              {activeTrack.title}
                            </div>
                            {activeTrack.artist ? (
                              <div className="mt-1 text-[11px] text-slate-300">
                                {activeTrack.artist}
                              </div>
                            ) : null}
                            <HomeSourceChips sources={activeTrack.sources} className="mt-2" />
                          </div>
                          <button
                            type="button"
                            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-slate-700/80 bg-slate-900/85 text-slate-300 transition hover:border-slate-500 hover:text-white"
                            onClick={() => setIsMusicDetailsOpen(false)}
                            aria-label="Close dialog"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                        {activeTrack.albumArtUrl ? (
                          <div className="overflow-hidden rounded-[18px] border border-slate-800/85 bg-slate-950/65">
                            <SecureImage
                              src={activeTrack.albumArtUrl}
                              className="h-32 w-full object-cover"
                              alt={activeTrack.title}
                            />
                          </div>
                        ) : null}
                        {activeTrack.prompt ? (
                          <div>
                            <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-sky-300/90">
                              {buildGenerationPromptLabel(activeTrack.sources[0] ?? null)}
                            </div>
                            <p className="mt-2 text-[12px] leading-5 text-slate-200">
                              {activeTrack.prompt}
                            </p>
                          </div>
                        ) : null}
                        {activeTrack.originalAudioUrl ? (
                          <div>
                            <div className="text-[11px] font-medium uppercase tracking-[0.16em] text-sky-300/90">
                              Original audio clip
                            </div>
                            <SecureAudio
                              src={activeTrack.originalAudioUrl}
                              controls
                              preload="metadata"
                              className="mt-3 w-full"
                            />
                          </div>
                        ) : null}
                      </div>
                    </AnchoredDialog>
                  </div>
                ) : null}
                <div className="relative flex min-w-[248px] max-w-[312px] items-center gap-3 rounded-[20px] border border-white/10 bg-[linear-gradient(135deg,rgba(15,23,42,0.28),rgba(15,23,42,0.18))] px-3 py-2.5 shadow-[0_18px_38px_-24px_rgba(2,6,23,0.88),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-[18px]">
                  <>
                    <div className="inline-flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[12px] border border-white/10 bg-slate-950/28">
                      {activeTrack.albumArtUrl ? (
                        <SecureImage
                          src={activeTrack.albumArtUrl}
                          alt={activeTrack.title}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center bg-[radial-gradient(circle_at_top_left,rgba(125,211,252,0.35),transparent_40%),linear-gradient(135deg,rgba(15,23,42,0.75),rgba(30,41,59,0.42))]">
                          {activeTrack.sources[0]?.iconSrc ? (
                            <img
                              src={activeTrack.sources[0].iconSrc}
                              alt=""
                              className={`h-4 w-4 object-contain ${
                                activeTrack.sources[0].needsSolidIconBackground
                                  ? 'rounded-[5px] border border-white/24 bg-white p-[1px]'
                                  : ''
                              }`}
                            />
                          ) : (
                            <Music4 className="h-4 w-4 text-white/88" />
                          )}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/10 bg-slate-950/28 text-white/82 transition hover:bg-slate-950/40 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                      onClick={() => void handleTogglePlayback()}
                      disabled={audioLoadFailed}
                      aria-label={
                        isPlaying ? `Pause ${activeTrack.title}` : `Play ${activeTrack.title}`
                      }
                    >
                      {isPlaying ? (
                        <Pause className="h-3.5 w-3.5" />
                      ) : (
                        <Play className="ml-[1px] h-3.5 w-3.5" />
                      )}
                    </button>
                    {musicTracks.length > 1 ? (
                      <button
                        type="button"
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/10 bg-slate-950/24 text-white/62 transition hover:bg-slate-950/36 hover:text-white/88"
                        onClick={() => void handleNextTrack()}
                        aria-label="Next generated song"
                      >
                        <StepForward className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left"
                      onClick={() => setIsMusicDetailsOpen(open => !open)}
                    >
                      <div className="flex items-center gap-1.5">
                        <HomeSourceBadge
                          source={activeTrack.sources[0] ?? null}
                          showLabel={false}
                          className="shrink-0"
                        />
                        <div className="truncate text-[11px] font-semibold text-white/92 underline decoration-white/20 underline-offset-4">
                          {activeTrack.title}
                        </div>
                      </div>
                      <div
                        className="mt-1.5 flex h-[16px] items-end gap-[3px]"
                        aria-label={activeTrack.title}
                      >
                        {MUSIC_WAVEFORM_BASE_LEVELS.map((baseLevel, index) => (
                          <span
                            key={`${activeTrack.key}-wave-${index}`}
                            className="w-[3px] rounded-full bg-gradient-to-t from-sky-950/65 via-sky-300/80 to-white/92 transition-[height,opacity] duration-150 ease-out"
                            style={{
                              height: `${dynamicWaveformHeights[index] ?? Math.round(7 + baseLevel * 12)}px`,
                              opacity: audioLoadFailed
                                ? 0.2
                                : pendingPlayback
                                  ? 0.45
                                  : 0.62 + baseLevel * 0.28,
                              animationDelay: `${index * 55}ms`,
                            }}
                          />
                        ))}
                      </div>
                    </button>
                  </>
                  <SecureAudio
                    ref={audioRef}
                    src={activeTrack.audioUrl}
                    preload="auto"
                    className="pointer-events-none absolute h-0 w-0 opacity-0"
                    onEnded={handleTrackEnded}
                    onPause={() => {
                      clearPlaybackProbeTimers();
                      logMusicPlaybackDebug('audio_on_pause');
                      setIsPlaying(false);
                      stopWaveformAnimation();
                      resetWaveformLevels();
                    }}
                    onPlay={() => {
                      logMusicPlaybackDebug('audio_on_play');
                      schedulePlaybackProbes();
                      setIsPlaying(true);
                      void ensureWaveformAnalyser().then(() => resumeWaveformAudioContext());
                    }}
                    onLoadedData={() => {
                      logMusicPlaybackDebug('audio_on_loaded_data');
                      setIsAudioReady(true);
                      setAudioLoadFailed(false);
                    }}
                    onLoadedMetadata={() => {
                      logMusicPlaybackDebug('audio_on_loaded_metadata');
                      setIsAudioReady(true);
                      setAudioLoadFailed(false);
                    }}
                    onCanPlay={() => {
                      logMusicPlaybackDebug('audio_on_can_play', { pendingPlayback });
                      setIsAudioReady(true);
                      setAudioLoadFailed(false);
                      if (!pendingPlayback) {
                        return;
                      }
                      void audioRef.current?.play().then(
                        () => {
                          logMusicPlaybackDebug('audio_on_can_play_autoplay_resolved');
                          setPendingPlayback(false);
                          setIsPlaying(true);
                        },
                        error => {
                          logMusicPlaybackDebug('audio_on_can_play_autoplay_rejected', {
                            error: error instanceof Error ? error.message : String(error),
                          });
                          setIsPlaying(false);
                        }
                      );
                    }}
                    onError={() => {
                      clearPlaybackProbeTimers();
                      logMusicPlaybackDebug('audio_on_error');
                      setAudioLoadFailed(true);
                      setIsAudioReady(false);
                      setPendingPlayback(false);
                      setIsPlaying(false);
                      stopWaveformAnimation();
                      resetWaveformLevels();
                    }}
                  />
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </Fragment>
  );
}
