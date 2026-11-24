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

const INTENT_WINDOW_MS = 3_000;
const STARTUP_WINDOW_MS = 8_000;
const REQUEST_HOLD_LIMIT_MS = 10_000;
let lastIntentAt = -Infinity;
let installed = false;

const userIsWaiting = () =>
  performance.now() < STARTUP_WINDOW_MS || performance.now() - lastIntentAt < INTENT_WINDOW_MS;

const sameAppRequest = (input: RequestInfo | URL) => {
  try {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    return url.origin === window.location.origin || /(^|\.)aglit\.ai$/.test(url.hostname);
  } catch {
    return false;
  }
};

/**
 * Drive the bar from all data loading the user is waiting on: every app fetch
 * and lazy code load that starts within a few seconds of a click, Enter, a
 * route change or page start. Background polling outside that window never
 * shows it. A request holds the bar until its response headers arrive (so a
 * long-lived stream cannot pin it), and at most ten seconds.
 */
export function installGlobalTopLoading(): void {
  if (installed || typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  installed = true;
  const markIntent = () => { lastIntentAt = performance.now(); };
  window.addEventListener('click', markIntent, true);
  window.addEventListener('keydown', event => { if (event.key === 'Enter') markIntent(); }, true);
  window.addEventListener('popstate', markIntent, true);
  const nativeFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (!userIsWaiting() || init?.keepalive || !sameAppRequest(input)) return nativeFetch(input, init);
    const end = beginTopLoading();
    const limit = window.setTimeout(end, REQUEST_HOLD_LIMIT_MS);
    const settle = () => { window.clearTimeout(limit); end(); };
    const request = nativeFetch(input, init);
    request.then(settle, settle);
    return request;
  }) as typeof window.fetch;
}

/** Track a lazy code load for a screen the user opened. */
export function trackTopLoadingIfWaiting<T>(work: Promise<T>): Promise<T> {
  return installed && userIsWaiting() ? trackTopLoading(work) : work;
}
