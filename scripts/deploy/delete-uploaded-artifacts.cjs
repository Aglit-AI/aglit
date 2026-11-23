'use strict';
// Allen, 2026-11-22: "After upload, they should be deleted." Shared Pipeline-step
// rule: once the store/registry confirms an upload and no later step of the same
// run consumes the local artifact, delete the local payload (xcarchive, ipa,
// apk/aab, installers) and keep a small receipt for audit. Rollback uses the
// store's copy (TestFlight/App Store/Play keep every uploaded build).
const fs = require('node:fs');
const path = require('node:path');

const RECEIPT = 'uploaded-artifacts-deleted.json';

function allocated(target) {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink()) return 0;
  if (!stat.isDirectory()) return (stat.blocks || 0) * 512;
  let total = 0;
  for (const entry of fs.readdirSync(target)) total += allocated(path.join(target, entry));
  return total;
}

function owned(stat) {
  return typeof process.getuid !== 'function' || stat.uid === process.getuid();
}

// directory: the run's own output directory. payloads: names or absolute paths
// inside it. upload: what confirmed the upload (store, ids, sha256), recorded.
function deleteUploadedArtifacts({ directory, payloads, upload, log = line => console.log(line) }) {
  const root = fs.realpathSync(directory);
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || !owned(rootStat)) throw Error('Owned run output directory required');
  const removed = [], skipped = [];
  for (const payload of new Set(payloads)) {
    if (typeof payload !== 'string' || !payload) continue;
    const target = path.resolve(root, payload);
    if (!target.startsWith(root + path.sep) || path.basename(target) === RECEIPT) { skipped.push({ path: payload, reason: 'outside-run-output' }); continue; }
    let stat;
    try { stat = fs.lstatSync(target); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (stat.isSymbolicLink() || !owned(stat)) { skipped.push({ path: path.relative(root, target), reason: 'not-owned-payload' }); continue; }
    try {
      const bytes = allocated(target);
      fs.rmSync(target, { recursive: true, force: false, maxRetries: 2 });
      removed.push({ path: path.relative(root, target), bytes });
    } catch (error) {
      skipped.push({ path: path.relative(root, target), reason: error.code || 'removal-failed' });
    }
  }
  const file = path.join(root, RECEIPT);
  let previous = [];
  try { previous = JSON.parse(fs.readFileSync(file, 'utf8')).removed || []; } catch { /* First deletion for this run. */ }
  const receipt = {
    kind: 'aglit-uploaded-artifacts-deleted-v1', deletedAt: new Date().toISOString(), upload,
    removed: [...previous, ...removed], bytes: [...previous, ...removed].reduce((sum, row) => sum + (row.bytes || 0), 0),
    ...(skipped.length ? { skipped } : {}),
  };
  fs.writeFileSync(file + '.partial', JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(file + '.partial', file);
  log(JSON.stringify({ kind: 'aglit-uploaded-artifacts-deleted-v1', directory: root, removed: removed.length, bytes: removed.reduce((s, r) => s + r.bytes, 0), skipped: skipped.length }));
  return receipt;
}

function deletedAfterUpload(directory) {
  try { return JSON.parse(fs.readFileSync(path.join(directory, RECEIPT), 'utf8')).kind === 'aglit-uploaded-artifacts-deleted-v1'; }
  catch { return false; }
}

module.exports = { deleteUploadedArtifacts, deletedAfterUpload, RECEIPT };
