import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';

type LearningFrame = {
  timestamp: number;
  transcript: string;
  audioPath: string;
  source?: string;
};

const TAG_OPTIONS = [
  { id: 'wake_word_used', label: 'Wake Word Used' },
  { id: 'one_shot_intent', label: 'One-Shot Intent' },
  { id: 'utterance_misheard', label: 'Utterance Misheard' },
  { id: 'phrase_cut_off', label: 'Phrase Cut Off' },
  { id: 'noisy_ignore', label: 'Noisy / Ignore' },
];

const REFRESH_INTERVAL_MS = 1000;

export function InteractiveLearningApp() {
  const dragStyle = useMemo(() => ({ WebkitAppRegion: 'drag' }) as CSSProperties, []);
  const noDragStyle = useMemo(() => ({ WebkitAppRegion: 'no-drag' }) as CSSProperties, []);
  const [frames, setFrames] = useState<LearningFrame[]>([]);
  const [selectedFrame, setSelectedFrame] = useState<LearningFrame | null>(null);
  const [selectionMode, setSelectionMode] = useState<'live' | 'range'>('live');
  const [audioSrc, setAudioSrc] = useState<string | null>(null);
  const [windowSeconds, setWindowSeconds] = useState(30);
  const [status, setStatus] = useState<string | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const saveTimeoutRef = useRef<number | null>(null);
  const framesScrollRef = useRef<HTMLDivElement | null>(null);

  const fetchFrames = useCallback(async () => {
    const invoke = window.electronAPI?.invoke;
    if (!invoke) return;
    const response = await invoke('interactive-learning:list-frames');
    if (response?.frames && Array.isArray(response.frames)) {
      setFrames(response.frames);
      setWindowSeconds(response.windowSeconds ?? 30);
      if (selectionMode === 'live' && response.frames.length > 0) {
        setSelectedFrame(response.frames[response.frames.length - 1]);
      }
    }
  }, [selectionMode]);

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

  const rangeLabel = selectionRange
    ? `${new Date(selectionRange.rangeStart).toLocaleTimeString()} → ${new Date(
        selectionRange.rangeEnd
      ).toLocaleTimeString()}`
    : 'Waiting for audio…';

  return (
    <div className="h-full w-full bg-slate-950 text-slate-100">
      <div className="flex h-full flex-col">
        <header
          className="border-b border-slate-800/70 bg-gradient-to-r from-slate-950 via-slate-900/90 to-slate-950 px-3 py-2"
          style={dragStyle}
        >
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-slate-100">
                Interactive Learning
              </div>
              <div className="text-[10px] text-slate-500">
                {selectionMode === 'live' ? 'Live' : 'Range'} · Last {windowSeconds}s · {rangeLabel}
              </div>
            </div>
            <div className="flex items-center gap-2" style={noDragStyle}>
              {status && <span className="text-[10px] text-amber-300">{status}</span>}
              <button
                onClick={async () => {
                  await window.electronAPI?.invoke?.('interactive-learning:close', {});
                }}
                className="flex h-6 w-6 items-center justify-center rounded-full border border-slate-700 text-[11px] text-slate-300 hover:border-slate-500 hover:text-slate-100"
                aria-label="Close interactive learning"
                title="Close"
              >
                ×
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 min-h-0 px-3 py-2 space-y-2">
          <div className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[10px] uppercase tracking-[0.2em] text-slate-500">
                Annotate
              </div>
              <audio
                className="h-6 w-[120px]"
                controls
                controlsList="nodownload noplaybackrate"
                src={audioSrc ?? undefined}
              />
            </div>
            <div className="mt-1 text-[10px] text-slate-400 line-clamp-1">
              {selectedFrame?.transcript || 'No transcript available yet.'}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              {TAG_OPTIONS.map(option => (
                <button
                  key={option.id}
                  onClick={() => handleTagClick(option.id)}
                  className={`rounded-full border px-2 py-1 text-[10px] transition-colors ${
                    'border-slate-700 bg-slate-950/40 text-slate-300 hover:border-slate-500'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

        </main>

        <footer className="border-t border-slate-800/80 bg-slate-950/80 px-3 py-1.5 h-24">
          <div className="flex items-center justify-between text-[10px] uppercase tracking-[0.2em] text-slate-500 mb-1">
            <span>Live Frames</span>
            {selectionMode === 'range' && selectionRange && (
              <span className="text-[9px] text-slate-400">Range selected</span>
            )}
          </div>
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
                <div className="text-[9px] uppercase tracking-[0.2em] text-slate-500">
                  {new Date(frame.timestamp).toLocaleTimeString()}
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
