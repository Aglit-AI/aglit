import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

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
  { id: 'other', label: 'Other' },
];

const REFRESH_INTERVAL_MS = 1000;

export function InteractiveLearningApp() {
  const [frames, setFrames] = useState<LearningFrame[]>([]);
  const [selectedFrame, setSelectedFrame] = useState<LearningFrame | null>(null);
  const [selectionMode, setSelectionMode] = useState<'live' | 'range'>('live');
  const [audioSrc, setAudioSrc] = useState<string | null>(null);
  const [expectedText, setExpectedText] = useState('');
  const [expectedTextVisible, setExpectedTextVisible] = useState(false);
  const [windowSeconds, setWindowSeconds] = useState(30);
  const [status, setStatus] = useState<string | null>(null);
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
      setExpectedTextVisible(true);
    }
    await saveAnnotation({ tagId });
  };

  const handleSelectFrame = (frame: LearningFrame) => {
    setSelectionMode('range');
    setSelectedFrame(frame);
  };

  const handleSelectLive = () => {
    setSelectionMode('live');
    if (latestFrame) {
      setSelectedFrame(latestFrame);
    }
  };

  useEffect(() => {
    if (!expectedTextVisible) return;
    if (!expectedText.trim()) return;
    if (saveTimeoutRef.current) {
      window.clearTimeout(saveTimeoutRef.current);
    }
    saveTimeoutRef.current = window.setTimeout(() => {
      void saveAnnotation({
        tagId: 'utterance_misheard',
        expected: expectedText,
      });
    }, 500);
    return () => {
      if (saveTimeoutRef.current) {
        window.clearTimeout(saveTimeoutRef.current);
      }
    };
  }, [expectedText, expectedTextVisible, saveAnnotation]);

  useEffect(() => {
    return () => {
      if (saveTimeoutRef.current) {
        window.clearTimeout(saveTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (selectionMode !== 'live') return;
    const container = framesScrollRef.current;
    if (!container) return;
    container.scrollLeft = container.scrollWidth;
  }, [frames, selectionMode]);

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
          style={{ WebkitAppRegion: 'drag' }}
        >
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                Interactive Learning
              </div>
              <div className="text-xs font-semibold text-slate-100">
                {selectionMode === 'live' ? 'Live Review' : 'Range Review'}
              </div>
              <div className="text-[10px] text-slate-500">
                Last {windowSeconds}s · {rangeLabel}
              </div>
            </div>
            <div className="flex items-center gap-2" style={{ WebkitAppRegion: 'no-drag' }}>
              <button
                onClick={handleSelectLive}
                className={`rounded-full border px-2 py-1 text-[10px] uppercase tracking-[0.2em] ${
                  selectionMode === 'live'
                    ? 'border-amber-400/60 bg-amber-500/15 text-amber-200'
                    : 'border-slate-700 text-slate-400 hover:border-slate-500'
                }`}
              >
                Live
              </button>
              {status && <span className="text-[10px] text-amber-300">{status}</span>}
            </div>
          </div>
        </header>

        <main className="flex-1 min-h-0 px-3 py-2 space-y-2">
          <div className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-2">
            <audio
              className="w-full h-7"
              controls
              controlsList="nodownload noplaybackrate"
              src={audioSrc ?? undefined}
            />
            <div className="mt-1 text-[10px] text-slate-400 line-clamp-1">
              {selectedFrame?.transcript || 'No transcript available yet.'}
            </div>
          </div>

          <div className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-2">
            <div className="text-[10px] uppercase tracking-[0.2em] text-slate-500 mb-2">
              Annotate (Click to Log Now)
            </div>
            <div className="flex flex-wrap gap-2">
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

          {expectedTextVisible && (
            <div className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-2">
              <div className="text-[10px] uppercase tracking-[0.2em] text-slate-500 mb-2">
                Expected Text (Utterance Misheard)
              </div>
              <textarea
                value={expectedText}
                onChange={event => setExpectedText(event.target.value)}
                placeholder="Type what should have been transcribed…"
                rows={2}
                className="w-full rounded-md border border-slate-800 bg-slate-950/60 px-2 py-1 text-[11px] text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-400/60"
              />
            </div>
          )}
        </main>

        <footer className="border-t border-slate-800/80 bg-slate-950/80 px-3 py-2 h-28">
          <div className="flex items-center justify-between text-[10px] uppercase tracking-[0.2em] text-slate-500 mb-2">
            <span>Live Frames</span>
            {selectionMode === 'range' && selectionRange && (
              <span className="text-[9px] text-slate-400">Range selected</span>
            )}
          </div>
          <div
            ref={framesScrollRef}
            className="flex gap-2 overflow-x-auto pb-1"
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
