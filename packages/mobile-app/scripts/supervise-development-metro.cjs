'use strict';

// Supervise only the Metro child owned by the isolated Dev launcher.
function superviseDevelopmentMetro(child, metroOrigin) {
  const shutdown = new AbortController();
  const startedAt = Date.now();
  const origin = new URL(metroOrigin);
  let checking = false, failures = 0, restarting = false;
  let warming = false, warmed = false, nextWarmAt = 0;
  let forceStop;
  const signal = timeout => AbortSignal.any([shutdown.signal, AbortSignal.timeout(timeout)]);

  async function warmBundle() {
    if (warming || warmed || shutdown.signal.aborted || Date.now() < nextWarmAt) return;
    warming = true;
    const started = Date.now();
    try {
      const manifest = await fetch('http://127.0.0.1:57882/', {
        headers: {'expo-platform': 'ios', accept: 'application/expo+json,application/json'},
        signal: signal(15000),
      });
      if (!manifest.ok) throw Error('Manifest unavailable');
      const value = await manifest.json();
      const url = new URL(value.launchAsset?.url);
      if (url.origin !== origin.origin || !url.pathname.endsWith('.bundle')) throw Error('Unexpected development bundle');
      const bundle = await fetch(url, {signal: signal(300000)});
      if (!bundle.ok || !bundle.body) throw Error('Bundle unavailable');
      let bytes = 0;
      for await (const chunk of bundle.body) bytes += chunk.byteLength;
      if (!bytes) throw Error('Empty development bundle');
      warmed = true;
      console.info(`Dev Metro bundle ready: ${bytes} bytes in ${Date.now() - started} ms`);
    } catch (error) {
      if (!shutdown.signal.aborted) {
        nextWarmAt = Date.now() + 60000;
        console.warn(`Dev Metro bundle warm-up deferred: ${error.name}`);
      }
    } finally { warming = false; }
  }

  async function check() {
    if (checking || restarting || shutdown.signal.aborted) return;
    checking = true;
    try {
      const response = await fetch('http://127.0.0.1:57882/status', {signal: signal(15000)});
      if (!response.ok || (await response.text()).trim() !== 'packager-status:running') throw Error('Metro not ready');
      failures = 0;
      void warmBundle();
    } catch {
      // Cold startup may take minutes. Slow bundle generation alone must never
      // trigger a restart; only a repeatedly unresponsive HTTP server does.
      if (!shutdown.signal.aborted && Date.now() - startedAt >= 300000 && ++failures >= 4) {
        restarting = true;
        console.error('Dev Metro HTTP server unresponsive; restarting its owned child');
        shutdown.abort();
        child.kill('SIGTERM');
        forceStop = setTimeout(() => child.kill('SIGKILL'), 5000);
        forceStop.unref();
      }
    } finally { checking = false; }
  }

  const timer = setInterval(() => { void check(); }, 15000);
  timer.unref();
  const stop = () => {
    clearInterval(timer);
    clearTimeout(forceStop);
    shutdown.abort();
  };
  child.once('exit', stop);
  child.once('error', stop);
  void check();
  return stop;
}
module.exports = {superviseDevelopmentMetro};
