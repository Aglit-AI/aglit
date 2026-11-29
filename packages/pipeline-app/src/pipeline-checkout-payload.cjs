'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

function inspectWindowsCheckoutPayload(directory, { deadline, localAppData = process.env.LOCALAPPDATA, spawn = spawnSync } = {}) {
  const windowsPath = path.win32;
  const isLocal = value => typeof value === 'string' && /^[a-z]:\\/i.test(value) && windowsPath.normalize(value) === value;
  if (!isLocal(directory) || windowsPath.basename(directory) !== 'source' || !isLocal(localAppData) ||
      !Number.isFinite(deadline) || Date.now() >= deadline) throw Error('Bound Windows checkout inspection required');
  const binary = windowsPath.join(localAppData, 'Aglit Storage Budget', 'storage-budget.exe');
  const run = spawn(binary, ['--inspect-pipeline-checkout', directory], {
    encoding: 'utf8', timeout: Math.max(1, Math.min(95_000, Math.ceil(deadline - Date.now()))),
    stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024, windowsHide: true,
  });
  if (run.error || run.status !== 0 || Date.now() >= deadline) throw Error('Native Windows checkout inspection unavailable or refused');
  const result = JSON.parse(run.stdout);
  if (result?.kind !== 'pipeline-checkout-inspection-v1' ||
      !Number.isSafeInteger(result.entries) || result.entries < 1 || result.entries > 250_000 ||
      !Number.isSafeInteger(result.allocatedBytesUpperBound) || result.allocatedBytesUpperBound < 0 ||
      typeof result.fingerprint !== 'string' || !/^[a-f0-9]{64}$/u.test(result.fingerprint)) {
    throw Error('Invalid native Windows checkout inspection');
  }
  return { entries: result.entries, allocatedBytesUpperBound: BigInt(result.allocatedBytesUpperBound), fingerprint: result.fingerprint };
}

function inspectCheckoutPayload(directory, { deadline, maxEntries = 250_000, requirePrivateOwner = false } = {}) {
  if (process.platform === 'win32') return inspectWindowsCheckoutPayload(directory, { deadline });
  if (process.platform !== 'darwin') throw Error('Native checkout measurement required');
  if (!path.isAbsolute(directory) || path.normalize(directory) !== directory ||
      path.basename(directory) !== 'source' || !Number.isFinite(deadline) ||
      !Number.isSafeInteger(maxEntries) || maxEntries < 1) throw Error('Bound checkout inspection required');
  if (fs.realpathSync.native(directory) !== directory) throw Error('Checkout path is redirected');
  const root = fs.lstatSync(directory, { bigint: true });
  if (!root.isDirectory() || root.isSymbolicLink()) throw Error('Original checkout directory required');
  const receiptPath = path.join(path.dirname(directory), 'source-owner.json');
  const receipt = fs.lstatSync(receiptPath, { bigint: true });
  if (!receipt.isFile() || receipt.nlink !== 1n || receipt.dev !== root.dev) throw Error('Original checkout receipt required');
  const owner = requirePrivateOwner ? BigInt(process.geteuid()) : null;
  function verifyOwner(metadata) {
    if (owner !== null && (metadata.uid !== owner || (!metadata.isSymbolicLink() && (metadata.mode & 0o022n) !== 0n))) {
      throw Error('Checkout entry is not privately owned by the worker');
    }
  }
  if (requirePrivateOwner) {
    const parent = fs.lstatSync(path.dirname(directory), { bigint: true });
    if (!parent.isDirectory() || parent.dev !== root.dev) throw Error('Original checkout parent required');
    verifyOwner(parent);
    verifyOwner(receipt);
  }

  const fingerprint = createHash('sha256');
  let entries = 0;
  let allocatedBytes = 0n;
  function record(relative, metadata, link = '') {
    fingerprint.update(JSON.stringify([relative, link, ...[
      metadata.dev, metadata.ino, metadata.mode, metadata.uid, metadata.gid,
      metadata.nlink, metadata.size, metadata.blocks, metadata.mtimeNs, metadata.ctimeNs,
    ].map(String)]) + '\n');
  }
  record('../source-owner.json', receipt);
  const pending = [[directory, '']];
  while (pending.length) {
    if (++entries > maxEntries || Date.now() >= deadline) throw Error('Checkout inspection budget exceeded');
    const [entry, relative] = pending.pop();
    const metadata = fs.lstatSync(entry, { bigint: true });
    if (metadata.dev !== root.dev || (!relative && metadata.ino !== root.ino)) throw Error('Checkout filesystem identity changed');
    verifyOwner(metadata);
    if (metadata.isSymbolicLink()) {
      record(relative, metadata, fs.readlinkSync(entry));
      continue;
    }
    if (!metadata.isDirectory() && !metadata.isFile()) throw Error('Unsupported checkout entry');
    record(relative, metadata);
    if (metadata.isFile()) {
      if (metadata.nlink === 1n) allocatedBytes += metadata.blocks * 512n;
      continue;
    }
    const children = [];
    const handle = fs.opendirSync(entry);
    try {
      let child;
      while ((child = handle.readSync()) !== null) {
        if (entries + pending.length + children.length >= maxEntries || Date.now() >= deadline) {
          throw Error('Checkout inspection budget exceeded');
        }
        children.push(child.name);
      }
    } finally {
      handle.closeSync();
    }
    for (const name of children.sort().reverse()) pending.push([path.join(entry, name), path.join(relative, name)]);
  }
  return { entries, allocatedBytes, fingerprint: fingerprint.digest('hex') };
}

function removeCheckoutPayload(directory, { deadline, fingerprint, authorize } = {}) {
  if (typeof authorize !== 'function' || typeof fingerprint !== 'string') throw Error('Bound checkout removal required');
  const payload = inspectCheckoutPayload(directory, { deadline, requirePrivateOwner: true });
  if (payload.fingerprint !== fingerprint || authorize() !== true || Date.now() >= deadline) {
    throw Error('Checkout custody or payload changed');
  }
  fs.rmSync(path.toNamespacedPath(directory), { recursive: true });
  return payload;
}

module.exports = { inspectCheckoutPayload, inspectWindowsCheckoutPayload, removeCheckoutPayload };
