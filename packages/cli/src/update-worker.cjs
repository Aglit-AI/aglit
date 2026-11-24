'use strict';
const fs = require('node:fs'), path = require('node:path');
const updates = require('./updates.cjs'), installation = require('./installation.cjs');
const {control} = require('./control.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const config = path.join(installation.profile, 'ipc/sdk-ipc.json');
const checkInterval = (installation.environment.name === 'staging' ? 1 : 15) * 60000;
async function main() {
  const expectedPid = Number(process.argv[2]);
  if (process.argv.length !== 3 || !Number.isSafeInteger(expectedPid) || expectedPid <= 0) throw Error('Invalid updater runtime');
  installation.readInstallation(); const unlock = updates.lock(path.join(installation.root, 'updater-worker.json'));
  if (!unlock) return;
  let replacement = null;
  try {
    let nextCheck = 0, unreachableSince = null;
    for (;;) {
      if (fs.existsSync(path.join(installation.root, 'uninstalling.json')) || fs.existsSync(path.join(installation.root, 'updater-stop.json')) || !updates.state().automatic) return;
      const originalLives = updates.live(expectedPid);
      let runtime;
      try { runtime = await control(config, 'status'); }
      catch {
        // Retry a transient socket failure while the original process lives. Once it has exited,
        // wait a bounded time for a relaunched runtime before ending automatic updates.
        if (!originalLives) { unreachableSince ??= Date.now(); if (Date.now() - unreachableSince > 600000) return; }
        await delay(5000);
        continue;
      }
      unreachableSince = null;
      if (!runtime?.running) return;
      // A relaunch outside the CLI (crash recovery, a manual or scheduled start) replaces the
      // runtime without telling this worker. This installation's authenticated control socket
      // names the new runtime, so hand automatic updates to it instead of ending them.
      if (runtime.pid !== expectedPid) { if (Number.isSafeInteger(runtime.pid) && runtime.pid > 0 && updates.live(runtime.pid)) replacement = runtime.pid; return; }
      updates.rememberStatus(runtime);
      if (Date.now() >= nextCheck) {
        nextCheck = Date.now() + checkInterval;
        try {
          const result = await updates.update({cliFirst: true});
          if (result.runtimePid && result.runtimePid !== expectedPid) { replacement = result.runtimePid; return; }
          if (result.updated) { replacement = expectedPid; return; }
          if (result.deferred) nextCheck = Date.now() + 60000;
        } catch (error) {
          // Name the reason; a bare "deferred" hid a signed-out runtime for weeks.
          const reason = String(error?.message || error || 'unknown').replace(/\s+/g, ' ').slice(0, 300);
          process.stderr.write('Aglit automatic update deferred (' + reason + '); current runtime and profile preserved.\n');
        }
      }
      for (let i = 0; i < 30 && !fs.existsSync(path.join(installation.root, 'updater-stop.json')); i++) await delay(1000);
    }
  } finally {
    unlock(); if (replacement && !fs.existsSync(path.join(installation.root, 'updater-stop.json'))) updates.ensureWorker(replacement);
  }
}
main().catch(() => { process.stderr.write('Aglit updater stopped; run aglit update to inspect or retry.\n'); process.exitCode = 1; });
