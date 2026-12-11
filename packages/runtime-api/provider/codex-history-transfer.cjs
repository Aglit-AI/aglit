'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { normalizeNativeRolloutPath, originalWindowsRollout } = require('./codex-scoped-history.cjs');
const { validateCodexHistoryBinding } = require('./codex-history.cjs');

const MAX_HISTORY_BYTES = 64 * 1024 * 1024;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
function regular(file, root) {
  if (!path.isAbsolute(root) || fs.realpathSync(root) !== root ||
      (process.platform === 'win32' ? !originalWindowsRollout(root, file) :
        !path.resolve(file).startsWith(root + path.sep) || fs.realpathSync(file) !== file))
    throw Error('Admitted native history path required');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
    throw Error('Bounded regular native history required');
  if (stat.size > MAX_HISTORY_BYTES) throw Error('Native history exceeds the 64 MiB reassignment limit');
  return stat;
}
async function checkCodexHistoryTransfer(scope, binding) {
  await scope.assertCurrent();
  validateCodexHistoryBinding(binding, scope);
  if (!binding.rolloutPath) throw Error('Persisted native rollout required');
  return regular(normalizeNativeRolloutPath(binding.rolloutPath), scope.originalCodexHome);
}
function parseHeader(bytes) {
  const end = bytes.indexOf(10);
  if (end < 1 || end > 1024 * 1024) throw Error('Complete native history metadata required');
  const header = JSON.parse(bytes.subarray(0, end).toString('utf8'));
  if (header.type !== 'session_meta' || !uuid(header.payload?.id))
    throw Error('Native Codex session metadata required');
  return { header, end };
}
/** Call only after the source execution has released its writer. The runtime,
 * not a tool argument or saved pointer, supplies this original-owner capability.
 * `text` sends UTF-8 JSONL as-is so the outer snapshot gzip can compress it; base64
 * defeats gzip and made long chats exceed the bounded transfer. Only receivers that
 * advertise text history support get it; byte identity is still proven by sha256. */
async function exportCodexHistory(scope, binding, options = {}) {
  const before = await checkCodexHistoryTransfer(scope, binding);
  const fd = fs.openSync(normalizeNativeRolloutPath(binding.rolloutPath), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  let bytes;
  try {
    const opened = fs.fstatSync(fd);
    if (opened.ino !== before.ino || opened.dev !== before.dev) throw Error('Native history changed');
    bytes = fs.readFileSync(fd);
    const after = fs.fstatSync(fd);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs)
      throw Error('Native history writer is still active');
  } finally { fs.closeSync(fd); }
  const { header } = parseHeader(bytes);
  if (header.payload.id !== binding.threadId) throw Error('Native thread identity changed');
  await scope.assertCurrent();
  if (options.text) {
    const text = bytes.toString('utf8');
    if (Buffer.from(text, 'utf8').equals(bytes))
      return { version: 1, sourceThreadId: binding.threadId, sha256: sha(bytes), text };
  }
  return { version: 1, sourceThreadId: binding.threadId, sha256: sha(bytes), bytes: bytes.toString('base64') };
}
/** Install an independent fork into a freshly admitted destination chat home.
 * Only native history is transferred; credentials, settings, SQLite and leases
 * remain on their original devices. Body events remain byte-for-byte intact. */
async function importCodexHistory(scope, snapshot, threadId) {
  await scope.assertCurrent();
  if (!uuid(threadId) || !snapshot || snapshot.version !== 1 || !uuid(snapshot.sourceThreadId) ||
      threadId === snapshot.sourceThreadId || !/^[a-f0-9]{64}$/.test(snapshot.sha256) ||
      (typeof snapshot.text === 'string' ? snapshot.bytes !== undefined || snapshot.text.length > MAX_HISTORY_BYTES
        : typeof snapshot.bytes !== 'string' || snapshot.bytes.length > Math.ceil(MAX_HISTORY_BYTES / 3) * 4))
    throw Error('Invalid native history transfer');
  const bytes = typeof snapshot.text === 'string' ? Buffer.from(snapshot.text, 'utf8') : Buffer.from(snapshot.bytes, 'base64');
  if (!bytes.length || bytes.length > MAX_HISTORY_BYTES || sha(bytes) !== snapshot.sha256)
    throw Error('Native history transfer integrity failure');
  const { header, end } = parseHeader(bytes);
  if (header.payload.id !== snapshot.sourceThreadId) throw Error('Native transfer thread mismatch');
  // Do not rewrite IDs inside messages/tool results. Those are historical facts.
  const metadata = { ...header, payload: { ...header.payload, id: threadId, forked_from_id: snapshot.sourceThreadId } };
  const fork = Buffer.concat([Buffer.from(JSON.stringify(metadata) + '\n'), bytes.subarray(end + 1)]);
  const date = new Date(header.payload.timestamp ?? header.timestamp);
  if (!Number.isFinite(date.getTime())) throw Error('Native history timestamp required');
  // Codex's paginated history accepts a seconds-only rollout filename.
  const stamp = date.toISOString().slice(0, 19).replaceAll(':', '-');
  const relative = path.join('sessions', stamp.slice(0, 4), stamp.slice(5, 7), stamp.slice(8, 10),
    'rollout-' + stamp + '-' + threadId + '.jsonl');
  const target = path.join(scope.originalCodexHome, relative);
  // Destination is selected by the admitted local runtime, never by the sender.
  fs.mkdirSync(scope.originalCodexHome, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(scope.originalCodexHome) !== scope.originalCodexHome) throw Error('Canonical native home required');
  let directory = scope.originalCodexHome;
  for (const part of path.dirname(relative).split(path.sep)) {
    directory = path.join(directory, part);
    try { fs.mkdirSync(directory, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (!fs.lstatSync(directory).isDirectory() || fs.realpathSync(directory) !== directory)
      throw Error('Canonical native history directory required');
  }
  await scope.assertCurrent();
  let fd;
  try { fd = fs.openSync(target, 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    regular(target, scope.originalCodexHome);
    // A native resume may append events after activation. Never overwrite them.
    const current = fs.readFileSync(target);
    if (current.length < fork.length || !current.subarray(0, fork.length).equals(fork))
      throw Error('Conflicting native fork already exists');
  }
  if (fd !== undefined) {
    try { fs.writeFileSync(fd, fork); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
  await scope.assertCurrent();
  return { version: 1, originalDeviceId: scope.originalDeviceId, employeeId: scope.employeeId,
    accountNamespace: scope.accountNamespace, originalCodexHome: scope.originalCodexHome,
    threadId, rolloutPath: target };
}
module.exports = { checkCodexHistoryTransfer, exportCodexHistory, importCodexHistory, MAX_HISTORY_BYTES };
