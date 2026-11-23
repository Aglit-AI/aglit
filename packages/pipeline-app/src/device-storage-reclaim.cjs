'use strict';
// Before a Pipeline step records a disk capacity wait, run the device-owned
// storage collector once (scripts/dev/disposable-build-storage-budget.py) so the
// wait can clear instead of re-admitting against an unchanged disk forever.
// Policy and protections live in the collector; see
// docs/development/disposable-build-storage.md. No cloud state is involved.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PYTHON = '/usr/bin/python3';
const RELATIVE = 'scripts/dev/disposable-build-storage-budget.py';
const installedPath = () => path.join(os.homedir(), 'Library/Application Support/Aglit Storage Budget/storage-budget.py');

function policyVersion(file) {
  try {
    const match = /^VERSION = ([0-9]+)$/m.exec(fs.readFileSync(file, 'utf8'));
    return match ? Number(match[1]) : 1;
  } catch { return 0; }
}

function reclaimForCapacityWait({ sourceRoots = [], log = () => {}, timeoutMs = 5 * 60 * 1000, spawn = spawnSync } = {}) {
  if (process.platform !== 'darwin' || process.env.AGLIT_STORAGE_RECLAIM === '0' || !fs.existsSync(PYTHON)) return null;
  const installed = installedPath();
  const source = [...sourceRoots, path.resolve(__dirname, '../../..')]
    .filter(root => typeof root === 'string' && path.isAbsolute(root))
    .map(root => path.join(root, RELATIVE))
    .filter(file => policyVersion(file) > 0)
    .sort((a, b) => policyVersion(b) - policyVersion(a))[0];
  // Adopt a newer collector policy from Pipeline source, so the 15-minute
  // LaunchAgent never keeps running a stale copy after a policy change.
  if (source && policyVersion(source) > policyVersion(installed)) {
    const install = spawn(PYTHON, [source, '--install'], { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] });
    log(JSON.stringify({ kind: 'device-storage-collector-install-v1', exitCode: install.status, version: policyVersion(source) }));
  }
  const script = fs.existsSync(installed) ? installed : source;
  if (!script) return null;
  const run = spawn(PYTHON, [script, '--pressure'], { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 4 << 20 });
  let report = null;
  try { report = JSON.parse(String(run.stdout || '').trim().split('\n').pop()); } catch { /* Reported as unavailable below. */ }
  const removed = Array.isArray(report?.results) ? report.results.filter(row => row?.state === 'removed') : [];
  const summary = {
    kind: 'device-storage-reclaim-v1',
    exitCode: run.status,
    state: report?.state || (report ? 'collected' : 'unavailable'),
    removed: removed.length,
    netFreeBytes: Number.isSafeInteger(report?.netFreeBytes) ? report.netFreeBytes : null,
  };
  log(JSON.stringify(summary));
  return summary;
}

module.exports = { reclaimForCapacityWait, policyVersion };
