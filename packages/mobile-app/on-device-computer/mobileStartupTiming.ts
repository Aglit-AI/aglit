import * as Application from 'expo-application';
import * as FileSystem from 'expo-file-system/legacy';

/**
 * Employee-open timing for Dev and Staging builds only. It holds fixed stage
 * names and milliseconds: never identities, routes, URLs, content or errors.
 * The last 20 opens are kept in Library/Caches/aglit-startup-timing-v1.json.
 *
 * `readyMs` is when the employee is usable: the local host is open and the
 * chat document has asked for its chat list (or, on screens without one,
 * made its first runtime request).
 */
const STAGES = ['host-opened', 'local-host', 'chat-mount', 'chat-load-start', 'chat-load-end', 'chat-connected', 'chat-first-request', 'chat-list-request'] as const;
type Stage = typeof STAGES[number];
const LOCAL_STAGES = ['computer', 'sessions', 'tasks', 'previews'];
const enabled = () => ['ai.aglit.mobile.dev', 'ai.aglit.mobile.staging'].includes(Application.applicationId ?? '');
/** Screens without a chat list (setup) are recorded at their first request. */
const NO_CHAT_LIST_MS = 10_000;

type Timing = { started: number; at: number; marks: Partial<Record<Stage, number>>; local?: Record<string, number>; written: boolean; fallback?: ReturnType<typeof setTimeout> };
let current: Timing | null = null;
let pending: Promise<void> = Promise.resolve();

export function beginEmployeeOpenTiming() {
  if (current?.fallback) clearTimeout(current.fallback);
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
  if (timing.marks['local-host'] === undefined) return;
  if (timing.marks['chat-list-request'] !== undefined) write(timing);
  else if (timing.marks['chat-first-request'] !== undefined && !timing.fallback)
    timing.fallback = setTimeout(() => { if (current === timing) write(timing); }, NO_CHAT_LIST_MS);
}

function write(timing: Timing) {
  if (timing.fallback) clearTimeout(timing.fallback);
  if (timing.written) return;
  timing.written = true;
  const marks = timing.marks;
  const readyMs = Math.max(marks['local-host'] ?? 0, marks['chat-list-request'] ?? marks['chat-first-request'] ?? 0);
  console.info('[MobileStartupTiming]', JSON.stringify({ stage: 'employee-ready', ms: readyMs }));
  if (!enabled() || !FileSystem.cacheDirectory) return;
  const file = FileSystem.cacheDirectory + 'aglit-startup-timing-v1.json';
  const entry = { at: timing.at, readyMs, marks: { ...marks }, local: timing.local ?? {} };
  pending = pending.catch(() => {}).then(async () => {
    let entries: unknown[] = [];
    try { const saved = JSON.parse(await FileSystem.readAsStringAsync(file)); if (Array.isArray(saved?.entries)) entries = saved.entries; }
    catch { /* A missing or unreadable file starts a new log. */ }
    await FileSystem.writeAsStringAsync(file, JSON.stringify({ version: 1, entries: [...entries, entry].slice(-20) }));
  }).catch(() => {});
}
