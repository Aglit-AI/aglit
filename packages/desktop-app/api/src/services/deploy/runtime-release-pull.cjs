'use strict';
const { gitFeed, fetchRuntimeGit } = require('./runtime-release-git.cjs');
// Owned by the stable guest supervisor, independently of application health.
function startRuntimePull(options) {
  gitFeed(options.feedUrl);
  let closed = false, busy = false, retryAfter = 0;
  const abort = new AbortController();
  const check = async () => {
    if (closed || busy || Date.now() < retryAfter) return;
    busy = true;
    try {
      const current = options.current();
      if (!current || current.transitioning) return;
      const started = Date.now();
      const staged = await fetchRuntimeGit({ feedUrl: options.feedUrl, publicKey: options.publicKey,
        profileRoot: options.profileRoot, baseline: current.baseline, currentSource: current.buildInfo?.gitCommit, nativeRoot: options.nativeRoot, directory: options.directory, reclaim: options.reclaim, signal: abort.signal, deferMaintenance: true });
      const source = staged.manifest.source;
      if (source === current.buildInfo?.gitCommit) return;
      const created = Date.parse(staged.manifest.buildInfo.createdAt), previous = Date.parse(current.buildInfo?.createdAt || '');
      if (!Number.isFinite(created) || !Number.isFinite(previous) || created <= previous) throw Error('Automatic downgrade rejected; use explicit rollback');
      if (closed || options.current()?.generationId !== current.generationId) throw Error('Runtime owner changed during fetch');
      await options.promote(staged.root, current.generationId, source);
      options.report?.({ state: 'serving', source, elapsedMs: Date.now() - started,
        applicationBytes: staged.applicationBytes, gitCacheBytes: staged.cacheBytes });
      // Repacking is footprint maintenance, not serving readiness. Keep this
      // pull busy until it finishes, but do not defer a verified update for it.
      if (!closed && staged.maintainCache) {
        try { await staged.maintainCache(); }
        catch (error) {
          if (!closed) options.report?.({ state: 'maintenance-deferred', source,
            reason: String(error.message).slice(0, 300) });
        }
      }
    } catch (error) {
      retryAfter = Date.now() + 120000;
      if (!closed) options.report?.({ state: 'deferred', reason: String(error.message).slice(0, 300) });
    } finally { busy = false; }
  };
  const timer = setInterval(() => { void check(); }, 30000); timer.unref?.();
  void check();
  return { check, close() { closed = true; abort.abort(); clearInterval(timer); } };
}
module.exports = { startRuntimePull };
