'use strict';
const fs = require('node:fs'), path = require('node:path');
const updates = require('./updates.cjs'), installation = require('./installation.cjs');
const {control} = require('./control.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const config = path.join(installation.profile, 'ipc/sdk-ipc.json');
const checkInterval = (installation.environment.name === 'staging' ? 1 : 15) * 60000;
// Written by the runtime (computer-use-update.ts) just before it quits for an update.
const restartFile = path.join(installation.root, 'update-restart.json');
const RELAUNCH_GRACE_MS = 15000, RELAUNCH_RETRY_MS = 60000;
function updateRestart() {
  try {
    const value = updates.privateJson(restartFile);
    return value?.kind === 'aglit-computer-use-update-restart-v1' && Number.isSafeInteger(value.pid) ? value : null;
  } catch { return null; }
}
function clearUpdateRestart(pid) {
  const value = updateRestart();
  if (value && value.pid !== pid) try { fs.unlinkSync(restartFile); } catch { /* Already cleared. */ }
}
// The runtime left for an update and no CLI brought it back (the requesting CLI
// timed out, or ran inside the runtime it retired). Do what `aglit ui` does:
// apply the staged update or settle an interrupted one, start Desktop, then hand
// automatic updates to the new runtime.
async function relaunchAfterUpdateRestart(expectedPid) {
  const note = message => process.stderr.write('Aglit Desktop ' + expectedPid + ' left for an update and was not relaunched; ' + message + '\n');
  let recovered = {};
  try { recovered = await updates.recoverActivation(); }
  catch (error) { note('staged update not applied (' + String(error?.message || error).replace(/\s+/g, ' ').slice(0, 300) + ')'); }
  // Another CLI holds the update lock and owns this activation; keep waiting.
  if (recovered?.updating) return null;
  try { if (updates.runtimeStopped(installation.readInstallation())) installation.start(); }
  catch (error) { note('start failed (' + String(error?.message || error).replace(/\s+/g, ' ').slice(0, 300) + ')'); return null; }
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    try {
      const runtime = await control(config, 'status');
      if (runtime?.running && Number.isSafeInteger(runtime.pid) && runtime.pid !== expectedPid && updates.live(runtime.pid)) {
        clearUpdateRestart(runtime.pid);
        note('relaunched as ' + runtime.pid + ' (Desktop ' + (runtime.version || installation.readInstallation().version) + ').');
        return runtime.pid;
      }
    } catch { /* The relaunched runtime is still restoring its account and providers. */ }
    await delay(1000);
  }
  note('the relaunched Desktop did not answer within 2 minutes; retrying.');
  return null;
}
async function main() {
  const expectedPid = Number(process.argv[2]);
  if (process.argv.length !== 3 || !Number.isSafeInteger(expectedPid) || expectedPid <= 0) throw Error('Invalid updater runtime');
  installation.readInstallation(); const unlock = updates.lock(path.join(installation.root, 'updater-worker.json'));
  if (!unlock) return;
  let replacement = null;
  try {
    let nextCheck = 0, unreachableSince = null, nextRelaunch = 0;
    for (;;) {
      if (fs.existsSync(path.join(installation.root, 'uninstalling.json')) || fs.existsSync(path.join(installation.root, 'updater-stop.json')) || !updates.state().automatic) return;
      const originalLives = updates.live(expectedPid);
      let runtime;
      try { runtime = await control(config, 'status'); }
      catch {
        // Retry a transient socket failure while the original process lives. Once it has exited,
        // wait a bounded time for a relaunched runtime before ending automatic updates.
        if (!originalLives) {
          unreachableSince ??= Date.now();
          // A runtime that left for an update always comes back: after a grace for
          // the CLI that asked, this worker relaunches it.
          if (updateRestart()?.pid === expectedPid && Date.now() - unreachableSince >= RELAUNCH_GRACE_MS && Date.now() >= nextRelaunch) {
            nextRelaunch = Date.now() + RELAUNCH_RETRY_MS;
            const pid = await relaunchAfterUpdateRestart(expectedPid);
            if (pid) { replacement = pid; return; }
          }
          if (Date.now() - unreachableSince > 600000) return;
        }
        await delay(5000);
        continue;
      }
      unreachableSince = null;
      if (!runtime?.running) return;
      // A record left by an earlier runtime is settled once another one answers.
      clearUpdateRestart(runtime.pid);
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
