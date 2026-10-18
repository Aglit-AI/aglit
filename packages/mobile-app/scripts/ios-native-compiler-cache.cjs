'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');

// The same source-local lane is used by unsigned and direct archive builds.
// Release UUIDs identify immutable outputs, never reusable compiler storage.
function compilerDirectory(iosRoot, env = process.env) {
  const source = fs.realpathSync(iosRoot);
  const toolchain = crypto.createHash('sha256').update([
    execFileSync('xcodebuild', ['-version'], { env, encoding: 'utf8', timeout: 10000, maxBuffer: 65536 }),
    execFileSync('xcrun', ['--sdk', 'iphoneos', '--show-sdk-build-version'], { env, encoding: 'utf8', timeout: 10000, maxBuffer: 65536 }),
    process.arch,
  ].join('\n')).digest('hex').slice(0, 20);
  return path.join(source, 'build/local-compiler', toolchain);
}
function ownedDirectory(directory) {
  const s = fs.lstatSync(directory);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid() || s.mode & 0o022 || fs.realpathSync(directory) !== directory) {
    throw Error('Original owned native compiler directory required');
  }
}
function acquireCompilerCache(iosRoot, env = process.env) {
  if (process.platform !== 'darwin') throw Error('Native macOS compiler cache required');
  const source = fs.realpathSync(iosRoot), directory = compilerDirectory(source, env);
  ownedDirectory(source);
  const root = path.dirname(directory);
  for (const current of [path.dirname(root), root]) {
    if (!fs.existsSync(current)) fs.mkdirSync(current, { mode: 0o700 });
    ownedDirectory(current);
  }
  const lock = path.join(root, '.compiler-lock');
  // Never infer a crashed owner is disposable or allocate another lane to evade it.
  fs.mkdirSync(lock, { mode: 0o700 });
  const owner = path.join(lock, 'owner.json');
  const bytes = JSON.stringify({ version: 1, kind: 'ios-native-compiler-cache', pid: process.pid, source, directory, startedAt: Date.now() }) + '\n';
  fs.writeFileSync(owner, bytes, { flag: 'wx', mode: 0o600 });
  const lockIdentity = fs.lstatSync(lock), ownerIdentity = fs.lstatSync(owner);
  const requireOriginalOwner = () => {
    ownedDirectory(lock);
    const l = fs.lstatSync(lock), s = fs.lstatSync(owner);
    if (l.dev !== lockIdentity.dev || l.ino !== lockIdentity.ino || !s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.uid !== process.getuid() || s.mode & 0o077 || s.dev !== ownerIdentity.dev || s.ino !== ownerIdentity.ino || s.size !== ownerIdentity.size || s.mtimeMs !== ownerIdentity.mtimeMs || s.ctimeMs !== ownerIdentity.ctimeMs || fs.readFileSync(owner, 'utf8') !== bytes) {
      throw Error('Native compiler cache owner changed; preserved');
    }
  };
  try {
    const entries = fs.readdirSync(root).filter(name => name !== '.compiler-lock');
    if (entries.some(name => !/^[a-f0-9]{20}$/.test(name))) throw Error('Unknown native compiler cache content preserved');
    for (const name of entries) ownedDirectory(path.join(root, name));
    if (!fs.existsSync(directory)) {
      if (entries.length >= 2) throw Error('Native compiler toolchain slots full; retire an unused original cache before adding another');
      fs.mkdirSync(directory, { mode: 0o700 });
    }
    ownedDirectory(directory);
  } catch (error) {
    // No compiler has started, so only this unchanged reservation can be closed.
    requireOriginalOwner(); fs.unlinkSync(owner); fs.rmdirSync(lock);
    throw error;
  }
  let closed = false;
  const close = () => {
    if (closed) return;
    requireOriginalOwner();
    fs.unlinkSync(owner); fs.rmdirSync(lock); closed = true;
  };
  return { directory, close, closeAfterFailure() {
    // A reported compiler failure is not proof that all native children stopped.
    // Release only our unchanged lock after complete process/open-file checks.
    const pattern = directory.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const [command, args, timeout] of [
      ['/usr/bin/pgrep', ['-f', pattern], 5000],
      ['/usr/bin/sudo', ['-n', '/usr/sbin/lsof', '-nP', '+D', directory, '-Fn'], 60000],
    ]) {
      const r = spawnSync(command, args, { encoding: 'utf8', timeout, maxBuffer: 262144 });
      if (r.error || r.status !== 1 || r.stdout.trim() || r.stderr.trim()) throw Error('Native compiler outcome remains active or unknown; original cache lock preserved');
    }
    close();
  } };
}
module.exports = { compilerDirectory, acquireCompilerCache };
