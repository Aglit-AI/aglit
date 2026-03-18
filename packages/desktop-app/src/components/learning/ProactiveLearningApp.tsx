import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';

import { typedApi } from '../../api/desktop-api';

type ProactiveLearningFrame = {
  id: string;
  timestamp: number;
  action: string;
  jsonPath: string;
};

type ProactiveHistoryEntry = {
  id: string;
  timestamp: number;
  action: string;
  payload: unknown;
  recordedAt?: string;
};

type ProactiveFramePayload = {
  payload?: {
    captureTarget?: string;
    captureAppId?: string;
    captureWindowId?: string;
    visionTotalMs?: number;
    displays?: Array<{ displayId?: string; visionMs?: number }>;
  };
};

const REFRESH_INTERVAL_MS = 1200;
const PAGE_SIZE = 12;
const ROOT_AGENT_ID = 'root-agent';

const ACTION_LABELS: Record<string, string> = {
  click: 'Click',
  type: 'Type',
  scroll: 'Scroll',
};

export function ProactiveLearningApp() {
  const dragStyle = useMemo(() => ({ WebkitAppRegion: 'drag' }) as CSSProperties, []);
  const noDragStyle = useMemo(() => ({ WebkitAppRegion: 'no-drag' }) as CSSProperties, []);
  const [frames, setFrames] = useState<ProactiveLearningFrame[]>([]);
  const [selectedFrame, setSelectedFrame] = useState<ProactiveLearningFrame | null>(null);
  const [selectedPayload, setSelectedPayload] = useState<ProactiveFramePayload | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const framesScrollRef = useRef<HTMLDivElement | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [pageIndex] = useState<number>(-1);
  const [, setTotalFrames] = useState(0);

  const fetchFrames = useCallback(async () => {
    const invoke = window.electronAPI?.invoke;
    if (!invoke) return;
    const isLivePage = pageIndex < 0;
    const offset = Math.max(0, pageIndex) * PAGE_SIZE;
    const response = await invoke('proactive-learning:list-frames', {
      limit: PAGE_SIZE,
      offset,
      tail: isLivePage,
    });
    if (response?.frames && Array.isArray(response.frames)) {
      setFrames(response.frames);
      setTotalFrames(typeof response.total === 'number' ? response.total : 0);
      if (isLivePage && response.frames.length > 0) {
        setSelectedFrame(response.frames[response.frames.length - 1]);
      }
    }
  }, [pageIndex]);

  useEffect(() => {
    void fetchFrames();
    const interval = window.setInterval(() => {
      void fetchFrames();
    }, REFRESH_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [fetchFrames]);

  useEffect(() => {
    if (!autoScroll) return;
    const container = framesScrollRef.current;
    if (!container) return;
    container.scrollLeft = container.scrollWidth;
  }, [autoScroll, frames]);

  const handleFramesScroll = () => {
    const container = framesScrollRef.current;
    if (!container) return;
    const maxScrollLeft = container.scrollWidth - container.clientWidth;
    const atEnd = Math.abs(maxScrollLeft - container.scrollLeft) <= 2;
    setAutoScroll(atEnd);
  };

  const handleOpenJson = useCallback(async () => {
    if (!selectedFrame?.jsonPath) return;
    await window.electronAPI?.invoke?.('proactive-learning:open-json', {
      jsonPath: selectedFrame.jsonPath,
    });
  }, [selectedFrame]);

  useEffect(() => {
    if (!selectedFrame) {
      setSelectedPayload(null);
      return;
    }
    const invoke = window.electronAPI?.invoke;
    if (!invoke) return;
    void invoke('proactive-learning:get-frame', { jsonPath: selectedFrame.jsonPath }).then(
      (response: { success?: boolean; data?: ProactiveFramePayload }) => {
        if (response?.success && response.data) {
          setSelectedPayload(response.data);
        } else {
          setSelectedPayload(null);
        }
      }
    );
  }, [selectedFrame]);

  const handleCreateTool = useCallback(async () => {
    const invoke = window.electronAPI?.invoke;
    const avatarMode = (window as any).electronAPI?.avatarMode;
    if (!invoke || !avatarMode?.enable) {
      setStatus('Windowed chat unavailable.');
      return;
    }

    setStatus('Preparing tool + skill builder…');
    const response = await invoke('proactive-learning:get-history', {});
    const history = Array.isArray(response?.history)
      ? (response.history as ProactiveHistoryEntry[])
      : [];
    if (history.length === 0) {
      setStatus('No actions captured yet.');
      window.setTimeout(() => setStatus(null), 1500);
      return;
    }

    const prompt = [
      'Build a custom desktop tool from this action timeline and create a paired custom skill (1:1) that documents the tool.',
      'Use the full JSON history below. Each entry includes the action label and the desktop view payload.',
      'Preserve action order and use timeline notes as implementation hints.',
      'Validate the tool end-to-end by replaying the recorded flow before you finish.',
      'In the custom skill, explain intent, required inputs, and when to invoke the tool.',
      '',
      'JSON history:',
      JSON.stringify(history, null, 2),
    ].join('\n');

    const init = await typedApi.post(
      '/agents/{agentId}/sessions/init',
      {},
      { params: { agentId: ROOT_AGENT_ID } }
    );
    if (!init?.success || !init.sessionId) {
      setStatus('Failed to start a tool builder session.');
      return;
    }

    const result = await avatarMode.enable(ROOT_AGENT_ID, init.sessionId, 'text', {
      skipIntroPhrase: true,
      summonMessage: prompt,
    });

    if (result?.success !== true) {
      setStatus('Failed to open the tool builder window.');
    } else {
      setStatus(null);
    }
  }, []);

  const formatTime = (ts: number) => new Date(ts).toLocaleTimeString();
  const selectedActionLabel = selectedFrame
    ? (ACTION_LABELS[selectedFrame.action] ?? selectedFrame.action)
    : null;
  const visionTotalMs = selectedPayload?.payload?.visionTotalMs;
  const visionDisplayTimings = selectedPayload?.payload?.displays ?? [];
  const captureTarget = selectedPayload?.payload?.captureTarget;
  const captureAppId = selectedPayload?.payload?.captureAppId;
  const captureWindowId = selectedPayload?.payload?.captureWindowId;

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
                <span className="text-[10px] font-semibold text-slate-100">Proactive Learning</span>
                {status && <span className="text-[9px] text-amber-300">{status}</span>}
              </div>
              <div className="text-[8px] text-slate-500 truncate">
                {selectedFrame
                  ? `Selected: ${formatTime(selectedFrame.timestamp)}`
                  : 'Waiting for actions…'}
              </div>
            </div>
            <div className="flex items-center gap-2" style={noDragStyle}>
              <button
                onClick={async () => {
                  await window.electronAPI?.invoke?.('proactive-learning:close', {});
                }}
                className="flex h-5 w-5 items-center justify-center rounded-full border border-slate-700 text-[10px] text-slate-300 hover:border-slate-500 hover:text-slate-100"
                aria-label="Close proactive learning"
                title="Close"
              >
                ×
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 min-h-0 px-3 py-2">
          <div className="flex h-full flex-col rounded-lg border border-slate-800/80 bg-slate-900/60 p-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[10px] uppercase tracking-[0.2em] text-slate-500">
                Action Context
              </div>
              <div className="flex items-center gap-2" style={noDragStyle}>
                <button
                  onClick={handleCreateTool}
                  className="px-2 py-1 text-[10px] font-semibold rounded-md border border-emerald-500/40 text-emerald-200 bg-emerald-500/10 hover:border-emerald-400 hover:text-emerald-100"
                >
                  Create tool + skill
                </button>
                <button
                  onClick={handleOpenJson}
                  disabled={!selectedFrame?.jsonPath}
                  className="flex items-center gap-1 rounded-full border border-slate-600 bg-slate-800 px-2 py-0.5 text-[10px] text-slate-200 hover:border-slate-500 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Open JSON
                </button>
              </div>
            </div>
            <div className="mt-3 flex-1 min-h-0 text-[10px] text-slate-300">
              {selectedFrame ? (
                <div className="space-y-2">
                  <div className="text-[11px] text-slate-200">
                    Captured at {formatTime(selectedFrame.timestamp)}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <span className="rounded-full border border-slate-700 bg-slate-950/50 px-2 py-0.5 text-[10px] text-slate-300">
                      {selectedActionLabel ?? 'Action'}
                    </span>
                  </div>
                  {captureTarget && (
                    <div className="text-[10px] text-slate-400">
                      Target: {captureTarget}
                      {captureAppId ? ` · ${captureAppId}` : ''}
                      {captureWindowId ? ` · Window ${captureWindowId}` : ''}
                    </div>
                  )}
                  {typeof visionTotalMs === 'number' && (
                    <div className="text-[10px] text-slate-400">
                      Vision: {visionTotalMs}ms
                      {visionDisplayTimings.length > 0 &&
                        ` · ${visionDisplayTimings
                          .map(entry => {
                            const label = entry.displayId
                              ? `Display ${entry.displayId}`
                              : 'Display';
                            return typeof entry.visionMs === 'number'
                              ? `${label} ${entry.visionMs}ms`
                              : label;
                          })
                          .join(' · ')}`}
                    </div>
                  )}
                  <div className="text-[10px] text-slate-400">
                    Frame JSON includes the full view payload for this action.
                  </div>
                  <div className="text-[10px] text-slate-400">
                    This recording can generate a custom tool and a paired custom skill.
                  </div>
                </div>
              ) : (
                <div className="text-slate-500">No action frames captured yet.</div>
              )}
            </div>
          </div>
        </main>

        <footer className="border-t border-slate-800/80 bg-slate-950/80 px-3 py-1.5 h-24">
          <div
            ref={framesScrollRef}
            className="flex gap-2 overflow-x-auto pb-0.5"
            onScroll={handleFramesScroll}
          >
            {frames.map(frame => (
              <button
                key={frame.id}
                onClick={() => setSelectedFrame(frame)}
                className={`min-w-[160px] rounded-md border px-2 py-1.5 text-left transition-colors ${
                  selectedFrame?.id === frame.id
                    ? 'border-emerald-400/70 bg-emerald-500/10'
                    : 'border-slate-800/70 bg-slate-900/60 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between text-[9px] uppercase tracking-[0.2em] text-slate-500">
                  <span>{formatTime(frame.timestamp)}</span>
                </div>
                <div className="text-[11px] text-slate-200 line-clamp-2">
                  Snapshot captured after {ACTION_LABELS[frame.action] ?? frame.action}.
                </div>
              </button>
            ))}
            {frames.length === 0 && (
              <div className="text-[11px] text-slate-500">Waiting for clicks or typing…</div>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
