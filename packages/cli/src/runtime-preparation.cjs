'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const permits = new WeakMap();
const fields = ['dev', 'ino', 'mode', 'uid', 'gid', 'nlink', 'size', 'mtimeNs', 'ctimeNs'];
function directoryFor(executable) {
  return process.platform === 'darwin' ? path.resolve(executable, '../../..') : path.dirname(executable);
}
// Metadata only: ctime cannot be restored with utimes. Include every directory,
// file and link so additions, removals, replacements and edits invalidate trust.
// Never persist this digest as authority; only this process can issue a permit.
function snapshot(directory, visit) {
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
    digest.update(JSON.stringify([relative, ...fields.map(key => String(stat[key])),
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
async function prepare(executable, release, verify, mark = () => {}) {
  const directory = directoryFor(executable);
  const before = snapshot(directory);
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
  if (snapshot(directory) !== before) throw Error('Candidate changed during preparation');
  const permit = Object.freeze({});
  permits.set(permit, {identity: identity(executable, release), directory, snapshot: before});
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
