import { useCallback, useEffect, useState } from 'react';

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

const REFRESH_INTERVAL_MS = 2000;

export function InteractiveLearningApp() {
  const [frames, setFrames] = useState<LearningFrame[]>([]);
  const [selectedFrame, setSelectedFrame] = useState<LearningFrame | null>(null);
  const [audioSrc, setAudioSrc] = useState<string | null>(null);
  const [expectedText, setExpectedText] = useState('');
  const [notes, setNotes] = useState('');
  const [windowSeconds, setWindowSeconds] = useState(30);
  const [status, setStatus] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const fetchFrames = useCallback(async () => {
    const invoke = window.electronAPI?.invoke;
    if (!invoke) return;
    const response = await invoke('interactive-learning:list-frames');
    if (response?.frames && Array.isArray(response.frames)) {
      setFrames(response.frames);
      setWindowSeconds(response.windowSeconds ?? 30);
      if (!selectedFrame && response.frames.length > 0) {
        setSelectedFrame(response.frames[0]);
      }
    }
  }, [selectedFrame]);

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

  const handleSave = async (tagId?: string) => {
    if (!selectedFrame) return;
    const invoke = window.electronAPI?.invoke;
    if (!invoke) return;
    setIsSaving(true);
    const response = await invoke('interactive-learning:save-annotation', {
      audioPath: selectedFrame.audioPath,
      transcript: selectedFrame.transcript,
      timestamp: selectedFrame.timestamp,
      tags: tagId ? [tagId] : [],
      expectedText,
      notes,
    });
    setIsSaving(false);
    setStatus(response?.success ? 'Saved' : response?.error ?? 'Failed to save');
    window.setTimeout(() => setStatus(null), 2000);
    if (response?.success) {
      setExpectedText('');
      setNotes('');
    }
  };

  const handleNext = () => {
    if (!selectedFrame) return;
    const index = frames.findIndex(frame => frame.audioPath === selectedFrame.audioPath);
    if (index === -1) return;
    const next = frames[index + 1];
    if (next) setSelectedFrame(next);
  };

  return (
    <div className="h-full w-full bg-slate-950 text-slate-100">
      <div className="flex h-full flex-col">
        <main className="flex-1 p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-sm uppercase tracking-[0.25em] text-slate-400">
                Interactive Learning
              </div>
              <div className="text-xl font-semibold text-slate-100">
                {selectedFrame ? 'Live Review' : 'Waiting for audio...'}
              </div>
              <div className="text-xs text-slate-500">
                Last {windowSeconds}s of voice segments
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => handleSave()}
                disabled={!selectedFrame || isSaving}
                className="rounded-full bg-amber-500/90 px-4 py-2 text-xs font-semibold text-slate-950 disabled:opacity-50"
              >
                {isSaving ? 'Saving…' : 'Save'}
              </button>
              <button
                onClick={handleNext}
                disabled={!selectedFrame}
                className="rounded-full border border-slate-700 px-3 py-2 text-xs text-slate-200 hover:border-slate-500"
              >
                Next
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800/80 bg-slate-900/60 p-4">
            <audio className="w-full" controls src={audioSrc ?? undefined} />
            <div className="mt-3 text-xs text-slate-400">
              {selectedFrame?.transcript || 'No transcript available yet.'}
            </div>
          </div>

          <div className="grid gap-3">
            <div className="rounded-xl border border-slate-800/80 bg-slate-900/60 p-4">
              <div className="text-xs uppercase tracking-[0.2em] text-slate-500 mb-2">
                Quick Tags (click to log now)
              </div>
              <div className="flex flex-wrap gap-2">
                {TAG_OPTIONS.map(option => (
                  <button
                    key={option.id}
                    onClick={() => handleSave(option.id)}
                    className={`rounded-full border px-3 py-1.5 text-xs transition-colors ${
                      'border-slate-700 bg-slate-950/40 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800/80 bg-slate-900/60 p-4">
              <div className="text-xs uppercase tracking-[0.2em] text-slate-500 mb-2">
                Expected Text (Optional)
              </div>
              <textarea
                value={expectedText}
                onChange={event => setExpectedText(event.target.value)}
                placeholder="Type what should have been transcribed…"
                rows={3}
                className="w-full rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-400/60"
              />
            </div>

            <div className="rounded-xl border border-slate-800/80 bg-slate-900/60 p-4">
              <div className="text-xs uppercase tracking-[0.2em] text-slate-500 mb-2">
                Notes
              </div>
              <textarea
                value={notes}
                onChange={event => setNotes(event.target.value)}
                placeholder="Add context (noise, overlap, misheard words)…"
                rows={2}
                className="w-full rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-400/60"
              />
            </div>
          </div>

          {status && <div className="text-xs text-amber-300">{status}</div>}
        </main>

        <div className="border-t border-slate-800/80 bg-slate-950/80 px-5 py-3">
          <div className="text-xs uppercase tracking-[0.2em] text-slate-500 mb-2">
            Live Frames
          </div>
          <div className="flex gap-2 overflow-x-auto pb-2">
            {frames.map(frame => (
              <button
                key={`${frame.timestamp}-${frame.audioPath}`}
                onClick={() => setSelectedFrame(frame)}
                className={`min-w-[220px] rounded-lg border px-3 py-2 text-left transition-colors ${
                  selectedFrame?.audioPath === frame.audioPath
                    ? 'border-amber-400/70 bg-amber-500/10'
                    : 'border-slate-800/70 bg-slate-900/60 hover:border-slate-700'
                }`}
              >
                <div className="text-[10px] uppercase tracking-[0.2em] text-slate-500">
                  {new Date(frame.timestamp).toLocaleTimeString()}
                </div>
                <div className="text-xs text-slate-200 line-clamp-3">
                  {frame.transcript || '...'}
                </div>
              </button>
            ))}
            {frames.length === 0 && (
              <div className="text-xs text-slate-500">
                Waiting for recent voice segments…
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
