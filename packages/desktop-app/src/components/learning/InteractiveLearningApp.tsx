import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent as ReactMouseEvent } from 'react';

type LearningFrame = {
  timestamp: number;
  transcript: string;
  audioPath: string;
  speakers?: Array<{ speaker: string; text: string; start: number; end: number }>;
  source?: string;
  staleAgeMs?: number;
  audioDurationMs?: number;
};

const TAG_OPTIONS = [
  { id: 'wake_word_used', label: 'Wake Word Used' },
  { id: 'one_shot_intent', label: 'One-Shot Intent' },
  { id: 'utterance_misheard', label: 'Utterance Misheard' },
  { id: 'phrase_cut_off', label: 'Phrase Cut Off' },
  { id: 'noisy_ignore', label: 'Noisy / Ignore' },
];

const REFRESH_INTERVAL_MS = 1000;
const PAGE_SIZE = 10;

export function InteractiveLearningApp() {
  const dragStyle = useMemo(() => ({ WebkitAppRegion: 'drag' }) as CSSProperties, []);
  const noDragStyle = useMemo(() => ({ WebkitAppRegion: 'no-drag' }) as CSSProperties, []);
  const [frames, setFrames] = useState<LearningFrame[]>([]);
  const [selectedFrame, setSelectedFrame] = useState<LearningFrame | null>(null);
  const [selectionMode, setSelectionMode] = useState<'live' | 'range'>('live');
  const [audioSrc, setAudioSrc] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [pageIndex] = useState<number>(-1);
  const [, setTotalFrames] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const saveTimeoutRef = useRef<number | null>(null);
  const framesScrollRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const fetchFrames = useCallback(async () => {
    const invoke = window.electronAPI?.invoke;
    if (!invoke) return;
    const isLivePage = pageIndex < 0;
    const offset = Math.max(0, pageIndex) * PAGE_SIZE;
    const response = await invoke('interactive-learning:list-frames', {
      limit: PAGE_SIZE,
      offset,
      tail: isLivePage,
    });
    if (response?.frames && Array.isArray(response.frames)) {
      setFrames(response.frames);
      setTotalFrames(typeof response.total === 'number' ? response.total : 0);
      if (selectionMode === 'live' && response.frames.length > 0) {
        setSelectedFrame(response.frames[response.frames.length - 1]);
      }
    }
  }, [pageIndex, selectionMode]);

  const loadAudio = useCallback(async (audioPath: string) => {
    const invoke = window.electronAPI?.invoke;
    if (!invoke) return;
    const response = await invoke('interactive-learning:get-audio', {
      audioPath,
    });
    if (response?.success && response.data) {
      setAudioSrc(`data:audio/wav;base64,${response.data}`);
    } else {
      setAudioSrc(null);
    }
  }, []);

  useEffect(() => {
    void fetchFrames();
    const interval = window.setInterval(() => {
      void fetchFrames();
    }, REFRESH_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [fetchFrames]);

  useEffect(() => {
    if (!selectedFrame) return;
    void loadAudio(selectedFrame.audioPath);
  }, [selectedFrame, loadAudio]);

  const latestFrame = frames[frames.length - 1] ?? null;
  const selectionRange = useMemo(() => {
    if (!selectedFrame || !latestFrame) return null;
    const start = selectionMode === 'range' ? selectedFrame.timestamp : latestFrame.timestamp;
    const end = latestFrame.timestamp;
    return {
      mode: selectionMode,
      rangeStart: Math.min(start, end),
      rangeEnd: Math.max(start, end),
    };
  }, [latestFrame, selectedFrame, selectionMode]);

  const saveAnnotation = useCallback(
    async (payload: { tagId?: string; expected?: string }) => {
      if (!selectedFrame || !latestFrame || !selectionRange) return;
      const invoke = window.electronAPI?.invoke;
      if (!invoke) return;
      const response = await invoke('interactive-learning:save-annotation', {
        timestamp: Date.now(),
        transcript: selectedFrame.transcript,
        tags: payload.tagId ? [payload.tagId] : [],
        expectedText: payload.expected ?? '',
        rangeStart: selectionRange.rangeStart,
        rangeEnd: selectionRange.rangeEnd,
        mode: selectionRange.mode,
      });
      setStatus(response?.success ? 'Saved' : response?.error ?? 'Failed to save');
      window.setTimeout(() => setStatus(null), 1500);
    },
    [latestFrame, selectedFrame, selectionRange]
  );

  const handleTagClick = async (tagId: string) => {
    if (tagId === 'utterance_misheard') {
      const expected = window.prompt(
        'What should it have said?',
        selectedFrame?.transcript ?? ''
      );
      if (!expected || !expected.trim()) {
        return;
      }
      await saveAnnotation({ tagId, expected });
      return;
    }
    await saveAnnotation({ tagId });
  };

  const handleSelectFrame = (frame: LearningFrame) => {
    const isLatest = latestFrame?.audioPath === frame.audioPath;
    setSelectionMode(isLatest ? 'live' : 'range');
    setSelectedFrame(frame);
  };

  useEffect(() => {
    return () => {
      if (saveTimeoutRef.current) {
        window.clearTimeout(saveTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (selectionMode !== 'live' || !autoScroll) return;
    const container = framesScrollRef.current;
    if (!container) return;
    container.scrollLeft = container.scrollWidth;
  }, [autoScroll, frames, selectionMode]);

  const handleFramesScroll = () => {
    const container = framesScrollRef.current;
    if (!container) return;
    const maxScrollLeft = container.scrollWidth - container.clientWidth;
    const atEnd = Math.abs(maxScrollLeft - container.scrollLeft) <= 2;
    setAutoScroll(atEnd);
  };

  const formatTimeWithMs = (ts: number) => {
    const d = new Date(ts);
    return `${d.toLocaleTimeString()}.${String(d.getMilliseconds()).padStart(3, '0')}`;
  };

  const rangeLabel = selectionRange
    ? selectionMode === 'live'
      ? formatTimeWithMs(selectionRange.rangeEnd)
      : `${formatTimeWithMs(selectionRange.rangeStart)} → ${formatTimeWithMs(selectionRange.rangeEnd)}`
    : 'Waiting for audio…';

  // Format: "1.2s audio, 150ms stale" or just stale if no duration
  const timingLabel = useMemo(() => {
    if (!selectedFrame) return null;
    const parts: string[] = [];
    if (selectedFrame.audioDurationMs !== undefined) {
      parts.push(`${(selectedFrame.audioDurationMs / 1000).toFixed(1)}s`);
    }
    if (selectedFrame.staleAgeMs !== undefined) {
      parts.push(`+${selectedFrame.staleAgeMs}ms`);
    }
    return parts.length > 0 ? parts.join(' ') : null;
  }, [selectedFrame]);

  const diarizedSegments = useMemo(() => {
    if (!selectedFrame?.speakers || selectedFrame.speakers.length === 0) {
      return null;
    }
    const speakerIndex = new Map<string, number>();
    let nextIndex = 1;
    return selectedFrame.speakers
      .map(segment => {
        const key = segment.speaker || 'SPEAKER_00';
        if (!speakerIndex.has(key)) {
          speakerIndex.set(key, nextIndex);
          nextIndex += 1;
        }
        const label = `User ${speakerIndex.get(key)}`;
        const text = segment.text?.trim() ?? '';
        return { label, text };
      })
      .filter(segment => segment.text.length > 0);
  }, [selectedFrame]);

  const handlePlayPause = (e: ReactMouseEvent) => {
    e.stopPropagation();
    const audio = audioRef.current;
    if (!audio || !audioSrc) return;
    if (isPlaying) {
      audio.pause();
    } else {
      audio.currentTime = 0;
      void audio.play();
    }
  };

  // Sync audio element when audioSrc changes
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const handlePlay = () => setIsPlaying(true);
    const handlePause = () => setIsPlaying(false);
    const handleEnded = () => setIsPlaying(false);

    audio.addEventListener('play', handlePlay);
    audio.addEventListener('pause', handlePause);
    audio.addEventListener('ended', handleEnded);

    return () => {
      audio.removeEventListener('play', handlePlay);
      audio.removeEventListener('pause', handlePause);
      audio.removeEventListener('ended', handleEnded);
    };
  }, []);

  return (
    <div className="h-full w-full bg-slate-950 text-slate-100">
      <div className="flex h-full flex-col">
        <header
          className="border-b border-slate-800/70 bg-gradient-to-r from-slate-950 via-slate-900/90 to-slate-950 px-3 py-1.5"
          style={dragStyle}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-semibold text-slate-100">
                  {selectionMode === 'live' ? 'Live' : 'Range'}
                </span>
                {timingLabel && (
                  <span className={`text-[9px] ${selectedFrame?.staleAgeMs && selectedFrame.staleAgeMs > 500 ? 'text-amber-400' : 'text-slate-400'}`}>
                    {timingLabel}
                  </span>
                )}
                {status && <span className="text-[9px] text-amber-300">{status}</span>}
              </div>
              <div className="text-[8px] text-slate-500 truncate">
                {rangeLabel}
              </div>
            </div>
            <div className="flex items-center gap-2" style={noDragStyle}>
              <button
                onClick={async () => {
                  await window.electronAPI?.invoke?.('interactive-learning:close', {});
                }}
                className="flex h-5 w-5 items-center justify-center rounded-full border border-slate-700 text-[10px] text-slate-300 hover:border-slate-500 hover:text-slate-100"
                aria-label="Close interactive learning"
                title="Close"
              >
                ×
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 min-h-0 px-3 py-2">
          {/* Hidden audio element for playback */}
          <audio ref={audioRef} src={audioSrc ?? undefined} className="hidden" />
          <div className="flex h-full flex-col rounded-lg border border-slate-800/80 bg-slate-900/60 p-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[10px] uppercase tracking-[0.2em] text-slate-500">
                Annotate
              </div>
              <button
                onClick={handlePlayPause}
                disabled={!audioSrc}
                className="flex h-6 w-6 items-center justify-center rounded-full border border-slate-600 bg-slate-800 text-slate-200 hover:border-slate-500 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed"
                aria-label={isPlaying ? 'Pause audio' : 'Play audio'}
                title={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? (
                  <svg className="h-3 w-3" fill="currentColor" viewBox="0 0 24 24">
                    <rect x="6" y="4" width="4" height="16" />
                    <rect x="14" y="4" width="4" height="16" />
                  </svg>
                ) : (
                  <svg className="h-3 w-3 ml-0.5" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                )}
              </button>
            </div>
            <div className="mt-2 flex-1 min-h-0 text-[10px] text-slate-300 overflow-y-auto">
              {diarizedSegments ? (
                <div className="space-y-1">
                  {diarizedSegments.map((segment, idx) => (
                    <div key={`${segment.label}-${idx}`}>
                      <span className="font-semibold text-slate-100">{segment.label}:</span>{' '}
                      <span className="text-slate-200 whitespace-pre-wrap">{segment.text}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="whitespace-pre-wrap">
                  {selectedFrame?.transcript || 'No transcript available yet.'}
                </div>
              )}
            </div>
            <div className="mt-2 flex flex-nowrap gap-2 overflow-x-auto pb-1">
              {TAG_OPTIONS.map(option => (
                <button
                  key={option.id}
                  onClick={() => handleTagClick(option.id)}
                  className={`rounded-full border px-2 py-1 text-[10px] transition-colors ${
                    'border-slate-700 bg-slate-950/40 text-slate-300 hover:border-slate-500'
                  }`}
                  style={{ flex: '0 0 auto' }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

        </main>

        <footer className="border-t border-slate-800/80 bg-slate-950/80 px-3 py-1.5 h-24">
          {selectionMode === 'range' && selectionRange && (
            <div className="text-[9px] text-slate-400 mb-1">Range selected</div>
          )}
          <div
            ref={framesScrollRef}
            className="flex gap-2 overflow-x-auto pb-0.5"
            onScroll={handleFramesScroll}
          >
            {frames.map(frame => (
              <button
                key={`${frame.timestamp}-${frame.audioPath}`}
                onClick={() => handleSelectFrame(frame)}
                className={`min-w-[160px] rounded-md border px-2 py-1.5 text-left transition-colors ${
                  selectedFrame?.audioPath === frame.audioPath
                    ? 'border-amber-400/70 bg-amber-500/10'
                    : 'border-slate-800/70 bg-slate-900/60 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between text-[9px] uppercase tracking-[0.2em] text-slate-500">
                  <span>{new Date(frame.timestamp).toLocaleTimeString()}</span>
                  <span className={frame.staleAgeMs !== undefined && frame.staleAgeMs > 500 ? 'text-amber-400' : 'text-slate-500'}>
                    {frame.audioDurationMs !== undefined && `${(frame.audioDurationMs / 1000).toFixed(1)}s`}
                    {frame.staleAgeMs !== undefined && ` +${frame.staleAgeMs}ms`}
                  </span>
                </div>
                <div className="text-[11px] text-slate-200 line-clamp-2">
                  {frame.transcript || 'Transcribing…'}
                </div>
              </button>
            ))}
            {frames.length === 0 && (
              <div className="text-[11px] text-slate-500">
                Waiting for recent voice segments…
              </div>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
