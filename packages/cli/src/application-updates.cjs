'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const installation = require('./installation.cjs');
const { control } = require('./control.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function applyApplication(archive) {
  if (process.platform !== 'darwin') throw Error('Signed application updates require an enrolled Mac Desktop release');
  const unlock = require('./updates.cjs').lock(path.join(installation.root, 'updating.lock'));
  if (!unlock) return { updated: false, updating: true };
  try { return await activateApplication(archive); } finally { unlock(); }
}
async function activateApplication(archive) {
  if (typeof archive !== 'string' || !path.isAbsolute(archive)) throw Error('Use an absolute signed application archive path');
  installation.canonical(archive);
  const descriptor = fs.openSync(archive, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let bytes;
  try {
    const before = fs.fstatSync(descriptor);
    if (!before.isFile() || before.nlink !== 1 || before.size < 1 || before.size > 128 * 1024 ** 2)
      throw Error('Bounded signed application archive required');
    bytes = Buffer.alloc(before.size);
    const length = fs.readSync(descriptor, bytes, 0, bytes.length, 0);
    const after = fs.fstatSync(descriptor);
    if (length !== bytes.length || ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].some(key => before[key] !== after[key]))
      throw Error('Application archive changed');
  } finally {
    fs.closeSync(descriptor);
  }
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  const config = path.join(installation.profile, 'ipc/sdk-ipc.json');
  const original = await control(config, 'status');
  const before = await control(config, 'application-status');
  if (!before.supported) throw Error('Install the native migration release before applying signed JavaScript updates');
  const directory = path.join(installation.profile, 'deploy/application-updates');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  installation.canonical(directory);
  const file = path.join(directory, hash + '.runtime.gz');
  try { fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const prepared = await control(config, 'application-prepare', { archive_sha256: hash });
  if (!prepared.prepared || !/^[a-f0-9]{40}$/.test(prepared.source || '')) throw Error('Application preparation was not acknowledged');
  if (prepared.source === before.source) return { updated: false, source: before.source, nativeUpdated: false };
  const activated = await control(config, 'application-activate', { archive_sha256: hash });
  if (activated.busy) return { updated: false, deferred: true, reason: 'active-runtime-work', source: before.source };
  if (!activated.activated) throw Error('Application activation was not acknowledged');
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    await delay(500);
    try {
      const current = await control(config, 'status'), application = await control(config, 'application-status');
      if (current.pid === original.pid && current.applicationSource === before.source &&
          application.source === before.source && application.activationPending === false)
        return { updated: false, deferred: true, reason: 'active-runtime-work', source: before.source };
      if (current.pid !== original.pid && current.running && current.applicationSource === prepared.source && application.source === prepared.source &&
          ['deviceId', 'email', 'enabled', 'provider'].every(key => current[key] === original[key])) {
        const accepted = await control(config, 'application-accept', { source: prepared.source });
        if (accepted.accepted && accepted.source === prepared.source && accepted.pid === current.pid)
          return { updated: true, source: application.source, nativeUpdated: false, nativeVersion: current.version, runtimePid: current.pid };
      }
    } catch { /* The original owned process is restarting; retain its profile. */ }
  }
  throw Error('Signed application restart has not restored the original device/account; activation needs recovery');
}
module.exports = { applyApplication };
