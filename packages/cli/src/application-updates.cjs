'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const installation = require('./installation.cjs');
const { control } = require('./control.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const ARCHIVE_RETENTION = 2, ARCHIVE_MIN_AGE_MS = 60 * 60 * 1000;

// Each update leaves a ~60 MB archive here and nothing removed them. No activation is
// pending at this point, so keep the current archive plus the newest few for diagnosis.
function pruneApplicationArchives(directory, current) {
  let archives;
  try {
    archives = fs.readdirSync(directory).filter(name => /^[a-f0-9]{64}\.runtime\.gz$/.test(name))
      .map(name => path.join(directory, name)).filter(file => file !== current)
      .map(file => ({ file, mtimeMs: fs.statSync(file).mtimeMs })).sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch (error) {
    console.warn(`Application archive retention skipped: ${error.message}`);
    return;
  }
  const cutoff = Date.now() - ARCHIVE_MIN_AGE_MS;
  for (const { file, mtimeMs } of archives.slice(ARCHIVE_RETENTION)) {
    if (mtimeMs > cutoff) continue;
    try { fs.unlinkSync(file); }
    catch (error) { if (error.code !== 'ENOENT') console.warn(`Could not remove old application archive ${path.basename(file)}: ${error.message}`); }
  }
}

async function applyApplication(archive) {
  if (process.platform !== 'darwin' && !(process.platform === 'win32' && process.arch === 'x64' &&
      installation.environment.name === 'staging' && !installation.development && !installation.miniComputer))
    throw Error('Signed application updates require an enrolled Mac Desktop or Windows Staging installation');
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
  if (!before.supported || process.platform === 'win32' && (before.windowsStagingApplicationVersion !== 1 ||
      !/^[a-f0-9]{64}$/.test(before.runtimeReleaseKeyId || ''))) throw Error('Install the native migration release before applying signed JavaScript updates');
  if (process.platform === 'win32' && (!original.running || !Number.isSafeInteger(original.pid) || original.pid <= 0 ||
      !original.deviceId || !original.email || before.source !== original.applicationSource))
    throw Error('Start the original enrolled Windows Staging Desktop before applying an application update');
  if (before.activationPending)
    throw Error('A previous application activation is awaiting acceptance or rollback on the next normal startup');
  const directory = path.join(installation.profile, 'deploy/application-updates');
  if (process.platform === 'win32') {
    installation.privateDirectory(installation.profile);
    for (const child of [path.dirname(directory), directory]) {
      try { fs.mkdirSync(child); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      installation.privateDirectory(child, { protectInherited: true });
    }
  } else fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  installation.canonical(directory);
  const file = path.join(directory, hash + '.runtime.gz');
  try { fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  pruneApplicationArchives(directory, file);
  const prepared = await control(config, 'application-prepare', { archive_sha256: hash });
  if (!prepared.prepared || !/^[a-f0-9]{40}$/.test(prepared.source || '')) throw Error('Application preparation was not acknowledged');
  const expectedSource = process.platform === 'win32' ? process.env.AGLIT_PIPELINE_SOURCE_COMMIT : undefined;
  if (expectedSource !== undefined && prepared.source !== expectedSource)
    throw Error('Prepared application source differs from the Windows Staging Pipeline source');
  if (prepared.source === before.source) return { updated: false, source: before.source, nativeUpdated: false };
  // Older Desktop builds activate by relaunching without checking guest custody.
  const hold = require('./updates.cjs').guestRestartHold(installation.readInstallation(), original.pid);
  if (hold) return { updated: false, deferred: true, reason: hold, source: before.source };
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
      if (current.pid !== original.pid && current.running && current.applicationSource === before.source &&
          application.source === before.source && application.activationPending === false)
        return { updated: false, rolledBack: true, source: before.source };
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
