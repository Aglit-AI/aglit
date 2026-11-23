import * as Application from 'expo-application';
import * as FileSystem from 'expo-file-system/legacy';

/**
 * Employee-open timing for Dev and Staging builds only. It holds fixed stage
 * names and milliseconds: never identities, routes, URLs, content or errors.
 * The last 20 opens are kept in Library/Caches/aglit-startup-timing-v1.json.
 */
const STAGES = ['host-opened', 'local-host', 'chat-load-start', 'chat-load-end', 'chat-connected'] as const;
type Stage = typeof STAGES[number];
const LOCAL_STAGES = ['computer', 'sessions', 'tasks', 'previews'];
const enabled = () => ['ai.aglit.mobile.dev', 'ai.aglit.mobile.staging'].includes(Application.applicationId ?? '');

let current: { started: number; at: number; marks: Partial<Record<Stage, number>>; local?: Record<string, number>; written: boolean } | null = null;
let pending: Promise<void> = Promise.resolve();

export function beginEmployeeOpenTiming() {
  current = { started: performance.now(), at: Date.now(), marks: {}, written: false };
  console.info('[MobileStartupTiming]', JSON.stringify({ stage: 'employee-open' }));
}

/** First occurrence of each stage after the latest open; later repeats are ignored. */
export function markEmployeeOpen(stage: Stage, local?: Record<string, number>) {
  const timing = current;
  if (!timing || timing.marks[stage] !== undefined || !STAGES.includes(stage)) return;
  timing.marks[stage] = Math.round(performance.now() - timing.started);
  if (local) timing.local = Object.fromEntries(Object.entries(local).filter(([name, ms]) => LOCAL_STAGES.includes(name) && Number.isSafeInteger(ms) && ms >= 0));
  console.info('[MobileStartupTiming]', JSON.stringify({ stage, ms: timing.marks[stage], ...(local ? { local: timing.local } : {}) }));
  // Usable once both the local host and the chat document are ready.
  if (timing.marks['local-host'] !== undefined && timing.marks['chat-connected'] !== undefined) write(timing);
}

function write(timing: NonNullable<typeof current>) {
  if (timing.written || !enabled() || !FileSystem.cacheDirectory) return;
  timing.written = true;
  const file = FileSystem.cacheDirectory + 'aglit-startup-timing-v1.json';
  const entry = { at: timing.at, readyMs: Math.max(timing.marks['local-host'] ?? 0, timing.marks['chat-connected'] ?? 0), marks: { ...timing.marks }, local: timing.local ?? {} };
  console.info('[MobileStartupTiming]', JSON.stringify({ stage: 'employee-ready', ms: entry.readyMs }));
  pending = pending.catch(() => {}).then(async () => {
    let entries: unknown[] = [];
    try { const saved = JSON.parse(await FileSystem.readAsStringAsync(file)); if (Array.isArray(saved?.entries)) entries = saved.entries; }
    catch { /* A missing or unreadable file starts a new log. */ }
    await FileSystem.writeAsStringAsync(file, JSON.stringify({ version: 1, entries: [...entries, entry].slice(-20) }));
  }).catch(() => {});
}
