/**
 * App-wide fetch indicator: a thin animated line pinned to the top of the
 * window, shown while any caller holds a loading token. Screens render data as
 * it arrives and use this instead of "Loading…" text or placeholder components.
 *
 * Only call it for loads the user started (opening a screen, tab or refresh),
 * never for background polling, so the line means "your view is filling in".
 */
const SHOW_DELAY_MS = 120;
const FADE_MS = 200;

let holders = 0;
let bar: HTMLDivElement | undefined;
let showTimer: number | undefined;
let removeTimer: number | undefined;

const show = () => {
  showTimer = undefined;
  if (holders === 0 || typeof document === 'undefined') return;
  if (removeTimer !== undefined) { window.clearTimeout(removeTimer); removeTimer = undefined; }
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'aglit-top-loading';
    bar.setAttribute('aria-hidden', 'true');
  }
  if (!bar.isConnected) document.body.append(bar);
  // Commit the hidden state first so the fade-in transition runs.
  void bar.offsetWidth;
  bar.dataset.active = '';
};

const hide = () => {
  if (showTimer !== undefined) { window.clearTimeout(showTimer); showTimer = undefined; }
  if (!bar?.isConnected) return;
  delete bar.dataset.active;
  const leaving = bar;
  removeTimer = window.setTimeout(() => {
    removeTimer = undefined;
    if (holders === 0) leaving.remove();
  }, FADE_MS);
};

/** Starts the indicator and returns an idempotent function that releases it. */
export function beginTopLoading(signal?: AbortSignal): () => void {
  if (typeof window === 'undefined') return () => undefined;
  holders++;
  if (holders === 1) {
    // A line still fading out comes straight back; otherwise loads that finish
    // quickly never flash it.
    if (bar?.isConnected) show();
    else if (showTimer === undefined) showTimer = window.setTimeout(show, SHOW_DELAY_MS);
  }
  let released = false;
  const end = () => {
    if (released) return;
    released = true;
    signal?.removeEventListener('abort', end);
    holders = Math.max(0, holders - 1);
    if (holders === 0) hide();
  };
  if (signal?.aborted) end();
  else signal?.addEventListener('abort', end, { once: true });
  return end;
}

/** Shows the indicator until `work` settles, and passes its result through. */
export function trackTopLoading<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  const end = beginTopLoading(signal);
  return work.finally(end);
}
