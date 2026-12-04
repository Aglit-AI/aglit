type ReporterWindow = Window & {
  __AGLIT_REPORT_STARTUP_ERROR__?: (message: string, detail: string) => void;
  __AGLIT_MOBILE_STARTUP_MARK__?: (stage: string, fields?: Record<string, number>) => void;
};
let observer: PerformanceObserver | undefined;
let installed = false;
const longTasks: { at: number; ms: number }[] = [];
const rounded = (value: number) => Math.round(value);

/** Uses the existing private-development reporter; never records API URLs or payloads. */
export function startStartupTiming(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  // Record on the renderer's own clock: a delayed native debugging response
  // must not inflate the time at which the user could actually type.
  let usableObserver: MutationObserver | undefined;
  let usableDeadline: ReturnType<typeof setTimeout> | undefined;
  const noteUsableScreen = () => {
    if (!document.querySelector('button[aria-label="Select employee"]') ||
        !document.querySelector('[contenteditable="true"][aria-label="Message composer"], textarea[aria-label="Message composer"]')) return;
    usableObserver?.disconnect();
    clearTimeout(usableDeadline);
    reportStartupTiming('First usable screen');
    console.info('[bootstrap] First usable screen', { durationMs: rounded(performance.now()) });
  };
  usableObserver = new MutationObserver(noteUsableScreen);
  usableObserver.observe(document.documentElement, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ['aria-label', 'contenteditable'],
  });
  usableDeadline = setTimeout(() => usableObserver?.disconnect(), 60_000);
  window.addEventListener('pagehide', () => {
    usableObserver?.disconnect();
    clearTimeout(usableDeadline);
  }, { once: true });
  noteUsableScreen();
  performance.setResourceTimingBufferSize?.(2000);
  if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
    observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) longTasks.push({ at: rounded(entry.startTime), ms: rounded(entry.duration) });
      longTasks.sort((a, b) => b.ms - a.ms).splice(12);
    });
    observer.observe({ type: 'longtask', buffered: true });
    const stop = () => observer?.disconnect();
    window.setTimeout(stop, 60_000);
    window.addEventListener('pagehide', stop, { once: true });
  }
}

/** The foreground chat may use a WebSocket and never appear in Resource Timing. */
export function savedChatStartupReporter(url: URL) {
  if (typeof window === 'undefined') return undefined;
  const browser = window as ReporterWindow;
  const mark = browser.__AGLIT_MOBILE_STARTUP_MARK__;
  if (!mark) return undefined;
  const sessionId = new URLSearchParams(browser.location.search).get('sessionId');
  return sessionId && url.pathname === `/remote-access/api/chats/${encodeURIComponent(sessionId)}`
    ? mark : undefined;
}

export function reportSavedChatComposerMounted(sessionId: string): void {
  const browser = window as ReporterWindow;
  const mark = browser.__AGLIT_MOBILE_STARTUP_MARK__;
  if (mark && new URLSearchParams(browser.location.search).get('sessionId') === sessionId) {
    mark('saved-chat-composer-mounted');
  }
}

export function reportStartupTiming(stage: string, startedAt?: number): void {
  if (typeof window === 'undefined') return;
  performance.mark(`aglit-startup:${stage}`);
  const { __AGLIT_REPORT_STARTUP_ERROR__: report, __AGLIT_MOBILE_STARTUP_MARK__: mobileMark } = window as ReporterWindow;
  if (!report && !mobileMark) return;
  const assets = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .flatMap(entry => {
      let path: string;
      try { path = new URL(entry.name).pathname; } catch { return []; }
      if (!/\/(?:assets\/|src\/|@fs\/|node_modules\/|@vite\/)/.test(path)) return [];
      return [{ entry, path }];
    });
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const bytes = assets.reduce((sum, { entry }) => sum + entry.transferSize, 0);
  assets.sort((a, b) => b.entry.duration - a.entry.duration);
  const slowest = assets[0]?.entry;
  mobileMark?.(stage.toLowerCase().replace(/ /g, '-'), {
    ...(startedAt === undefined ? {} : { phaseMs: rounded(performance.now() - startedAt) }),
    assets: assets.length,
    bytes,
    ...(slowest ? {
      slowestAssetMs: rounded(slowest.duration),
      ...(slowest.requestStart && slowest.responseStart ? { assetWaitMs: rounded(Math.max(0, slowest.responseStart - slowest.requestStart)) } : {}),
      ...(slowest.responseStart ? { assetBodyMs: rounded(Math.max(0, slowest.responseEnd - slowest.responseStart)) } : {}),
    } : {}),
  });
  if (!report) return;
  const detail = JSON.stringify({
    at: rounded(performance.now()),
    ...(startedAt === undefined ? {} : { ms: rounded(performance.now() - startedAt) }),
    nav: navigation ? { ttfb: rounded(navigation.responseStart), downloaded: rounded(navigation.responseEnd), dom: rounded(navigation.domContentLoadedEventEnd) } : undefined,
    resources: assets.length,
    bytes,
    longTasksSupported: typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('longtask') === true,
    longTasks: longTasks.slice(0, 5),
    slowAssets: assets.slice(0, 6).map(({ entry, path }) => ({
      path: path.slice(-100), at: rounded(entry.startTime), ms: rounded(entry.duration),
      wait: rounded(Math.max(0, entry.responseStart - entry.requestStart)),
      download: rounded(Math.max(0, entry.responseEnd - entry.responseStart)),
      bytes: entry.transferSize, encoded: entry.encodedBodySize, decoded: entry.decodedBodySize,
      protocol: entry.nextHopProtocol,
    })),
  });
  // The existing channel keeps 2400 message characters, but only 500 file characters.
  report(`${stage}: ${detail}`, '');
}
