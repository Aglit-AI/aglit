'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Diagnostic evidence only: no receipt, event or local file grants update admission.
// Keep one small, private journal per original application profile.
const MAX_BYTES = 64 * 1024;
const repositories = new Set(['desktop-app-release', 'desktop-app-release-canary', 'host-app-release', 'host-app-release-canary'].map(name => 'https://github.com/Aglit-AI/' + name));
const triggers = new Set(['startup', 'interval', 'manual']);
const outcomes = new Set(['started', 'current', 'available', 'unavailable', 'not-serving', 'busy', 'owner-unavailable']);
let pending = Promise.resolve();
let queued = 0;

function writePublicUpdatePollEvent(profile, value) {
  if (queued >= 32) return Promise.resolve();
  queued++;
  const write = async () => {
    if (typeof profile !== 'string' || !path.isAbsolute(profile) || !value ||
        !['desktop-app', 'host-app'].includes(value.package) ||
        !(repositories.has(value.repository) && value.repository.includes('/' + value.package + '-release') || value.repository === null && value.outcome === 'owner-unavailable') ||
        !triggers.has(value.trigger) || !outcomes.has(value.outcome) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.cycleId) || !Number.isSafeInteger(value.scheduledAt) ||
        !Number.isSafeInteger(value.startedAt) || !Number.isSafeInteger(value.completedAt) && value.completedAt !== undefined ||
        !/^\d+\.\d+\.\d+$/.test(value.installedVersion)) return;
    const source = candidate => typeof candidate === 'string' && /^[0-9a-f]{40}$/.test(candidate) ? candidate : null;
    const event = {
      schemaVersion: 1, scope: 'public-receipt-lookup', package: value.package, cycleId: value.cycleId, trigger: value.trigger,
      automatic: value.trigger !== 'manual', intervalMs: 300000,
      scheduledAt: value.scheduledAt, startedAt: value.startedAt,
      ...(value.completedAt === undefined ? {} : { completedAt: value.completedAt }),
      pid: process.pid, installedVersion: value.installedVersion, installedSourceCommit: source(value.installedSourceCommit),
      repository: value.repository, outcome: value.outcome,
      ...(typeof value.receiptVersion === 'string' && /^\d+\.\d+\.\d+$/.test(value.receiptVersion) ? { receiptVersion: value.receiptVersion } : {}),
      ...(source(value.receiptSourceCommit) ? { receiptSourceCommit: value.receiptSourceCommit } : {}),
      ...(typeof value.receiptSha256 === 'string' && /^[0-9a-f]{64}$/.test(value.receiptSha256) ? { receiptSha256: value.receiptSha256 } : {}),
      ...(Number.isInteger(value.httpStatus) && value.httpStatus >= 100 && value.httpStatus <= 599 ? { httpStatus: value.httpStatus } : {}),
    };
    const directory = await fs.promises.lstat(profile);
    if (!directory.isDirectory() || directory.isSymbolicLink() || path.resolve(await fs.promises.realpath(profile)) !== path.resolve(profile)) return;
    const file = path.join(profile, 'public-update-poll.jsonl');
    const handle = await fs.promises.open(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0), 0o600);
    try {
      const held = await handle.stat(), named = await fs.promises.lstat(file);
      if (!held.isFile() || named.isSymbolicLink() || held.nlink !== 1 || named.dev !== held.dev || named.ino !== held.ino ||
          process.platform !== 'win32' && (held.uid !== process.getuid() || (held.mode & 0o077) !== 0)) return;
      const line = Buffer.from(JSON.stringify(event) + '\n');
      if (held.size + line.length > MAX_BYTES) await handle.truncate(0);
      await handle.writeFile(line);
    } finally { await handle.close(); }
  };
  // Preserve each process's start/end ordering. Recorder failure never changes update policy.
  pending = pending.then(write, write).catch(() => {}).finally(() => { queued--; });
  return pending;
}

module.exports = { writePublicUpdatePollEvent };
