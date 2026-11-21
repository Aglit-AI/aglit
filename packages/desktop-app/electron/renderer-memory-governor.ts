import { app, webContents, type WebContents } from 'electron';

// V8 schedules GC from its own heap growth. Renderer memory it barely counts
// (ArrayBuffer backing stores, Blink wrappers) can grow by gigabytes while the
// JS heap stays small, and macOS reports no memory pressure while its
// compressor absorbs the growth, so Chromium's pressure-triggered GC never
// runs. Measured on Agle: one forced GC took a Dev renderer from 3.6 GB to
// 1.2 GB. Measure each renderer and request a full GC when its heap plus
// backing stores grow well past what the last collection left.
//
// The debugger channel belongs to the main process; nothing is exposed to page
// scripts, and only these two read/GC commands are sent.
const CHECK_INTERVAL_MS = 60_000;
const GROWTH_TRIGGER_BYTES = 128 * 1024 * 1024;
const MIN_RECLAIMED_BYTES = 32 * 1024 * 1024;
const MIN_COLLECTION_INTERVAL_MS = 2 * 60_000;
const LOW_YIELD_COLLECTION_INTERVAL_MS = 10 * 60_000;
const COLLECTED_TYPES = new Set(['window', 'browserView', 'webview']);

type HeapUsage = {
  usedSize: number;
  embedderHeapUsedSize?: number;
  backingStorageSize?: number;
};

type RendererState = { pid: number; baseline?: number; nextCollectionAt: number; busy: boolean };

const states = new WeakMap<WebContents, RendererState>();

const totalBytes = (usage: HeapUsage): number =>
  usage.usedSize + (usage.embedderHeapUsedSize ?? 0) + (usage.backingStorageSize ?? 0);

const readUsage = (contents: WebContents): Promise<HeapUsage> =>
  contents.debugger.sendCommand('Runtime.getHeapUsage') as Promise<HeapUsage>;

async function inspect(contents: WebContents, now: number): Promise<void> {
  if (contents.isDestroyed() || contents.isCrashed() || !COLLECTED_TYPES.has(contents.getType()) ||
      contents.isDevToolsOpened() || contents.debugger.isAttached()) return;
  const pid = contents.getOSProcessId();
  if (pid <= 0) return;
  let state = states.get(contents);
  if (!state || state.pid !== pid) {
    state = { pid, nextCollectionAt: 0, busy: false };
    states.set(contents, state);
  }
  if (state.busy) return;
  state.busy = true;
  let attached = false;
  const onDetach = () => { attached = false; };
  try {
    contents.debugger.attach('1.3');
    attached = true;
    contents.debugger.once('detach', onDetach);
    const total = totalBytes(await readUsage(contents));
    if (!Number.isFinite(total) || !attached || contents.getOSProcessId() !== pid) return;
    if (state.baseline === undefined || total < state.baseline) {
      // First sample, or V8 collected on its own: track the lower floor.
      state.baseline = total;
      return;
    }
    if (total - state.baseline < GROWTH_TRIGGER_BYTES || now < state.nextCollectionAt) return;
    state.nextCollectionAt = now + LOW_YIELD_COLLECTION_INTERVAL_MS;
    await contents.debugger.sendCommand('HeapProfiler.collectGarbage');
    if (!attached || contents.getOSProcessId() !== pid) return;
    const after = totalBytes(await readUsage(contents));
    if (!Number.isFinite(after) || !attached || contents.getOSProcessId() !== pid) return;
    state.baseline = after;
    if (total - after >= MIN_RECLAIMED_BYTES) state.nextCollectionAt = now + MIN_COLLECTION_INTERVAL_MS;
    console.log(`[Performance] Renderer GC ${contents.id} (${contents.getType()}): ` +
      `${Math.round(total / 1048576)} MB -> ${Math.round(after / 1048576)} MB`);
  } catch {
    // Another client owns the debugger, or the renderer is navigating or
    // closing. Skip this renderer until the next check.
  } finally {
    if (!contents.isDestroyed()) {
      contents.debugger.removeListener('detach', onDetach);
      if (attached && contents.debugger.isAttached()) contents.debugger.detach();
    }
    state.busy = false;
  }
}

let timer: NodeJS.Timeout | undefined;

export function startRendererMemoryGovernor(): void {
  if (timer || process.env.AGLIT_RENDERER_GC_GOVERNOR === '0') return;
  timer = setInterval(() => {
    const now = performance.now();
    for (const contents of webContents.getAllWebContents()) void inspect(contents, now);
  }, CHECK_INTERVAL_MS);
  timer.unref();
  app.once('will-quit', () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  });
}
