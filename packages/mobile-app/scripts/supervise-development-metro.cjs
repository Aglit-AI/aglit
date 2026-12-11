'use strict';

const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const run = promisify(execFile);
// Metro's resolver/transform caches and its jest-worker transform processes grow
// for as long as it runs (compressed pages stay hidden from RSS). Footprint of the
// owned child tree is the honest measure; above the budget the child is recycled.
const MAX_FOOTPRINT_MB = Number.parseInt(process.env.AGLIT_METRO_MAX_FOOTPRINT_MB || '', 10) || 3072;
const MEMORY_CHECK_MS = 5 * 60 * 1000;

async function descendantPids(root) {
  const pids = [root];
  for (let i = 0; i < pids.length; i++) {
    const {stdout} = await run('pgrep', ['-P', String(pids[i])]).catch(() => ({stdout: ''}));
    for (const pid of stdout.split('\n').map(Number).filter(Boolean)) pids.push(pid);
  }
  return pids;
}
async function treeFootprintMb(root) {
  let total = 0;
  for (const pid of await descendantPids(root)) {
    const {stdout} = await run('footprint', ['-p', String(pid)]).catch(() => ({stdout: ''}));
    const match = /Footprint:\s+([\d.]+)\s+(KB|MB|GB)/.exec(stdout);
    if (match) total += Number(match[1]) * ({KB: 1 / 1024, MB: 1, GB: 1024})[match[2]];
  }
  return total;
}

// Supervise only the Metro child owned by the isolated Dev launcher.
function superviseDevelopmentMetro(child, metroOrigin) {
  const shutdown = new AbortController();
  const startedAt = Date.now();
  const origin = new URL(metroOrigin);
  let verifiedProjectRoot;
  let checking = false, failures = 0, restarting = false;
  let warming = false, warmedSignedIOS = false, warmedLegacyIOS = false, nextWarmAt = 0;
  let forceStop, nextMemoryCheckAt = Date.now() + MEMORY_CHECK_MS;
  const recycle = reason => {
    restarting = true;
    console.error(reason);
    shutdown.abort();
    child.kill('SIGTERM');
    forceStop = setTimeout(() => child.kill('SIGKILL'), 5000);
    forceStop.unref();
  };
  const signal = timeout => AbortSignal.any([shutdown.signal, AbortSignal.timeout(timeout)]);

  async function warmBundle() {
    if (warming || warmedSignedIOS && warmedLegacyIOS || shutdown.signal.aborted || Date.now() < nextWarmAt) return;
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
      const warm = async (target, variant) => {
        const loopback = new URL('http://127.0.0.1:57882');
        loopback.pathname = target.pathname;
        loopback.search = target.search;
        const bundle = await fetch(loopback, {
          headers: {accept: 'application/javascript'}, signal: signal(300000),
        });
        if (!bundle.ok || !bundle.body) throw Error('Bundle unavailable');
        let bytes = 0;
        for await (const chunk of bundle.body) bytes += chunk.byteLength;
        if (!bytes) throw Error('Empty development bundle');
        console.info(`Dev Metro ${variant} bundle ready: ${bytes} bytes in ${Date.now() - started} ms`);
      };
      if (!warmedSignedIOS) {
        // Match the signed native loader's complete, non-HMR launch bundle.
        const signed = new URL(url);
        const flags = {lazy: 'false', dev: 'false', hot: 'false', modulesOnly: 'false', runModule: 'true'};
        for (const key of Object.keys(flags)) signed.searchParams.delete(key);
        for (const [key, value] of Object.entries(flags)) signed.searchParams.append(key, value);
        await warm(signed, 'signed iOS');
        warmedSignedIOS = true;
      }
      if (!warmedLegacyIOS) {
        await warm(url, 'legacy iOS');
        warmedLegacyIOS = true;
      }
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
      // The native compatibility proof reads its source inputs twice on each GET.
      // Establish the packager identity once, then check the same Metro status
      // middleware by its project-root header without allocating those buffers.
      const response = await fetch('http://127.0.0.1:57882/status', {
        method: verifiedProjectRoot ? 'HEAD' : 'GET', signal: signal(15000),
      });
      if (!response.ok) throw Error('Metro not ready');
      const projectRoot = response.headers.get('x-react-native-project-root');
      if (verifiedProjectRoot) {
        if (projectRoot !== verifiedProjectRoot) throw Error('Metro project changed');
      } else {
        if ((await response.text()).trim() !== 'packager-status:running') throw Error('Metro not ready');
        verifiedProjectRoot = projectRoot;
      }
      failures = 0;
      void warmBundle();
      if (process.platform === 'darwin' && child.pid && Date.now() >= nextMemoryCheckAt) {
        nextMemoryCheckAt = Date.now() + MEMORY_CHECK_MS;
        const used = await treeFootprintMb(child.pid);
        if (used > MAX_FOOTPRINT_MB && !restarting && !shutdown.signal.aborted)
          recycle(`Dev Metro tree footprint ${Math.round(used)} MB exceeds ${MAX_FOOTPRINT_MB} MB; recycling its owned child`);
      }
    } catch {
      // Cold startup may take minutes. Slow bundle generation alone must never
      // trigger a restart; only a repeatedly unresponsive HTTP server does.
      if (!shutdown.signal.aborted && Date.now() - startedAt >= 300000 && ++failures >= 4) {
        recycle('Dev Metro HTTP server unresponsive; restarting its owned child');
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
