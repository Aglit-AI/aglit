'use strict';
// Native command ownership and archive witnesses; no collection or pool quotas.
const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const custody=require('./package-receipt-custody.cjs');
const need=(ok,message)=>{if(!ok)throw Error(message);};
const archivePolicy='superseded-original-ios-copied-archive-v1';
const archiveProgram=path.join(__dirname,'ios-copied-archive-custody.py');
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
function groupAbsent(pid) {
  need(Number.isSafeInteger(pid) && pid > 1, 'Original native process group required');
  try { process.kill(-pid, 0); return false; }
  catch (error) { if (error.code === 'ESRCH') return true; if (error.code === 'EPERM') return false; throw error; }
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
module.exports={groupAbsent,originalArchiveOwner,sealCopiedArchive};
