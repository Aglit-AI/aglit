'use strict';
const fs = require('node:fs'), path = require('node:path');
const {performance} = require('node:perf_hooks');
const updates = require('./updates.cjs'), installation = require('./installation.cjs');
const {control} = require('./control.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
// An unreadable process counts as running: only a confirmed exit ends the wait early.
function exited(pid) { try { return !updates.live(pid); } catch { return false; } }
function errorReason(error) {
  return String(error?.message || error || 'unknown').replace(/\s+/g, ' ').slice(0, 300);
}
// stderr is updater.log: every line says when it happened.
const log = message => process.stderr.write(new Date().toISOString() + ' ' + message + '\n');
function reportDeferred(error) {
  log('Aglit automatic update deferred (' + errorReason(error) + '); current runtime and profile preserved.');
}
const config = path.join(installation.profile, 'ipc/sdk-ipc.json');
const productionInterval = 15 * 60000;
const checkInterval = installation.environment.name === 'staging' ? 60000 : productionInterval;
// Written by the runtime (computer-use-update.ts) just before it quits for an update.
const restartFile = path.join(installation.root, 'update-restart.json');
const RELAUNCH_GRACE_MS = 15000, RELAUNCH_RETRY_MS = 60000;
const RELAUNCH_READY_MS = 120000, RELAUNCH_PROBE_MS = 5000;
// Written by the runtime (computer-use-update.ts recordRuntimeLiveness): 'running'
// while it is up, 'quit' from the moment it is asked to quit. A runtime that
// is gone while its record still says 'running' crashed (or was killed without
// being asked) and is started again. Every deliberate quit stays quit: the tray
// or menu Quit, a signal, logout, an update, a chat that clicks Quit. A runtime
// that writes no record (older builds, the mini computer) is never relaunched.
// A stop that bypasses quit and exit handling counts as a crash and is
// relaunched, within the cap below: kill -9, and macOS Force Quit (which sends
// the same signal). To keep the app stopped, quit it normally.
// Windows is included (2026-12-08): demo computers must come back by themselves.
// Its managed deploy/install scripts stop only managed or release-root processes,
// never a Computer Use runtime. A force stop (taskkill /F, Stop-Process -Force)
// of the runtime by hand counts as a crash, like kill -9 on macOS. An update
// that retires the runtime holds update-transaction.json, so it is never
// mistaken for a crash.
const livenessFile = path.join(installation.root, 'runtime-liveness.json');
const crashFile = path.join(installation.root, 'crash-relaunches.json');
// Long enough for a deliberate restart to answer first, short enough that a crash is a blip.
const CRASH_GRACE_MS = 4000, CRASH_WINDOW_MS = 30 * 60000, CRASH_LIMIT = 3;
function crashed(pid) {
  try {
    const value = updates.privateJson(livenessFile);
    if (['update-transaction.json', 'update-activation.json'].some(name => fs.existsSync(path.join(installation.root, name)))) return false;
    return value?.kind === 'aglit-computer-use-liveness-v1' && value.pid === pid && value.state === 'running';
  } catch { return false; }
}
// A runtime that dies on every start is not restarted forever: at most
// CRASH_LIMIT relaunches per CRASH_WINDOW_MS, counted across workers.
function recentCrashRelaunches() {
  try {
    const value = updates.privateJson(crashFile);
    return value?.kind === 'aglit-computer-use-crash-relaunches-v1' && Array.isArray(value.at)
      ? value.at.filter(at => Number.isFinite(at) && Date.now() - at < CRASH_WINDOW_MS && at <= Date.now()) : [];
  } catch { return []; }
}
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
// `admit`, when given, is asked once the update lock is free and the runtime is
// about to be started; returning false leaves it stopped.
async function relaunchAfterUpdateRestart(expectedPid, crash = false, admit = () => true) {
  const note = message => log('Aglit Desktop ' + expectedPid + (crash ? ' stopped without being asked to quit; ' : ' left for an update and was not relaunched; ') + message);
  let recovered = {};
  try { recovered = await updates.recoverActivation(); }
  catch (error) { note('staged update not applied (' + String(error?.message || error).replace(/\s+/g, ' ').slice(0, 300) + ')'); }
  // Another CLI holds the update lock and owns this activation; keep waiting.
  if (recovered?.updating) return null;
  try { if (updates.runtimeStopped(installation.readInstallation())) { if (!admit()) return null; installation.start(); } }
  catch (error) { note('start failed (' + String(error?.message || error).replace(/\s+/g, ' ').slice(0, 300) + ')'); return null; }
  const deadline = performance.now() + RELAUNCH_READY_MS;
  for (;;) {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 1) break;
    try {
      const runtime = await control(config, 'status', {}, undefined, Math.min(RELAUNCH_PROBE_MS, remaining));
      if (performance.now() < deadline && runtime?.running && Number.isSafeInteger(runtime.pid) && runtime.pid !== expectedPid && updates.live(runtime.pid)) {
        clearUpdateRestart(runtime.pid);
        note('relaunched as ' + runtime.pid + ' (Desktop ' + (runtime.version || installation.readInstallation().version) + ').');
        return runtime.pid;
      }
    } catch { /* The relaunched runtime is still restoring its account and providers. */ }
    const pause = Math.floor(deadline - performance.now());
    if (pause < 1) break;
    await delay(Math.min(1000, pause));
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
    let nextCheck = 0, diskRetry = checkInterval, unreachableSince = null, nextRelaunch = 0;
    for (;;) {
      let originalLives;
      try {
        if (fs.existsSync(path.join(installation.root, 'uninstalling.json')) || fs.existsSync(path.join(installation.root, 'updater-stop.json')) || !updates.state().automatic) return;
        originalLives = updates.live(expectedPid);
      } catch (error) {
        // A concurrent CLI activation can briefly make the updater records unreadable.
        reportDeferred(error);
        await delay(30000);
        continue;
      }
      let runtime;
      try {
        runtime = await control(config, 'status');
        if (!runtime?.running) throw Error('Desktop status is not ready');
      }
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
          } else if (crashed(expectedPid) && Date.now() - unreachableSince >= CRASH_GRACE_MS && Date.now() >= nextRelaunch) {
            nextRelaunch = Date.now() + RELAUNCH_RETRY_MS;
            const recent = recentCrashRelaunches();
            if (recent.length >= CRASH_LIMIT) {
              log('Aglit Desktop ' + expectedPid + ' stopped without being asked to quit; not relaunched again (' + recent.length + ' relaunches in the last ' + CRASH_WINDOW_MS / 60000 + ' min). Run aglit ui to start it.');
              return;
            }
            // Counted just before the start, so a start that kills this worker still
            // counts, and waiting for another CLI's update lock uses no slot. An
            // unwritable count must not start an uncounted relaunch.
            const pid = await relaunchAfterUpdateRestart(expectedPid, true, () => {
              try { updates.writeJson(crashFile, {kind: 'aglit-computer-use-crash-relaunches-v1', at: [...recentCrashRelaunches(), Date.now()]}); return true; }
              catch { return false; }
            });
            if (pid) { replacement = pid; return; }
          }
          if (Date.now() - unreachableSince > 600000) return;
        }
        await delay(5000);
        continue;
      }
      unreachableSince = null;
      // A record left by an earlier runtime is settled once another one answers.
      clearUpdateRestart(runtime.pid);
      // A relaunch outside the CLI (crash recovery, a manual or scheduled start) replaces the
      // runtime without telling this worker. This installation's authenticated control socket
      // names the new runtime, so hand automatic updates to it instead of ending them.
      if (runtime.pid !== expectedPid) { if (Number.isSafeInteger(runtime.pid) && runtime.pid > 0 && updates.live(runtime.pid)) replacement = runtime.pid; return; }
      try { updates.rememberStatus(runtime); }
      catch (error) {
        reportDeferred(error);
        await delay(30000);
        continue;
      }
      if (Date.now() >= nextCheck) {
        nextCheck = Date.now() + checkInterval;
        try {
          const result = await updates.update({cliFirst: true});
          diskRetry = checkInterval;
          if (result.runtimePid && result.runtimePid !== expectedPid) { replacement = result.runtimePid; return; }
          if (result.updated) { replacement = expectedPid; return; }
          if (result.deferred) nextCheck = Date.now() + 60000;
        } catch (error) {
          // A failed extraction can outlast the check interval. Count from
          // rollback, and keep probing Desktop liveness between attempts.
          if (error?.code === 'ENOSPC' || error?.cause?.code === 'ENOSPC') {
            nextCheck = Date.now() + diskRetry;
            log('Aglit updater ran out of disk space. Retrying in ' + diskRetry / 60000 + ' min.');
            diskRetry = Math.min(2 * diskRetry, productionInterval);
          } else {
            diskRetry = checkInterval;
          }
          reportDeferred(error);
        }
      }
      // Wake as soon as the runtime is gone instead of sleeping out the interval.
      for (let i = 0; i < 30 && !exited(expectedPid) && !fs.existsSync(path.join(installation.root, 'updater-stop.json')); i++) await delay(1000);
    }
  } finally {
    unlock(); if (replacement && !fs.existsSync(path.join(installation.root, 'updater-stop.json'))) updates.ensureWorker(replacement);
  }
}
main().catch(error => {
  log('Aglit updater stopped (' + errorReason(error) + '); run aglit update to inspect or retry.');
  process.exitCode = 1;
});
