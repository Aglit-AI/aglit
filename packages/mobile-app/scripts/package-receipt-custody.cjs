'use strict';
// Generated release evidence, separate from source and from the selected receipt.
// Terminal records establish outcomes; they do not authorize output retirement.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const windows = () => require('../../../scripts/deploy/pipeline-windows-private.cjs');
const need = (condition, message) => { if (!condition) throw Error(message); };
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const stamp = s => [s.dev, s.ino, s.size, s.mode, s.uid, s.gid, s.nlink, s.mtimeNs, s.ctimeNs].map(String).join(':');
function canonical(file) {
  need(path.isAbsolute(file) && path.normalize(file) === file, 'Canonical package evidence path required');
  let current = file;
  while (!fs.existsSync(current)) {
    try { fs.lstatSync(current); throw Error('Package evidence link is unavailable'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    need(current !== path.dirname(current), 'Package evidence ancestor unavailable');
    current = path.dirname(current);
  }
  need(fs.realpathSync(current) === current, 'Package evidence symlink protected');
}
function directory(file, privateOnly = false) {
  canonical(file);
  const s = fs.lstatSync(file);
  need(s.isDirectory() && !s.isSymbolicLink() && (typeof process.getuid !== 'function' || s.uid === process.getuid()) && (process.platform === 'win32' || !(s.mode & (privateOnly ? 0o077 : 0o022))), 'Original package evidence directory required');
  if (process.platform === 'win32' && privateOnly) windows().admitPrivateDirectory(file);
}
function read(file) {
  canonical(file);
  let s;
  try { s = fs.lstatSync(file, { bigint: true }); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  need(s.isFile() && !s.isSymbolicLink() && s.nlink === 1n && s.size > 0n && s.size <= 16384n && (typeof process.getuid !== 'function' || s.uid === BigInt(process.getuid())) && (process.platform === 'win32' || !(s.mode & 0o077n)), 'Private original package receipt required');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    need(stamp(fs.fstatSync(fd, { bigint: true })) === stamp(s), 'Package evidence changed');
    const bytes = process.platform === 'win32' ? windows().heldPrivateBytes(file, 16384) : fs.readFileSync(fd);
    need(BigInt(bytes.length) === s.size && stamp(fs.fstatSync(fd, { bigint: true })) === stamp(s) && stamp(fs.lstatSync(file, { bigint: true })) === stamp(s), 'Package evidence changed');
    return { bytes, stamp: stamp(s), sha256: hash(bytes) };
  } finally { fs.closeSync(fd); }
}
function unchanged(file, previous) {
  const current = read(file);
  need(previous ? current && current.stamp === previous.stamp && current.bytes.equals(previous.bytes) : current === null, 'Selected package receipt changed; preserve both builds');
}
function syncDirectory(file) {
  // Windows does not expose POSIX directory fsync through node:fs.
  if (process.platform === 'win32') return;
  const fd = fs.openSync(file, fs.constants.O_RDONLY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function exclusive(file, bytes) {
  canonical(file);
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600);
  const created = fs.fstatSync(fd, { bigint: true });
  try {
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    syncDirectory(path.dirname(file));
  } catch (error) {
    const current = fs.lstatSync(file, { bigint: true });
    if (current.isFile() && current.dev === created.dev && current.ino === created.ino && current.uid === created.uid && current.nlink === 1n) fs.unlinkSync(file);
    throw error;
  }
}
function replace(file, bytes, previous) {
  unchanged(file, previous);
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  let owned;
  try {
    exclusive(temporary, bytes); owned = read(temporary);
    unchanged(file, previous);
    fs.renameSync(temporary, file);
    syncDirectory(path.dirname(file));
  } finally {
    if (owned) {
      const remaining = read(temporary);
      if (remaining) {
        need(remaining.stamp === owned.stamp && remaining.bytes.equals(owned.bytes), 'Package evidence temporary owner changed');
        fs.unlinkSync(temporary); syncDirectory(path.dirname(file));
      }
    }
  }
}
function validateBuild(built) {
  need(built && typeof built === 'object' && !Array.isArray(built) && Object.keys(built).sort().join(',') === 'artifact,directory,platform,sha256,source,version' && ['ios', 'android'].includes(built.platform) && /^[a-f0-9]{40}$/.test(built.source) && /^\d+\.\d+\.\d+$/.test(built.version) && /^[a-f0-9]{64}$/.test(built.sha256) && path.isAbsolute(built.directory) && built.artifact === path.join(built.directory, built.platform === 'ios' ? 'AglitAI.ipa' : 'app-release.aab'), 'Exact native package build receipt required');
}
async function digestArtifact(file) {
  canonical(file);
  const s = fs.lstatSync(file, { bigint: true });
  need(s.isFile() && !s.isSymbolicLink() && s.nlink === 1n && s.size > 0n && s.size <= 8n * 1024n ** 3n && (typeof process.getuid !== 'function' || s.uid === BigInt(process.getuid())) && (process.platform === 'win32' || !(s.mode & 0o022n)), 'Original native package artifact required');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    need(stamp(fs.fstatSync(fd, { bigint: true })) === stamp(s), 'Package artifact changed');
    const h = crypto.createHash('sha256'), deadline = Date.now() + 120000, buffer = Buffer.alloc(1024 * 1024);
    let count, chunks = 0;
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      need(Date.now() < deadline, 'Package artifact hash budget reached'); h.update(buffer.subarray(0, count));
      if (++chunks % 16 === 0) await new Promise(resolve => setImmediate(resolve));
    }
    need(stamp(fs.fstatSync(fd, { bigint: true })) === stamp(s) && stamp(fs.lstatSync(file, { bigint: true })) === stamp(s), 'Package artifact changed');
    return h.digest('hex');
  } finally { fs.closeSync(fd); }
}
async function begin(options) {
  const { action, platform, sourceRoot, source, version, outputDirectory, artifact, stateFile, home = os.homedir() } = options;
  need(['build', 'deploy', 'testflight', 'internal', 'production'].includes(action) && ['ios', 'android'].includes(platform) && /^[a-f0-9]{40}$/.test(source) && /^\d+\.\d+\.\d+$/.test(version), 'Native package operation identity required');
  directory(sourceRoot); directory(home);
  need(stateFile === path.join(sourceRoot, '.deploy-state', `mobile-app-${platform}-package.json`), 'Exact selected package receipt required');
  canonical(stateFile); canonical(outputDirectory);
  const releaseRoot = path.join(home, '.aglit-ai', 'pipelines', 'release-artifacts');
  const relative = path.relative(path.join(releaseRoot, platform), outputDirectory);
  need(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative) && artifact === path.join(outputDirectory, platform === 'ios' ? 'AglitAI.ipa' : 'app-release.aab'), 'Original native release output required');
  const previous = read(stateFile);
  if (previous) {
    const built = JSON.parse(previous.bytes); validateBuild(built);
    need(built.platform === platform, 'Selected package receipt belongs to another platform');
  }
  if (action !== 'build') {
    need(previous, 'Selected upload package receipt missing');
    const built = JSON.parse(previous.bytes);
    need(built.source === source && built.version === version && built.platform === platform && built.directory === outputDirectory && built.artifact === artifact, 'Upload differs from selected package receipt');
    need(await digestArtifact(artifact) === built.sha256, 'Upload package bytes changed');
  }
  canonical(releaseRoot); fs.mkdirSync(releaseRoot, { recursive: true }); directory(releaseRoot);
  const root = path.join(releaseRoot, '.package-operations');
  canonical(root);
  if (process.platform === 'win32') await windows().ensurePrivateDirectory(root);
  else try { fs.mkdirSync(root, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  // Existing evidence is never silently pruned to make another operation fit.
  directory(root, true);
  const inventory = fs.opendirSync(root); let entries = 0;
  try { while (inventory.readSync() !== null) need(++entries < 4096, 'Package operation evidence budget reached; reconcile original records'); }
  finally { inventory.closeSync(); }
  const archiveOwner = platform === 'ios' && process.platform === 'darwin'
    ? require('./package-native-output.cjs').originalArchiveOwner() : null;
  const bundleOwner = platform === 'android' && process.platform === 'darwin'
    ? require('./android-copied-bundle-custody.cjs').originalOwner() : null;
  const id = crypto.randomUUID(), capsule = path.join(root, id);
  if (process.platform === 'win32') windows().createExclusiveDirectory(capsule);
  else fs.mkdirSync(capsule, { mode: 0o700 });
  syncDirectory(root);
  if (previous) exclusive(path.join(capsule, 'previous-package-receipt.json'), previous.bytes);
  const file = path.join(capsule, 'operation.json');
  let record = { version: process.platform === 'darwin' ? 2 : 1, ...(process.platform === 'darwin' ? { retentionPolicy: platform === 'ios' ? 'superseded-internal-ipa-v1' : null, nativeChildren: [] } : {}), ...(archiveOwner ? { copiedArchivePolicy: archiveOwner.policy, archiveNativeOwner: archiveOwner.owner } : {}), ...(bundleOwner ? { copiedBundlePolicy: bundleOwner.policy, bundleNativeOwner: bundleOwner.owner } : {}), id, action, platform, sourceRoot, source, marketingVersion: version, outputDirectory, artifact, stateFile, createdAt: new Date().toISOString(), owner: { pid: process.pid, parentPid: process.ppid, platform: process.platform }, previousReceiptSha256: previous?.sha256 || null, state: action === 'build' ? 'building' : 'uploading' };
  exclusive(file, `${JSON.stringify(record)}\n`);
  let expected = read(file), closed = false, published = false;
  function update(fields) {
    const next = { ...record, ...fields };
    replace(file, `${JSON.stringify(next)}\n`, expected);
    record = next; expected = read(file);
  }
  return {
    evidence: file,
    nativeStarted(pid, isolatedProcessGroup) {
      need(!closed && Number.isSafeInteger(pid) && pid > 1 && typeof isolatedProcessGroup === 'boolean', 'Original native package command required');
      const children = record.nativeChildren || [];
      need(children.length < 4 && !children.some(child => child.pid === pid), 'Native package command evidence budget reached');
      update({ nativeChildren: [...children, { pid, isolatedProcessGroup, startedAt: new Date().toISOString() }] });
    },
    nativeExited(pid, exitCode) {
      const children = record.nativeChildren || [];
      need(!closed && children.some(child => child.pid === pid && !child.exitedAt), 'Original pending native package command required');
      const child = children.find(item => item.pid === pid);
      const groupAbsent = process.platform === 'darwin' && child.isolatedProcessGroup && require('./package-native-output.cjs').groupAbsent(pid);
      update({ nativeChildren: children.map(item => item.pid === pid ? { ...item, exitCode, exitedAt: new Date().toISOString(), groupAbsent: Boolean(groupAbsent) } : item) });
      return Boolean(groupAbsent);
    },
    async publish(built) {
      need(action === 'build' && !closed && !published, 'Original pending build operation required');
      validateBuild(built);
      need(built.source === source && built.version === version && built.platform === platform && built.directory === outputDirectory && built.artifact === artifact, 'Completed build identity changed');
      directory(outputDirectory);
      need(await digestArtifact(artifact) === built.sha256, 'Completed package bytes differ from build receipt');
      const bytes = Buffer.from(`${JSON.stringify(built)}\n`);
      exclusive(path.join(capsule, 'built-package-receipt.json'), bytes);
      canonical(path.dirname(stateFile)); fs.mkdirSync(path.dirname(stateFile), { recursive: true }); directory(path.dirname(stateFile));
      replace(stateFile, bytes, previous);
      published = true;
      update({ selectedReceiptSha256: hash(bytes), state: 'built' });
    },
    finish(success) {
      need(!closed && typeof success === 'boolean', 'Original unfinished package operation required');
      if (success) need(action !== 'build' || published, 'Successful build receipt must be published');
      if (action !== 'build') unchanged(stateFile, previous);
      const nativeClosed = process.platform === 'darwin' && record.nativeChildren?.length > 0 && record.nativeChildren.every(child => child.isolatedProcessGroup && child.exitCode === 0 && child.groupAbsent && require('./package-native-output.cjs').groupAbsent(child.pid));
      update({ state: success ? action === 'build' ? 'built' : 'upload-succeeded' : action === 'build' ? 'build-attention' : 'upload-attention', selectedReceiptPublished: published, finishedAt: new Date().toISOString(), nativeDescendantClosureVerified: false, ownedNativeCommandGroupsClosed: Boolean(nativeClosed) });
      closed = true;
    },
  };
}
module.exports = { begin, read, validateBuild, digestArtifact };
