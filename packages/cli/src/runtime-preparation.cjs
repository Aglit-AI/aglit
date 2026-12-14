'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const {execFileSync, spawnSync} = require('node:child_process');
const permits = new WeakMap();
const fields = ['dev', 'ino', 'mode', 'uid', 'gid', 'nlink', 'size', 'mtimeNs', 'ctimeNs'];
function directoryFor(executable) {
  return process.platform === 'darwin' ? path.resolve(executable, '../../..') : path.dirname(executable);
}
// Metadata only: ctime cannot be restored with utimes. Include every directory,
// file and link so additions, removals, replacements and edits invalidate trust.
// Never persist this digest as authority; only this process can issue a permit.
function snapshot(directory, visit, executed) {
  const actual = fs.realpathSync(directory);
  if ((process.platform === 'win32' ? actual.toLowerCase() !== directory.toLowerCase() : actual !== directory))
    throw Error('Canonical candidate required');
  const digest = crypto.createHash('sha256');
  let count = 0;
  function walk(file, relative) {
    if (++count > 200000) throw Error('Candidate tree exceeds limit');
    const stat = fs.lstatSync(file, {bigint: true});
    if (stat.isSymbolicLink()) {
      const target = path.relative(directory, fs.realpathSync(file));
      if (target === '..' || target.startsWith('..' + path.sep) || path.isAbsolute(target))
        throw Error('Candidate link escapes verified tree');
    }
    if (!stat.isFile() && !stat.isDirectory() && !stat.isSymbolicLink()) throw Error('Unsupported candidate entry');
    // macOS adds com.apple.macl to a new app bundle a few seconds after its first
    // launch (the execution warm-up), which moves the directory's ctime: both Agle and
    // Brian failed their first 5.0.25152 preparation on it. A directory's entries are
    // covered by the walk's names, and every file keeps its own ctime, so leave
    // directory ctime out; file and link metadata stays complete.
    digest.update(JSON.stringify([relative, ...fields.map(key =>
      key === 'ctimeNs' && (stat.isDirectory() || file === executed) ? null : String(stat[key])),
      stat.isSymbolicLink() ? fs.readlinkSync(file) : null]) + '\n');
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) walk(path.join(file, name), relative + '/' + name);
    } else if (stat.isFile()) visit?.(file);
  }
  walk(directory, '');
  return digest.digest('hex');
}
function identity(executable, release) {
  return JSON.stringify([executable, release.sha256, release.version, release.sourceCommit,
    release.windowsSigningPolicy, release.treeSha256, release.executableSha256]);
}
// The first execution of a binary the OS has not run before pays its one-time
// validation (macOS AMFI/dyld closure, Windows Defender): 7.9 s on Brian for a
// fresh copy, then 0.15 s. Pay it here, while the original Desktop still serves,
// instead of inside the restart. The verified binary runs as plain Node and
// exits: no Desktop app, profile, port, lock or IPC. Best effort: a build that
// disables the RunAsNode fuse just starts cold, as before.
// Electron's fuse wire: sentinel, version byte, length byte, then one byte per
// fuse with RunAsNode first. Without that fuse `-e 0` would start the Desktop.
const FUSE_SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
function runAsNodeFuse(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const chunk = Buffer.alloc(1024 * 1024), keep = FUSE_SENTINEL.length + 2;
    let carry = Buffer.alloc(0), read;
    while ((read = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      const window = Buffer.concat([carry, chunk.subarray(0, read)]);
      const at = window.indexOf(FUSE_SENTINEL);
      if (at >= 0) {
        const tail = Buffer.alloc(keep + 1);
        const got = fs.readSync(fd, tail, 0, tail.length, null);
        const wire = Buffer.concat([window.subarray(at + FUSE_SENTINEL.length), tail.subarray(0, got)]);
        return wire.length >= 3 && wire[1] >= 1 && wire[2] === 0x31;
      }
      carry = window.subarray(Math.max(0, window.length - keep));
    }
    return false;
  } finally { fs.closeSync(fd); }
}
function warmExecution(executable) {
  const framework = process.platform === 'darwin'
    ? path.join(directoryFor(executable), 'Contents/Frameworks/Electron Framework.framework/Electron Framework') : executable;
  try {
    // The framework's top-level binary is a link into Versions/; read its target inside the tree.
    const actual = fs.realpathSync(framework), relative = path.relative(directoryFor(executable), actual);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !runAsNodeFuse(actual)) return false;
  } catch { return false; }
  const env = {ELECTRON_RUN_AS_NODE: '1', PATH: process.platform === 'win32' ? process.env.PATH || '' : '/usr/bin:/bin'};
  for (const key of ['HOME', 'TMPDIR', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE']) if (process.env[key]) env[key] = process.env[key];
  try {
    return spawnSync(executable, ['-e', '0'], {cwd: os.tmpdir(), env, stdio: 'ignore', timeout: 60000, windowsHide: true}).status === 0;
  } catch { return false; /* Launch still verifies and starts the candidate normally. */ }
}
async function prepare(executable, release, verify, mark = () => {}) {
  const directory = directoryFor(executable);
  const before = snapshot(directory);
  // Windows stamps a new change time on an executable at its first run. Every
  // update to 5.0.25912 failed on it (Iris: only "Aglit AI.exe" ctime moved).
  // Compare that one file without its change time, then verify it again below.
  const ran = process.platform === 'win32' ? path.join(directory, path.basename(executable)) : undefined;
  const beforeRun = ran ? snapshot(directory, undefined, ran) : before;
  verify(executable, release);
  mark('codesignDone');
  if (process.platform === 'darwin') {
    execFileSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',
      ['-f', directory], {timeout: 60000, stdio: 'pipe'});
    mark('registrationDone');
  }
  // Bounded memory, no execution, profile, port, lock or IPC. Do not follow links.
  const buffer = Buffer.alloc(1024 * 1024);
  snapshot(directory, file => {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try { while (fs.readSync(fd, buffer, 0, buffer.length, null)) { /* page cache */ } }
    finally { fs.closeSync(fd); }
  });
  mark('cacheWarmDone');
  mark(warmExecution(executable) ? 'executionWarmDone' : 'executionWarmSkipped');
  let trusted = snapshot(directory);
  if (trusted !== before) {
    if (!ran || snapshot(directory, undefined, ran) !== beforeRun) throw Error('Candidate changed during preparation');
    // Nothing but the executed file's change time moved. Check its publisher and
    // contents again, and trust the tree only if it stayed still meanwhile.
    verify(executable, release);
    if (snapshot(directory) !== trusted) throw Error('Candidate changed during preparation');
  }
  const permit = Object.freeze({});
  permits.set(permit, {identity: identity(executable, release), directory, snapshot: trusted});
  return permit;
}
function assertPrepared(permit, executable, release) {
  const saved = permits.get(permit);
  if (!saved || saved.identity !== identity(executable, release) ||
      snapshot(saved.directory) !== saved.snapshot) throw Error('Prepared candidate identity changed; launch refused');
}
function consume(permit, executable, release) {
  try { assertPrepared(permit, executable, release); }
  finally { permits.delete(permit); }
}
module.exports = {prepare, assertPrepared, consume};
