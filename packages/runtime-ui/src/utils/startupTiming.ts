type ReporterWindow = Window & {
  __AGLIT_REPORT_STARTUP_ERROR__?: (message: string, detail: string) => void;
};
let observer: PerformanceObserver | undefined;
let installed = false;
const longTasks: { at: number; ms: number }[] = [];
const rounded = (value: number) => Math.round(value);

/** Uses the existing private-development reporter; never records API URLs or payloads. */
export function startStartupTiming(): void {
  if (installed || typeof window === 'undefined' || !(window as ReporterWindow).__AGLIT_REPORT_STARTUP_ERROR__) return;
  installed = true;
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

export function reportStartupTiming(stage: string, startedAt?: number): void {
  if (typeof window === 'undefined') return;
  const report = (window as ReporterWindow).__AGLIT_REPORT_STARTUP_ERROR__;
  if (!report) return;
  performance.mark(`aglit-startup:${stage}`);
  const assets = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .flatMap(entry => {
      let path: string;
      try { path = new URL(entry.name).pathname; } catch { return []; }
      if (!/\/(?:assets\/|src\/|@fs\/|node_modules\/|@vite\/)/.test(path)) return [];
      return [{ entry, path }];
    });
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const detail = JSON.stringify({
    at: rounded(performance.now()),
    ...(startedAt === undefined ? {} : { ms: rounded(performance.now() - startedAt) }),
    nav: navigation ? { ttfb: rounded(navigation.responseStart), downloaded: rounded(navigation.responseEnd), dom: rounded(navigation.domContentLoadedEventEnd) } : undefined,
    resources: assets.length,
    bytes: assets.reduce((sum, { entry }) => sum + entry.transferSize, 0),
    longTasksSupported: typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('longtask') === true,
    longTasks: longTasks.slice(0, 5),
    slowAssets: assets.sort((a, b) => b.entry.duration - a.entry.duration).slice(0, 6).map(({ entry, path }) => ({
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
