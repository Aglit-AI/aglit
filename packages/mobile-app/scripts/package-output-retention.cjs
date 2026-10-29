#!/usr/bin/env node
'use strict';
// Local IPA retention is independent of Store publication and never changes it.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const custody = require('./package-receipt-custody.cjs');
const need = (ok, message) => { if (!ok) throw Error(message); };
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const policy = 'superseded-internal-ipa-v1';
const archivePolicy = 'superseded-original-ios-copied-archive-v1';
const archiveProgram = path.join(__dirname, 'ios-copied-archive-custody.py');
const reserveBytes = BigInt(require('../../../scripts/deploy/pipeline-disk-budget.cjs').RUNNING_RESERVE_BYTES);
const platformBudgetBytes = 24n * 1024n ** 3n;
const outputAllowanceBytes = 1000000000n;
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const stableStamp = s => [s.ino, s.size, s.mode, s.uid, s.gid, s.nlink, s.birthtimeNs, s.mtimeNs, s.ctimeNs].map(String).join(':');
const parentStamp = s => [s.ino, s.mode, s.uid, s.gid, s.birthtimeNs].map(String).join(':');
const stamp = s => [s.dev, s.ino, s.size, s.mode, s.uid, s.gid, s.nlink, s.mtimeNs, s.ctimeNs].map(String).join(':');
function originalArchiveOwner() {
  need(process.platform === 'darwin', 'Native original archive owner required');
  const value = JSON.parse(command('/usr/bin/python3', [archiveProgram, 'owner'], 15000, 65536));
  need(Object.keys(value).sort().join(',') === 'owner,policy' && value.policy === archivePolicy && value.owner?.pid === process.pid && value.owner.ppid === process.ppid && value.owner.uid === process.getuid() && Number.isSafeInteger(value.owner.pgid) && /^\d+$/.test(value.owner.startSeconds) && /^\d+$/.test(value.owner.startMicroseconds), 'Exact original native archive owner unavailable');
  return value;
}
function sealCopiedArchive({ operation }) {
  need(path.isAbsolute(operation) && path.basename(operation) === 'operation.json', 'Original archive operation required');
  const original = snapshot(operation), source = sourceState(original.value.sourceRoot);
  need(original.value.owner?.pid === process.pid && original.value.source === source.head, 'Original successful producer source required');
  const value = JSON.parse(command('/usr/bin/python3', [archiveProgram, '--operation', path.dirname(operation), 'seal'], 240000, 1048576));
  need(value.state === 'captured' && value.policy === archivePolicy && /^[a-f0-9]{64}$/.test(value.sha256) && value.witness === path.join(path.dirname(operation), 'copied-ios-archive-witness.json') && value.nativeTreeSchema === 'aglit-native-output-tree-custody-v1', 'Original copied-archive witness unavailable');
  unchanged([original]); need(sourceState(original.value.sourceRoot).head === source.head, 'Original producer source changed during archive capture');
  const sealed = snapshot(path.join(path.dirname(operation), 'copied-ios-archive-seal.json'));
  need(sealed.sha256 === value.sealSha256 && sealed.value.sha256 === value.sha256 && sealed.value.originalOperationSha256 === original.sha256, 'Original copied archive seal differs');
  return value;
}
function directory(file, privateOnly = false) {
  need(path.isAbsolute(file) && path.normalize(file) === file && fs.realpathSync(file) === file, 'Canonical mobile retention directory required');
  const s = fs.lstatSync(file, { bigint: true });
  need(s.isDirectory() && !s.isSymbolicLink() && (typeof process.getuid !== 'function' || s.uid === BigInt(process.getuid())) && (process.platform === 'win32' || !(s.mode & BigInt(privateOnly ? 0o077 : 0o022))), 'Original mobile retention directory required');
  return s;
}
function command(file, args, timeout = 45000, maxBuffer = 64 * 1024 * 1024) {
  const r = spawnSync(file, args, { encoding: 'utf8', timeout, maxBuffer, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' } });
  need(!r.error && r.status === 0 && !r.stderr.trim(), 'Native mobile retention inspection unavailable');
  return r.stdout;
}
function nativeVolume(file) {
  // Persistent identity comes from the held original directory's native volume
  // UUID. macOS st_dev changes across reboot and is only an in-run guard.
  const program = `import ctypes,os,struct,sys,uuid
class Attrs(ctypes.Structure):
 _fields_=[('count',ctypes.c_uint16),('reserved',ctypes.c_uint16)]+[(n,ctypes.c_uint32) for n in ('common','volume','directory','file','fork')]
lib=ctypes.CDLL(None,use_errno=True)
f=os.open(sys.argv[1],os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
try:
 a=Attrs(5,0,0x80000000,0x80040000,0,0,0);b=ctypes.create_string_buffer(64)
 if lib.fgetattrlist(f,ctypes.byref(a),b,64,0)!=0 or struct.unpack_from('=I5I',b.raw)!=(40,0x80000000,0x40000,0,0,0):raise RuntimeError('Native volume identity unavailable')
 print(str(uuid.UUID(bytes=b.raw[24:40])))
finally:os.close(f)`;
  const value = command('python3', ['-c', program, file], 15000, 4096).trim();
  need(uuid.test(value), 'Native persistent mobile output volume identity unavailable');
  return value;
}
function groupAbsent(pid) {
  need(Number.isSafeInteger(pid) && pid > 1, 'Original native process group required');
  try { process.kill(-pid, 0); return false; }
  catch (error) { if (error.code === 'ESRCH') return true; if (error.code === 'EPERM') return false; throw error; }
}
function assertLease(home) {
  const ownerPid = Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID);
  const lockRoot = process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT || path.join(home, '.aglit-ai/deploy/aglit-ai/.deploy-locks');
  directory(lockRoot); directory(path.join(lockRoot, 'build.lease'));
  const file = path.join(lockRoot, 'build.lease/owner.json');
  need(fs.realpathSync(file) === file, 'Original machine-heavy lease file required');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let owner;
  try {
    const before = fs.fstatSync(fd, { bigint: true });
    need(before.isFile() && before.nlink === 1n && before.uid === BigInt(process.getuid()) && !(before.mode & 0o022n) && before.size > 0n && before.size <= 16384n, 'Original machine-heavy lease file required');
    const bytes = fs.readFileSync(fd);
    need(stamp(before) === stamp(fs.fstatSync(fd, { bigint: true })) && stamp(before) === stamp(fs.lstatSync(file, { bigint: true })), 'Original machine-heavy lease changed');
    owner = JSON.parse(bytes);
  } finally { fs.closeSync(fd); }
  need(Number.isSafeInteger(ownerPid) && ownerPid > 1 && owner.pid === ownerPid && owner.family === 'build', 'Original machine-heavy lease required');
  let pid = process.pid;
  for (let depth = 0; depth < 48 && pid > 1; depth++) {
    if (pid === ownerPid) return;
    pid = Number(command('/bin/ps', ['-o', 'ppid=', '-p', String(pid)], 5000, 4096).trim());
    need(Number.isSafeInteger(pid), 'Native heavy lease ancestry unavailable');
  }
  throw Error('Machine-heavy lease is not an original ancestor');
}
function sourceState(sourceRoot) {
  directory(sourceRoot);
  const git = args => command('git', ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'diff.autoRefreshIndex=false', '-C', sourceRoot, ...args], 15000, 1024 * 1024).trim();
  need(git(['rev-parse', '--show-toplevel']) === sourceRoot && !git(['status', '--porcelain', '--untracked-files=no']), 'Committed unchanged original mobile source required');
  return { head: git(['rev-parse', 'HEAD']), git };
}
function snapshot(file) {
  const value = custody.read(file);
  need(value, 'Original mobile operation evidence unavailable');
  return { file, ...value, value: JSON.parse(value.bytes) };
}
function unchanged(items) {
  for (const item of items) {
    const next = custody.read(item.file);
    need(next && next.stamp === item.stamp && next.bytes.equals(item.bytes), 'Original mobile retention evidence changed');
  }
}
function privateWrite(file, value) {
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, `${JSON.stringify(value)}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  sync(path.dirname(file));
}
function sync(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function pendingIntents(root) {
  const completed = new Set();
  if (!fs.existsSync(root)) return completed;
  directory(root, true);
  const entries = fs.readdirSync(root).sort();
  need(entries.length <= 4096, 'Mobile retention evidence budget reached');
  for (const entry of entries) {
    need(uuid.test(entry), 'Unknown mobile retention evidence protected');
    const capsule = path.join(root, entry); directory(capsule, true);
    const intent = snapshot(path.join(capsule, 'intent.json'));
    need(intent.value.version === 1 && intent.value.id === entry && intent.value.policy === policy, 'Unknown mobile retention intent protected');
    const cancelled = custody.read(path.join(capsule, 'cancelled.json'));
    if (cancelled) {
      const value = JSON.parse(cancelled.bytes);
      need(value.version === 1 && value.id === entry && value.intentSha256 === intent.sha256 && value.outcome === 'cancelled-original-IPA-preserved' && fs.readdirSync(capsule).sort().join(',') === 'cancelled.json,intent.json', 'Unknown cancelled retention custody protected');
      continue;
    }
    const done = custody.read(path.join(capsule, 'completion.json'));
    need(done && JSON.parse(done.bytes).intentSha256 === intent.sha256, 'Interrupted mobile retention intent protected; reconcile its exact original custody');
    need(fs.readdirSync(capsule).sort().join(',') === 'completion.json,intent.json', 'Unknown mobile retention evidence protected');
    const complete = JSON.parse(done.bytes);
    need(complete.version === 1 && complete.id === entry && complete.artifact === intent.value.artifact && typeof complete.artifact === 'string' && path.basename(complete.artifact) === 'AglitAI.ipa' && /^[a-f0-9]{64}$/.test(intent.value.sha256) && !fs.existsSync(complete.artifact), 'Retired IPA path reappeared or original completion differs; preserve custody');
    completed.add(complete.artifact);
  }
  return completed;
}
function buildNumberLedger(file) {
  // deploy-ios.js reserveFreshBuildNumber authors these monotonic counters beside
  // UUID outputs. They are retained allocation evidence, not package payloads.
  const match = /^build-number-(\d{1,32})-(\d+\.\d+\.\d+)\.json$/.exec(path.basename(file));
  if (!match) return false;
  try {
    const original = custody.read(file);
    if (!original) return false;
    const value = JSON.parse(original.bytes);
    if (!value || Object.keys(value).sort().join(',') !== 'appId,build,version' ||
        value.appId !== match[1] || value.version !== match[2] ||
        !Number.isSafeInteger(value.build) || value.build < 1 || value.build > 9999) return false;
    // Admit only the exact authored serialization; duplicate/unknown keys and
    // alternate JSON representations stay unknown/live. Never rewrite counters.
    return original.bytes.equals(Buffer.from(`${JSON.stringify({ appId: value.appId, version: value.version, build: value.build })}\n`));
  } catch { return false; }
}
function smallAuditOutput(root) {
  if (!uuid.test(path.basename(root)) || !fs.lstatSync(root).isDirectory()) return false;
  const allowed = new Set(['.aglit-ios-package-upload.json', '.aglit-release-output.json', 'DistributionSummary.plist', 'ExportOptions.plist', 'Packaging.log', 'ai.aglit.mobile.NotificationService.signing.plist', 'ai.aglit.mobile.VoiceLiveActivity.signing.plist', 'ai.aglit.mobile.NotificationServiceV2.signing.plist', 'ai.aglit.mobile.VoiceLiveActivityV2.signing.plist', 'ai.aglit.mobile.signing.plist', 'compiled-resources.json']);
  const queue = [{ file: root, log: false }]; let count = 0, bytes = 0n;
  while (queue.length) {
    const { file, log } = queue.pop(), s = fs.lstatSync(file, { bigint: true });
    if (++count > 128 || s.uid !== BigInt(process.getuid()) || s.mode & 0o022n || s.isSymbolicLink() || !(s.isDirectory() || s.isFile()) || s.isFile() && s.nlink !== 1n) return false;
    if (s.isDirectory()) {
      if (file !== root && (!log || path.dirname(file) !== root)) return false;
      for (const name of fs.readdirSync(file)) {
        if (file === root && name !== 'logs' && !allowed.has(name)) return false;
        queue.push({ file: path.join(file, name), log: file === root && name === 'logs' || log });
      }
    } else { bytes += s.size; if (bytes > 8n * 1024n ** 2n) return false; }
  }
  return true;
}
function accountingProofs(recorded) {
  const ids = [], ownerIds = [];
  for (const rows of recorded.values()) for (const { op } of rows) if (op.version === 2 && op.copiedArchivePolicy === archivePolicy) { ownerIds.push(op.id); if (op.action === 'build') ids.push(op.id); }
  if (!ids.length) return { producers: new Map(), owners: new Map(), failedOutputs: new Map() };
  need(ownerIds.length <= 4096 && new Set(ownerIds).size === ownerIds.length && ownerIds.every(id => uuid.test(id)), 'Bounded original mobile owner IDs required');
  need(ids.length <= 4096 && new Set(ids).size === ids.length && ids.every(id => uuid.test(id)), 'Bounded original mobile bookkeeping IDs required');
  const result = spawnSync('/usr/bin/python3', [archiveProgram, 'account'], { input: `${JSON.stringify({ version: 1, operationIds: ids, ownerOperationIds: ownerIds })}\n`, encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024, env: process.env });
  need(!result.error && !result.signal && result.status === 0 && !result.stderr.trim(), 'Original native bookkeeping unavailable; unknown output remains live');
  const value = JSON.parse(result.stdout);
  need(Object.keys(value).sort().join(',') === 'bookkeepingOnly,deferred,failedOutputs,historicalDescendantClosureVerified,kind,owners,producers,version' && value.kind === 'mobile-copied-archive-bookkeeping-v1' && value.version === 1 && value.bookkeepingOnly === true && value.historicalDescendantClosureVerified === false && Array.isArray(value.producers) && Array.isArray(value.deferred) && Array.isArray(value.owners) && Array.isArray(value.failedOutputs), 'Exact native bookkeeping response required');
  const map = new Map(), seen = new Set();
  for (const row of value.producers) {
    need(Object.keys(row).sort().join(',') === 'builtReceiptSha256,completedRetirementSha256,operationId,originalOperationSha256,sealSha256,witnessSha256' && ids.includes(row.operationId) && !seen.has(row.operationId) && ['originalOperationSha256', 'builtReceiptSha256', 'sealSha256', 'witnessSha256'].every(key => /^[a-f0-9]{64}$/.test(row[key])) && (row.completedRetirementSha256 === null || /^[a-f0-9]{64}$/.test(row.completedRetirementSha256)), 'Original bookkeeping producer response changed');
    seen.add(row.operationId); map.set(row.operationId, row);
  }
  for (const id of value.deferred) { need(typeof id === 'string' && ids.includes(id) && !seen.has(id), 'Unknown/duplicate bookkeeping deferral'); seen.add(id); }
  need(seen.size === ids.length, 'Partial original bookkeeping response protected');
  const owners = new Map();
  for (const row of value.owners) {
    need(Object.keys(row).sort().join(',') === 'observation,operationId,operationSha256' && ownerIds.includes(row.operationId) && !owners.has(row.operationId) && ['absent', 'different-occurrence', 'same-occurrence', 'unknown'].includes(row.observation) && (/^[a-f0-9]{64}$/.test(row.operationSha256) || row.observation === 'unknown' && row.operationSha256 === null), 'Exact original owner occurrence response required');
    owners.set(row.operationId, row);
  }
  need(owners.size === ownerIds.length, 'Partial original owner observation protected');
  const failedOutputs = new Map();
  for (const row of value.failedOutputs) {
    need(Object.keys(row).sort().join(',') === 'completionSha256,operationId,operationSha256,outputDirectory' && ids.includes(row.operationId) && !failedOutputs.has(row.operationId) && ['operationSha256', 'completionSha256'].every(key => /^[a-f0-9]{64}$/.test(row[key])) && typeof row.outputDirectory === 'string', 'Exact failed log bookkeeping required');
    failedOutputs.set(row.operationId, row);
  }
  return { producers: map, owners, failedOutputs };
}
function terminalAuditCustody(rows, proofs) {
  if (!rows?.length || rows.length > 8 || rows.filter(({ op }) => op.action === 'build').length !== 1) return false;
  try {
    const known = new Set(['version', 'retentionPolicy', 'nativeChildren', 'copiedArchivePolicy', 'archiveNativeOwner', 'id', 'action', 'platform', 'sourceRoot', 'source', 'marketingVersion', 'outputDirectory', 'artifact', 'stateFile', 'createdAt', 'owner', 'previousReceiptSha256', 'state', 'selectedReceiptSha256', 'selectedReceiptPublished', 'finishedAt', 'nativeDescendantClosureVerified', 'ownedNativeCommandGroupsClosed']);
    if (!rows.every(({ op }) => Object.keys(op).every(key => known.has(key)) && op.retentionPolicy === policy && ['build', 'testflight', 'deploy', 'production'].includes(op.action) && op.owner?.platform === 'darwin' && op.archiveNativeOwner?.pid === op.owner.pid && uuid.test(op.id) && /^[a-f0-9]{40}$/.test(op.source))) return false;
    if (!rows.every(({ op }) => op.version === 2 && op.platform === 'ios' && op.copiedArchivePolicy === archivePolicy && ['built', 'upload-succeeded'].includes(op.state) && op.finishedAt && op.nativeDescendantClosureVerified === false && op.ownedNativeCommandGroupsClosed === true && Array.isArray(op.nativeChildren) && op.nativeChildren.length > 0 && op.nativeChildren.length <= 4 && op.nativeChildren.every(child => child.isolatedProcessGroup === true && child.exitCode === 0 && child.groupAbsent === true && Number.isSafeInteger(child.pid) && child.pid > 1))) return false;
    const build = rows.find(({ op }) => op.action === 'build'), seal = snapshot(path.join(build.capsule, 'copied-ios-archive-seal.json')), built = snapshot(path.join(build.capsule, 'built-package-receipt.json'));
    need(rows.every(({ op, original }) => { const seen = proofs.owners.get(op.id); return seen?.operationSha256 === original.sha256 && ['absent', 'different-occurrence'].includes(seen.observation); }), 'Original terminal owner is live or unknown');
    const proof = proofs.producers.get(build.op.id);
    need(proof && proof.originalOperationSha256 === build.original.sha256 && proof.builtReceiptSha256 === built.sha256 && proof.sealSha256 === seal.sha256 && proof.witnessSha256 === seal.value.sha256, 'Fresh original native bookkeeping proof required');
    custody.validateBuild(built.value);
    need(Object.keys(seal.value).sort().join(',') === 'builtReceiptSha256,bundle,historicalDescendantClosureVerified,nativeTreeSchema,operationId,originalOperationSha256,outputDirectory,policy,sha256,state,version,witness' && seal.value.state === 'captured' && seal.value.version === 1 && seal.value.policy === archivePolicy && seal.value.nativeTreeSchema === 'aglit-native-output-tree-custody-v1' && seal.value.operationId === build.op.id && seal.value.outputDirectory === build.op.outputDirectory && seal.value.originalOperationSha256 === build.original.sha256 && seal.value.builtReceiptSha256 === built.sha256 && build.op.selectedReceiptSha256 === built.sha256 && built.value.directory === build.op.outputDirectory && seal.value.witness === path.join(build.capsule, 'copied-ios-archive-witness.json') && /^[a-f0-9]{64}$/.test(seal.value.sha256) && seal.value.historicalDescendantClosureVerified === false, 'Original small-control custody unavailable');
    const reservation = snapshot(path.join(build.op.outputDirectory, '.aglit-release-output.json')).value;
    need(Object.keys(reservation).sort().join(',') === 'build,createdAt,status,version' && reservation.status === 'reserved' && reservation.version === built.value.version && Number.isSafeInteger(reservation.build) && String(reservation.build) === seal.value.bundle.CFBundleVersion && seal.value.bundle.CFBundleShortVersionString === built.value.version && seal.value.bundle.CFBundleIdentifier === 'ai.aglit.mobile' && Number.isFinite(Date.parse(reservation.createdAt)), 'Unknown output reservation protected');
    const marker = custody.read(path.join(build.op.outputDirectory, '.aglit-ios-package-upload.json'));
    if (marker) {
      const value = JSON.parse(marker.bytes), binding = value.binding;
      need(Object.keys(value).sort().join(',') === 'binding,state,version' && value.version === 1 && value.state === 'uploaded' && binding && Object.keys(binding).sort().join(',') === 'build,bundleId,sha256,source,version' && binding.build === seal.value.bundle.CFBundleVersion && binding.bundleId === 'ai.aglit.mobile' && binding.sha256 === built.value.sha256 && binding.source === built.value.source && binding.version === built.value.version, 'Unknown upload checkpoint protected');
    }
    const resources = custody.read(path.join(build.op.outputDirectory, 'compiled-resources.json'));
    if (resources) {
      const value = JSON.parse(resources.bytes);
      need(Object.keys(value).sort().join(',') === 'archiveSha256,manifest,manifestSha256,producerSource,source' && value.source === built.value.source && /^[a-f0-9]{40}$/.test(value.producerSource) && /^[a-f0-9]{64}$/.test(value.archiveSha256) && /^[a-f0-9]{64}$/.test(value.manifestSha256) && typeof value.manifest === 'string' && path.isAbsolute(value.manifest) && path.normalize(value.manifest) === value.manifest, 'Unknown compiled-resource receipt protected');
    }
    const retirement = path.join(build.capsule, 'archive-retirement');
    if (fs.existsSync(retirement)) {
      directory(retirement, true);
      const complete = snapshot(path.join(retirement, 'complete.json'));
      need(complete.sha256 === proof.completedRetirementSha256, 'Interrupted/changed archive custody remains live');
    }
    return true;
  } catch { return false; }
}
function failedAuditCustody(rows, proofs) {
  if (rows?.length !== 1) return false;
  const { op, original } = rows[0], proof = proofs.failedOutputs.get(op.id);
  return Boolean(proof && proof.operationSha256 === original.sha256 && proof.outputDirectory === op.outputDirectory && op.state === 'build-attention' && op.selectedReceiptPublished === false);
}
function admission({ platform, home = os.homedir(), requireLease = false }) {
  need(['ios', 'android'].includes(platform), 'Exact native mobile platform required');
  if (requireLease && process.platform === 'darwin') assertLease(home);
  const root = path.join(home, '.aglit-ai/release-artifacts');
  if (!fs.existsSync(root)) directory(path.join(home, '.aglit-ai')); else directory(root);
  pendingIntents(path.join(root, '.package-retention'));
  const recorded = operations(path.join(root, '.package-operations'), undefined, platform).result;
  let proofs, bookkeepingState = 'available';
  try { proofs = accountingProofs(recorded); }
  catch { proofs = { producers: new Map(), owners: new Map(), failedOutputs: new Map() }; bookkeepingState = 'unavailable-all-outputs-live'; }
  const platformRoot = path.join(root, platform);
  let entries = 0, bytes = 0n, outputs = 0, auditOnlyOutputs = 0, buildNumberLedgers = 0;
  const deadline = Date.now() + 30000;
  let names = [];
  const queue = [];
  if (fs.existsSync(platformRoot)) {
    directory(platformRoot);
    names = fs.readdirSync(platformRoot);
    need(names.length <= 4096, 'Mobile output audit metadata budget reached; preserve original records for supported reconciliation');
    for (const name of names) {
      if (platform === 'ios' && buildNumberLedger(path.join(platformRoot, name))) buildNumberLedgers++;
      else if (platform === 'ios' && (failedAuditCustody(recorded.get(path.join(platformRoot, name)), proofs) || terminalAuditCustody(recorded.get(path.join(platformRoot, name)), proofs)) && smallAuditOutput(path.join(platformRoot, name))) auditOnlyOutputs++;
      else outputs++;
    }
    queue.push(platformRoot);
  }
  for (const output of recorded.keys()) if (path.dirname(output) === platformRoot && !names.includes(path.basename(output))) outputs++;
  need(outputs < 64, 'Mobile output directory budget reached; preserve unknown/pending releases and reconcile their original owners');
  // Include every original platform capsule byte: witnesses, journals and an archive
  // held outside ios/ by an interrupted private claim remain in the budget.
  for (const rows of recorded.values()) for (const row of rows) queue.push(row.capsule);
  while (queue.length) {
      const item = queue.pop();
      need(++entries <= 100000 && Date.now() < deadline, 'Mobile output accounting incomplete; no new output admitted');
      const s = fs.lstatSync(item, { bigint: true });
      need((typeof process.getuid !== 'function' || s.uid === BigInt(process.getuid())) && (s.isDirectory() || s.isFile() || s.isSymbolicLink()), 'Unknown mobile output protected; accounting incomplete');
      if (s.isDirectory()) for (const name of fs.readdirSync(item)) queue.push(path.join(item, name));
      else bytes += s.size;
      need(bytes + outputAllowanceBytes <= platformBudgetBytes, 'Mobile output byte budget reached; no new signed output admitted');
  }
  const disk = fs.statfsSync(fs.existsSync(root) ? root : home, { bigint: true });
  const free = disk.bavail * disk.bsize;
  need(free >= reserveBytes + outputAllowanceBytes, 'Mobile build would consume the canonical 10 GB reserve; no new output admitted');
  return { platform, logicalOutputBytes: String(bytes), outputs, auditOnlyOutputs, buildNumberLedgers, bookkeepingState, freeBytes: String(free), reserveBytes: String(reserveBytes), outputAllowanceBytes: String(outputAllowanceBytes), platformBudgetBytes: String(platformBudgetBytes) };
}
function nativeClosed(directoryPath, groups) {
  for (const group of groups) need(groupAbsent(group.pid), 'Original native command group remains live');
  const within = name => name === directoryPath || name.startsWith(`${directoryPath}${path.sep}`);
  const processes = command('/bin/ps', ['-axo', 'pid=,ppid=,command=', '-ww']);
  for (const line of processes.split('\n').filter(Boolean)) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    need(m, 'Native process argument inventory incomplete');
    if (Number(m[1]) !== process.pid) need(!m[3].includes(directoryPath), 'Mobile output has native process arguments');
  }
  const files = command('/usr/sbin/lsof', ['-nP', '-Fpn']);
  let pid = null;
  for (const line of files.split('\n').filter(Boolean)) {
    if (line[0] === 'p') { pid = Number(line.slice(1)); need(Number.isSafeInteger(pid) && pid > 0, 'Native holder identity unavailable'); }
    else if (line[0] === 'n') { need(pid !== null, 'Native holder inventory incomplete'); if (pid !== process.pid) need(!within(line.slice(1)), 'Mobile output has an open, mapped or cwd reference'); }
    else if (line[0] === 'f') need(pid !== null && line.length > 1, 'Native holder descriptor unavailable');
    else throw Error('Native holder inventory incomplete');
  }
}
function operations(root, sourceRoot, platform = 'ios') {
  need(['ios', 'android'].includes(platform), 'Exact native mobile operation platform required');
  const result = new Map(), observations = [];
  if (!fs.existsSync(root)) return { result, observations };
  directory(root, true);
  const entries = fs.readdirSync(root).sort();
  need(entries.length <= 4096, 'Mobile operation inventory incomplete');
  for (const name of entries) {
    need(uuid.test(name), 'Unknown mobile operation protected');
    const capsule = path.join(root, name); directory(capsule, true);
    const original = snapshot(path.join(capsule, 'operation.json')), op = original.value;
    observations.push(original);
    need(op && op.id === name && typeof op.outputDirectory === 'string' && typeof op.sourceRoot === 'string', 'Unknown mobile operation identity protected');
    if (op.platform !== platform) continue;
    const rows = result.get(op.outputDirectory) || []; rows.push({ op, capsule, original }); result.set(op.outputDirectory, rows);
  }
  return { result, observations };
}
function candidate(rows, releaseRoot, sourceRoot) {
  need(rows.length >= 2 && rows.length <= 8, 'Complete bounded build/upload custody required');
  const buildRows = rows.filter(row => row.op.action === 'build');
  need(buildRows.length === 1, 'Exactly one original package build required');
  const build = buildRows[0], op = build.op;
  need(op.version === 2 && op.retentionPolicy === policy && op.state === 'built' && op.selectedReceiptPublished === true && op.nativeDescendantClosureVerified === false && op.ownedNativeCommandGroupsClosed === true, 'Legacy, pending or unknown build output protected');
  const directoryPath = op.outputDirectory;
  need(path.dirname(directoryPath) === path.join(releaseRoot, 'ios') && uuid.test(path.basename(directoryPath)) && op.artifact === path.join(directoryPath, 'AglitAI.ipa'), 'Original UUID iOS output required');
  directory(directoryPath);
  const built = snapshot(path.join(build.capsule, 'built-package-receipt.json'));
  custody.validateBuild(built.value);
  need(built.sha256 === op.selectedReceiptSha256 && built.value.directory === directoryPath && built.value.source === op.source && built.value.platform === 'ios' && built.value.artifact === op.artifact && op.stateFile === path.join(sourceRoot, '.deploy-state/mobile-app-ios-package.json'), 'Original build receipt binding changed');
  const evidence = rows.map(row => row.original).concat(built), groups = [];
  let uploads = 0, uploadedAt = 0;
  for (const row of rows) {
    const record = row.op;
    need(record.version === 2 && record.retentionPolicy === policy && record.source === op.source && record.sourceRoot === sourceRoot && record.artifact === op.artifact && record.stateFile === op.stateFile && record.nativeDescendantClosureVerified === false && record.ownedNativeCommandGroupsClosed === true && record.finishedAt && Array.isArray(record.nativeChildren) && record.nativeChildren.length > 0 && record.nativeChildren.length <= 4, 'Incomplete native mobile owner custody protected');
    need(!processExists(record.owner?.pid), 'Original mobile owner PID still exists');
    for (const child of record.nativeChildren) {
      need(child.isolatedProcessGroup === true && child.exitCode === 0 && child.groupAbsent === true && Number.isSafeInteger(child.pid) && child.pid > 1, 'Original native command closure unavailable');
      groups.push(child);
    }
    if (record.action !== 'build') {
      need(record.action === 'testflight' && record.state === 'upload-succeeded' && record.previousReceiptSha256 === built.sha256, 'Production, review, pending or attention output protected');
      const previous = snapshot(path.join(row.capsule, 'previous-package-receipt.json'));
      need(previous.bytes.equals(built.bytes), 'Upload differs from original built receipt'); evidence.push(previous);
      uploads++; uploadedAt = Math.max(uploadedAt, Date.parse(record.finishedAt));
    }
  }
  need(uploads > 0 && Number.isFinite(uploadedAt), 'Successful internal TestFlight upload required');
  const upload = snapshot(path.join(directoryPath, '.aglit-ios-package-upload.json'));
  const u = upload.value;
  need(Object.keys(u).sort().join(',') === 'binding,state,version' && u.version === 1 && u.state === 'uploaded' && u.binding?.source === built.value.source && u.binding.sha256 === built.value.sha256 && u.binding.bundleId === 'ai.aglit.mobile' && u.binding.version === built.value.version && /^\d+$/.test(u.binding.build), 'Original exact iOS upload binding unavailable');
  need(!fs.existsSync(path.join(directoryPath, 'store-targets.json')), 'Store publication/review output protected');
  evidence.push(upload);
  return { directory: directoryPath, artifact: op.artifact, built: built.value, binding: u.binding, evidence, groups, uploadedAt };
}
function processExists(pid) {
  need(Number.isSafeInteger(pid) && pid > 1, 'Original native owner PID required');
  try { process.kill(pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; if (error.code === 'EPERM') return true; throw error; }
}
function localPins(item, sourceRoot) {
  const root = path.join(sourceRoot, '.deploy-state'); directory(root);
  const evidence = []; let entries = 0;
  function names(file, privateOnly = false) {
    const before = directory(file, privateOnly), children = fs.readdirSync(file).sort();
    need((entries += children.length + 1) <= 4096, 'Mobile local selection inventory incomplete');
    evidence.push({ file, stableIdentity: stableStamp(before), sha256: sha(Buffer.from(JSON.stringify(children))) });
    return children;
  }
  function inspect(file) {
    const s = fs.lstatSync(file);
    need(s.isFile() && !s.isSymbolicLink() && s.nlink === 1 && s.size > 0 && s.size <= 512 * 1024 && s.uid === process.getuid() && !(s.mode & 0o022), 'Unknown local release state protected');
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let bytes;
    try { const before = stamp(fs.fstatSync(fd, { bigint: true })); bytes = fs.readFileSync(fd); need(before === stamp(fs.fstatSync(fd, { bigint: true })) && before === stamp(fs.lstatSync(file, { bigint: true })), 'Local release state changed'); evidence.push({ file, stableIdentity: stableStamp(fs.fstatSync(fd, { bigint: true })), sha256: sha(bytes) }); }
    finally { fs.closeSync(fd); }
    let value; try { value = JSON.parse(bytes); } catch { throw Error('Unknown opaque local release state protected'); }
    const pending = [value]; let count = 0;
    while (pending.length) {
      need(++count <= 4096, 'Local release pin inventory incomplete');
      const entry = pending.pop();
      if (typeof entry === 'string') need(!entry.includes(item.directory) && !entry.includes(item.artifact), 'Current, rollback or direct local release reference protected');
      else if (entry && typeof entry === 'object') pending.push(...Object.values(entry));
    }
    return sha(bytes);
  }
  const top = names(root); need(top.length <= 256, 'Mobile local selection inventory incomplete');
  for (const name of top) {
    const file = path.join(root, name);
    if (name !== 'mobile-versions') { inspect(file); continue; }
    // This one nested directory is authored by mobile-version-allocation.cjs.
    // Unknown nesting still fails closed; use its canonical policy reader.
    for (const source of names(file, true)) {
      need(/^[a-f0-9]{40}$/.test(source), 'Unknown mobile allocation source protected');
      const sourceDirectory = path.join(file, source), platforms = names(sourceDirectory, true);
      need(platforms.length > 0 && platforms.length <= 2 && platforms.every(value => ['ios.json', 'android.json'].includes(value)), 'Unknown mobile allocation entries protected');
      for (const leaf of platforms) {
        const allocationFile = path.join(sourceDirectory, leaf), digest = inspect(allocationFile);
        const allocation = require('../../../scripts/deploy/mobile-release-version.cjs').readVersionAllocation(sourceRoot, source, leaf.slice(0, -5));
        need(allocation && allocation.file === allocationFile && allocation.held.sha256 === digest, 'Original mobile allocation changed');
      }
    }
  }
  need(fs.readdirSync(root).sort().join('\0') === top.join('\0'), 'Local release state membership changed');
  return evidence;
}
async function observeStore(client, item) {
  const q = new URLSearchParams({ 'filter[app]': client.appId, 'filter[version]': item.binding.build, 'filter[preReleaseVersion.version]': item.binding.version, include: 'app,preReleaseVersion,buildBetaDetail,appStoreVersion,betaAppReviewSubmission', 'fields[builds]': 'version,processingState,expired,uploadedDate,app,preReleaseVersion,buildBetaDetail,appStoreVersion,betaAppReviewSubmission', 'fields[apps]': 'bundleId', 'fields[preReleaseVersions]': 'version,platform', 'fields[buildBetaDetails]': 'internalBuildState,externalBuildState', limit: '2' });
  const result = await client.get(`/builds?${q}`);
  need(Array.isArray(result.data) && result.data.length === 1 && !result.links?.next && Array.isArray(result.included), 'Exact complete App Store build read unavailable');
  const build = result.data[0], rel = build.relationships;
  need(build.type === 'builds' && /^[a-f0-9-]+$/i.test(build.id) && String(build.attributes?.version) === item.binding.build && build.attributes.processingState === 'VALID' && build.attributes.expired === false && rel?.app?.data?.id === client.appId && rel.appStoreVersion?.data === null && rel.betaAppReviewSubmission?.data === null, 'Production, review, pending or unknown Store build protected');
  const included = (type, id) => result.included.find(value => value.type === type && value.id === id);
  const app = included('apps', rel.app.data.id), version = included('preReleaseVersions', rel.preReleaseVersion?.data?.id), beta = included('buildBetaDetails', rel.buildBetaDetail?.data?.id);
  need(app?.attributes?.bundleId === item.binding.bundleId && version?.attributes?.version === item.binding.version && version.attributes.platform === 'IOS' && beta?.attributes?.internalBuildState === 'IN_BETA_TESTING', 'Exact available internal TestFlight build required');
  need(Number.isFinite(Date.parse(build.attributes.uploadedDate)), 'Original uploaded Store date unavailable');
  return { observedAt: new Date().toISOString(), appId: client.appId, buildId: build.id, build: item.binding.build, version: item.binding.version, processingState: 'VALID', internalBuildState: 'IN_BETA_TESTING', appStoreVersion: null, betaAppReviewSubmission: null, uploadedDate: build.attributes.uploadedDate };
}
async function collect({ sourceRoot, platform = 'ios', home = os.homedir(), apply = false }) {
  if (process.platform !== 'darwin' || platform !== 'ios') return { state: 'protected', reason: 'Native IPA retention is macOS/iOS only; Android and other native outputs remain protected', retired: [] };
  if (apply) assertLease(home);
  const originalSource = sourceState(sourceRoot), releaseRoot = path.join(home, '.aglit-ai/release-artifacts');
  if (!fs.existsSync(releaseRoot)) return { state: 'empty', retired: [] };
  directory(releaseRoot); const completed = pendingIntents(path.join(releaseRoot, '.package-retention'));
  const inventory = operations(path.join(releaseRoot, '.package-operations'), sourceRoot), eligible = [], protectedRows = [];
  // Fixed failed-build logs have no IPA/Store lifecycle. Keep the newest two
  // failed attempts, then retire at most one older exact log through native custody.
  const failed = [...inventory.result.values()].filter(rows => rows.length === 1 && rows[0].op.action === 'build' && rows[0].op.state === 'build-attention' && rows[0].op.sourceRoot === sourceRoot && Number.isFinite(Date.parse(rows[0].op.finishedAt))).map(rows => rows[0]).sort((a, b) => Date.parse(b.op.finishedAt) - Date.parse(a.op.finishedAt));
  for (const row of failed.slice(2)) {
    let attemptedRetirement = false;
    if (fs.existsSync(path.join(row.capsule, 'failed-log-retirement'))) continue;
    try {
      const inspect = action => {
        const value = JSON.parse(command('/usr/bin/python3', [archiveProgram, '--operation', row.capsule, '--source-root', sourceRoot, action], 120000, 65536));
        const keys = action === 'failed-retire' ? 'artifact,completionSha256,freeBytesAfter,freeBytesBefore,historicalDescendantClosureVerified,logicalBytes,operationId,outputDirectory,policy,state' : 'artifact,historicalDescendantClosureVerified,logicalBytes,operationId,outputDirectory,policy,state';
        need(Object.keys(value).sort().join(',') === keys && (action !== 'failed-retire' || /^[a-f0-9]{64}$/.test(value.completionSha256) && /^\d+$/.test(value.freeBytesBefore) && /^\d+$/.test(value.freeBytesAfter)) && value.policy === 'completed-failed-ios-log-retirement-v1' && value.operationId === row.op.id && value.outputDirectory === row.op.outputDirectory && value.artifact === path.join(row.op.outputDirectory, 'logs/archive-device-build.log') && /^\d+$/.test(value.logicalBytes) && value.historicalDescendantClosureVerified === false && value.state === (action === 'failed-retire' ? 'completed' : 'preview'), 'Exact native failed log result required');
        return value;
      };
      originalSource.git(['cat-file', '-e', `${row.op.source}^{commit}`]);
      const preview = inspect('failed-preview'), pins = localPins({ directory: row.op.outputDirectory, artifact: row.op.artifact }, sourceRoot);
      unchanged(inventory.observations);
      need(sourceState(sourceRoot).head === originalSource.head, 'Original failed log source changed');
      if (!apply) return { ...preview, retainedFailed: failed.slice(0, 2).map(item => item.op.outputDirectory), retired: [], protected: protectedRows };
      assertLease(home);
      need(JSON.stringify(localPins({ directory: row.op.outputDirectory, artifact: row.op.artifact }, sourceRoot)) === JSON.stringify(pins), 'Failed output selection changed');
      attemptedRetirement = true;
      const result = inspect('failed-retire');
      return { ...result, retainedFailed: failed.slice(0, 2).map(item => item.op.outputDirectory), retired: [result.artifact], protected: protectedRows };
    } catch (error) {
      if (attemptedRetirement) throw error; // Never attempt another deletion after an uncertain native outcome.
      protectedRows.push({ directory: row.op.outputDirectory, reason: error.message });
    }
  }
  for (const [directoryPath, rows] of inventory.result) {
    if (completed.has(path.join(directoryPath, 'AglitAI.ipa'))) { protectedRows.push({ directory: directoryPath, reason: 'Original IPA already retired; archive, symbols and custody preserved' }); continue; }
    try { eligible.push(candidate(rows, releaseRoot, sourceRoot)); }
    catch (error) { protectedRows.push({ directory: directoryPath, reason: error.message }); }
  }
  eligible.sort((a, b) => b.uploadedAt - a.uploadedAt);
  if (eligible.length <= 2) return { state: 'retained', retained: eligible.map(row => row.directory), protected: protectedRows, retired: [] };
  const client = require('./deploy-ios.js').createReadOnlyAppStoreClient();
  const observations = [];
  // One IPA per pass; later normal builds continue the bounded collector.
  for (const item of eligible.slice(0, 3)) observations.push(await observeStore(client, item));
  const item = eligible[2];
  const { compareVersion } = require('../../../scripts/deploy/ios-release-window.cjs');
  need(observations.slice(0, 2).every(row => {
    const versionOrder = compareVersion(row.version, observations[2].version);
    return Date.parse(row.uploadedDate) > Date.parse(observations[2].uploadedDate) &&
      (versionOrder > 0 || versionOrder === 0 && BigInt(row.build) > BigInt(observations[2].build));
  }), 'Two newer verified internal builds required');
  const pinned = localPins(item, sourceRoot);
  originalSource.git(['cat-file', '-e', `${item.built.source}^{commit}`]);
  nativeClosed(item.directory, item.groups);
  const parent = directory(item.directory), s = fs.lstatSync(item.artifact, { bigint: true });
  need(s.isFile() && !s.isSymbolicLink() && s.nlink === 1n && (typeof process.getuid !== 'function' || s.uid === BigInt(process.getuid())) && !(s.mode & 0o022n) && s.size > 0n && s.size <= 8n * 1024n ** 3n, 'Original private IPA inode required');
  let fd = fs.openSync(item.artifact, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const identity = stamp(s), hashHeld = () => { const h = crypto.createHash('sha256'), buffer = Buffer.alloc(1024 * 1024); let at = 0; const end = Date.now() + 120000; for (;;) { need(Date.now() < end, 'Native IPA hash budget reached'); const count = fs.readSync(fd, buffer, 0, buffer.length, at); if (!count) break; h.update(buffer.subarray(0, count)); at += count; } need(stamp(fs.fstatSync(fd, { bigint: true })) === identity && stamp(fs.lstatSync(item.artifact, { bigint: true })) === identity, 'Original IPA identity changed'); return h.digest('hex'); };
    need(hashHeld() === item.built.sha256, 'Original IPA digest changed');
    const preview = { state: apply ? 'applying' : 'preview', policy, artifact: item.artifact, logicalBytes: String(s.size), retained: eligible.slice(0, 2).map(row => row.directory), protected: protectedRows, store: observations, retired: [] };
    if (!apply) return preview;
    assertLease(home); unchanged(inventory.observations); unchanged(item.evidence);
    need(sourceState(sourceRoot).head === originalSource.head && JSON.stringify(localPins(item, sourceRoot)) === JSON.stringify(pinned), 'Original source or local release pins changed');
    const fresh = await observeStore(client, item);
    need(Date.now() - Date.parse(observations[0].observedAt) < 90000 && fresh.buildId === observations[2].buildId, 'Original Store evidence changed or expired');
    nativeClosed(item.directory, item.groups);
    need(directory(item.directory).ino === parent.ino && hashHeld() === item.built.sha256, 'Original IPA parent or bytes changed');
    const root = path.join(releaseRoot, '.package-retention');
    if (!fs.existsSync(root)) { fs.mkdirSync(root, { mode: 0o700 }); sync(releaseRoot); }
    directory(root, true);
    const id = crypto.randomUUID(), capsule = path.join(root, id);
    const intent = { version: 1, id, policy, createdAt: new Date().toISOString(), owner: { pid: process.pid, parentPid: process.ppid }, nativeVolumeUUID: nativeVolume(item.directory), stableIdentity: stableStamp(s), parentIdentity: parentStamp(parent), logicalBytes: String(s.size), groups: item.groups, localPins: pinned, artifact: item.artifact, identity, sha256: item.built.sha256, sourceRoot, source: item.built.source, sourceHead: originalSource.head, originalEvidence: item.evidence.map(row => ({ file: row.file, sha256: row.sha256, stableIdentity: stableStamp(fs.lstatSync(row.file, { bigint: true })) })), store: [...observations.slice(0, 2), fresh] };
    need(Buffer.byteLength(JSON.stringify(intent)) + 1 <= 16384, 'Mobile retention intent evidence budget reached before mutation');
    fs.mkdirSync(capsule, { mode: 0o700 }); sync(root);
    privateWrite(path.join(capsule, 'intent.json'), intent);
    const originalIntent = snapshot(path.join(capsule, 'intent.json'));
    unchanged(inventory.observations); unchanged(item.evidence); assertLease(home);
    need(sourceState(sourceRoot).head === originalSource.head && JSON.stringify(localPins(item, sourceRoot)) === JSON.stringify(pinned), 'Release source or pins changed after retention intent');
    nativeClosed(item.directory, item.groups);
    need(directory(item.directory).ino === parent.ino && hashHeld() === item.built.sha256, 'Original IPA changed after retention intent');
    need(Date.now() - Date.parse(observations[0].observedAt) < 90000, 'Original Store retention evidence expired before unlink');
    const before = fs.statfsSync(releaseRoot, { bigint: true });
    fs.unlinkSync(item.artifact); sync(item.directory);
    need(!fs.existsSync(item.artifact) && fs.fstatSync(fd, { bigint: true }).nlink === 0n, 'Original IPA retirement unconfirmed');
    fs.closeSync(fd); fd = null;
    const after = fs.statfsSync(releaseRoot, { bigint: true });
    privateWrite(path.join(capsule, 'completion.json'), { version: 1, id, completedAt: new Date().toISOString(), intentSha256: originalIntent.sha256, artifact: item.artifact, logicalBytes: String(s.size), freeBytesBefore: String(before.bavail * before.bsize), freeBytesAfter: String(after.bavail * after.bsize), preserved: 'All source, receipts, signed archives, dSYM, selections and Store state' });
    return { ...preview, state: 'completed', retired: [item.artifact], evidence: capsule };
  } finally { if (fd !== null) fs.closeSync(fd); }
}
async function reconcile({ sourceRoot, home = os.homedir(), id, apply = false }) {
  need(process.platform === 'darwin' && uuid.test(id), 'Exact original native IPA retention intent required');
  if (apply) assertLease(home);
  const releaseRoot = path.join(home, '.aglit-ai/release-artifacts'); directory(releaseRoot);
  const root = path.join(releaseRoot, '.package-retention'); directory(root, true);
  const capsule = path.join(root, id); directory(capsule, true);
  need(fs.readdirSync(capsule).join(',') === 'intent.json', 'Only an exact unfinished original IPA intent can be reconciled');
  const original = snapshot(path.join(capsule, 'intent.json')), intent = original.value;
  need(intent.version === 1 && intent.id === id && intent.policy === policy && intent.sourceRoot === sourceRoot && !processExists(intent.owner?.pid), 'Original retained IPA intent owner or source differs');
  const directoryPath = path.dirname(intent.artifact);
  need(path.dirname(directoryPath) === path.join(releaseRoot, 'ios') && uuid.test(path.basename(directoryPath)) && intent.artifact === path.join(directoryPath, 'AglitAI.ipa'), 'Exact original IPA path required');
  const parent = directory(directoryPath);
  need(parentStamp(parent) === intent.parentIdentity && nativeVolume(directoryPath) === intent.nativeVolumeUUID, 'Original retained IPA parent or native volume changed');
  need(sourceState(sourceRoot).head === intent.sourceHead, 'Original retained IPA intent source advanced; preserve its frozen custody');
  const inventory = operations(path.join(releaseRoot, '.package-operations'), sourceRoot);
  const item = candidate(inventory.result.get(directoryPath) || [], releaseRoot, sourceRoot);
  need(item.built.source === intent.source && item.built.sha256 === intent.sha256 && Array.isArray(intent.originalEvidence) && intent.originalEvidence.length === item.evidence.length, 'Original retained IPA receipt custody differs');
  for (const row of intent.originalEvidence) {
    const current = item.evidence.find(value => value.file === row.file);
    need(current && current.sha256 === row.sha256 && stableStamp(fs.lstatSync(row.file, { bigint: true })) === row.stableIdentity, 'Original retained IPA evidence changed');
  }
  need(JSON.stringify(localPins(item, sourceRoot)) === JSON.stringify(intent.localPins) && JSON.stringify(item.groups) === JSON.stringify(intent.groups), 'Original local pins or command groups changed');
  nativeClosed(directoryPath, item.groups);
  let present;
  try { present = fs.lstatSync(intent.artifact, { bigint: true }); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (present) need(present.isFile() && !present.isSymbolicLink() && stableStamp(present) === intent.stableIdentity && await custody.digestArtifact(intent.artifact) === intent.sha256, 'Original IPA inode or bytes changed; preserve interrupted custody');
  const disposition = present ? 'cancelled-original-IPA-preserved' : 'original-intent-IPA-already-absent';
  if (!apply) return { state: 'preview', disposition, artifact: intent.artifact, evidence: capsule };
  assertLease(home); unchanged([original]); unchanged(item.evidence);
  need(sourceState(sourceRoot).head === intent.sourceHead && JSON.stringify(localPins(item, sourceRoot)) === JSON.stringify(intent.localPins), 'Original IPA source or local pins changed during reconciliation');
  nativeClosed(directoryPath, item.groups);
  if (present) {
    need(stableStamp(fs.lstatSync(intent.artifact, { bigint: true })) === intent.stableIdentity && await custody.digestArtifact(intent.artifact) === intent.sha256, 'Original IPA changed during cancellation');
    privateWrite(path.join(capsule, 'cancelled.json'), { version: 1, id, intentSha256: original.sha256, completedAt: new Date().toISOString(), outcome: disposition, artifact: intent.artifact, stableIdentity: intent.stableIdentity, sha256: intent.sha256 });
  } else {
    let absent = false; try { fs.lstatSync(intent.artifact); } catch (error) { if (error.code === 'ENOENT') absent = true; else throw error; }
    need(absent, 'Original IPA path reappeared; preserve interrupted custody');
    const disk = fs.statfsSync(releaseRoot, { bigint: true }), free = String(disk.bavail * disk.bsize);
    privateWrite(path.join(capsule, 'completion.json'), { version: 1, id, intentSha256: original.sha256, completedAt: new Date().toISOString(), artifact: intent.artifact, logicalBytes: intent.logicalBytes, freeBytesBefore: free, freeBytesAfter: free, settlement: disposition, recoveredBytesClaimed: '0', preserved: 'All source, receipts, signed archives, dSYM, selections and Store state' });
  }
  return { state: 'reconciled', disposition, artifact: intent.artifact, evidence: capsule, recoveredBytesClaimed: '0' };
}
async function main() {
  const args = process.argv.slice(2), apply = args.includes('--apply');
  const selected = args.filter(arg => arg !== '--apply' && arg !== '--preview');
  need(!(args.includes('--apply') && args.includes('--preview')) && args.filter(arg => arg === '--apply' || arg === '--preview').length <= 1 && (selected.length === 0 || selected.length === 2 && selected[0] === '--reconcile' && uuid.test(selected[1])), 'Use --preview (default), --apply, or --reconcile <exact-intent-uuid> with an optional mode');
  const options = { sourceRoot: path.resolve(__dirname, '../../..'), apply };
  console.log(JSON.stringify(selected.length ? await reconcile({ ...options, id: selected[1] }) : await collect(options)));
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { admission, collect, reconcile, groupAbsent, policy, observeStore, originalArchiveOwner, sealCopiedArchive, localPins };
