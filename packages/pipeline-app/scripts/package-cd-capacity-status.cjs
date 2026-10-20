'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const storage = require('./package-cd-storage.cjs');

function privateState(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory) !== directory || stat.uid !== process.getuid() || stat.mode & 0o077) throw Error('Private Package CD status state required');
}
function acquireStatusLock(stateDirectory) {
  privateState(stateDirectory);
  const file = path.join(stateDirectory, 'runner-lock.sqlite');
  try { fs.closeSync(fs.openSync(file, 'wx', 0o600)); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = fs.lstatSync(file);
  // Older canonical coordinators create this file with their ordinary umask;
  // the owner-private state directory remains the enclosing access boundary.
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.mode & 0o022 || fs.realpathSync(file) !== file) throw Error('Original Package CD runner lock required');
  const database = new DatabaseSync(file);
  try { database.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE'); }
  catch (error) {
    database.close();
    if (Number.isInteger(error.errcode) && [5, 6].includes(error.errcode & 255) || /^(?:SQLITE_BUSY|SQLITE_LOCKED)$/.test(error.code || '')) return undefined;
    throw error;
  }
  return database;
}

/** Status-only capacity fallback, after normal dispatch admission was refused.
 * publish must only read committed state, refresh read-only gates/recovery, and
 * write the existing public status report. It must not reconcile journals,
 * observe/fetch source, claim intents, change target state or run commands.
 * The real singleton runner lock excludes a simultaneous mutating coordinator.
 * Actual package commands retain their unchanged storage.run guards/watchers. */
async function runCapacityStatus({ config, publish, watch = false, shouldStop = () => false }) {
  if (process.platform !== 'darwin' || !config || !path.isAbsolute(config.stateDirectory || '') || path.resolve(config.stateDirectory) !== config.stateDirectory ||
      !Number.isInteger(config.intervalSeconds) || config.intervalSeconds < 15 || config.intervalSeconds > 3600 || !Array.isArray(config.targets) ||
      typeof publish !== 'function' || typeof shouldStop !== 'function' || typeof watch !== 'boolean') throw Error('Canonical Mac Package CD status configuration required');
  // Match the outer dispatch reservation's exact admission path, including
  // inventory failure; a different path must not create a ready/reject loop.
  const target = config.targets[0];
  if (!target || !path.isAbsolute(target.directory || '')) throw Error('Original native Package CD status target required');
  const lock = acquireStatusLock(config.stateDirectory);
  if (!lock) return { owned: false, capacityReady: false, attempted: false };
  let stopping = false, attempted = false;
  const stop = () => { stopping = true; };
  const stopped = () => stopping || shouldStop();
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  try {
    do {
      if (stopped()) break;
      let reason;
      try {
        storage.assertCapacity(storage.configuration(target.directory, config.stateDirectory));
        return { owned: true, capacityReady: true, attempted };
      } catch (error) {
        if (!error.capacityReason) throw error;
        reason = /^[a-z][a-z0-9-]{0,63}$/.test(error.capacityReason) ? error.capacityReason : 'inventory';
      }
      // A report outage cannot authorize or replay a release. Keep the existing
      // report untouched and try its next normal heartbeat while capacity waits.
      attempted = true;
      try { await publish({ capacityReason: reason }); }
      catch { console.error('Package CD capacity status unavailable; no release work started.'); }
      if (!watch) break;
      for (let seconds = 0; seconds < config.intervalSeconds && !stopped(); seconds++) await new Promise(resolve => setTimeout(resolve, 1000));
    } while (!stopped());
    return { owned: true, capacityReady: false, attempted };
  } finally {
    process.off('SIGTERM', stop); process.off('SIGINT', stop);
    lock.close();
  }
}
module.exports = { runCapacityStatus };
