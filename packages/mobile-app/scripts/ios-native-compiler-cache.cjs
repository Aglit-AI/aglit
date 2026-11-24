'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');

const retainedCompilerBytes = 12 * 1024 ** 3;
const regenerableCompilerPaths = [
  'Index.noindex', 'Build/Intermediates.noindex', 'ModuleCache.noindex',
  'SDKStatCaches.noindex', 'Build/Products', 'CompilationCache.noindex',
];

// All source snapshots share this original-user compiler pool. A new source
// or release UUID must not allocate another permanent compiler cache.
function compilerRoot() {
  return path.join(os.homedir(), '.aglit-ai/pipelines/cache/ios-native-compiler');
}
function compilerDirectory(iosRoot, env = process.env) {
  fs.realpathSync(iosRoot);
  const toolchain = crypto.createHash('sha256').update([
    execFileSync('xcodebuild', ['-version'], { env, encoding: 'utf8', timeout: 10000, maxBuffer: 65536 }),
    execFileSync('xcrun', ['--sdk', 'iphoneos', '--show-sdk-build-version'], { env, encoding: 'utf8', timeout: 10000, maxBuffer: 65536 }),
    process.arch,
  ].join('\n')).digest('hex').slice(0, 20);
  return path.join(compilerRoot(), toolchain);
}
function ownedDirectory(directory) {
  const s = fs.lstatSync(directory);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid() || s.mode & 0o022 || fs.realpathSync(directory) !== directory) {
    throw Error('Original owned native compiler directory required');
  }
}
function compilerCacheIdle(directory, deadline) {
  const unknown = () => Error('Native compiler outcome remains unknown; original cache lock preserved');
  const run = (command, args) => {
    const timeout = deadline - Date.now();
    if (timeout <= 0) throw unknown();
    const result = spawnSync(command, args, { encoding: 'utf8', timeout, maxBuffer: 32 * 1024 ** 2 });
    if (result.error || result.stderr?.trim() || ![0, 1].includes(result.status)) throw unknown();
    return result;
  };
  const pattern = directory.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const processesIdle = () => {
    const result = run('/usr/bin/pgrep', ['-f', pattern]);
    if (result.status === 0 && /^\d+(?:\n\d+)*$/.test(result.stdout.trim())) return false;
    if (result.status !== 1 || result.stdout.trim()) throw unknown();
    return true;
  };
  if (!processesIdle()) return false;

  // The deploy compiler and its services run as this user. Require an
  // owner-only cache with no ACLs before relying on a same-user inventory.
  for (const cache of [path.dirname(directory), directory]) {
    ownedDirectory(cache);
    const listing = run('/bin/ls', ['-lde', cache]);
    if (fs.lstatSync(cache).mode & 0o077 || listing.status !== 0 || listing.stdout.trimEnd().includes('\n')) throw unknown();
  }
  const fd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const inventory = run('/usr/sbin/lsof', ['-nP', '+D', directory, '-Fpfn']);
    let pid, descriptor, sawProbe = false, busy = false;
    for (const line of inventory.stdout.split('\n').filter(Boolean)) {
      if (/^p\d+$/.test(line)) { pid = Number(line.slice(1)); descriptor = undefined; if (pid !== process.pid) busy = true; }
      else if (line.startsWith('f') && pid !== undefined) descriptor = line.slice(1);
      else if (line.startsWith('n') && descriptor !== undefined) {
        if (pid === process.pid && descriptor === String(fd) && line.slice(1) === directory) sawProbe = true;
        else busy = true;
      } else throw unknown();
    }
    // Some macOS lsof versions exit 1 for unmatched files during +D, even
    // with a match. Require our own open directory to prove visibility.
    if (!sawProbe) throw unknown();
    return !busy && processesIdle();
  } finally { fs.closeSync(fd); }
}
function allocatedBytes(directories, deadline) {
  const result = spawnSync('/usr/bin/du', ['-skx', ...directories], {
    encoding: 'utf8', timeout: Math.max(1, deadline - Date.now()), maxBuffer: 65536,
  });
  const sizes = result.stdout?.trimEnd().split('\n');
  if (result.status !== 0 || result.error || result.stderr?.trim() || sizes?.length !== directories.length) {
    throw Error('Compiler cache size inventory unavailable');
  }
  return sizes.reduce((total, line, i) => {
    const [size, reportedPath] = line.split('\t');
    const sum = total + Number(size) * 1024;
    if (!/^\d+$/.test(size) || !Number.isSafeInteger(sum) || reportedPath !== directories[i]) {
      throw Error('Compiler cache size inventory changed');
    }
    return sum;
  }, 0);
}

function generatedCompilerTree(directory, device, deadline) {
  ownedDirectory(directory);
  const pending = [directory];
  let count = 0;
  while (pending.length) {
    if (++count > 200000 || Date.now() >= deadline) throw Error('Compiler cache cleanup inventory exceeded its bound');
    const entry = pending.pop(), stat = fs.lstatSync(entry);
    if (stat.dev !== device || stat.uid !== process.getuid() || path.basename(entry) === '.git') {
      throw Error('Unowned compiler cache entry preserved');
    }
    if (stat.isDirectory()) for (const name of fs.readdirSync(entry)) pending.push(path.join(entry, name));
    else if (!stat.isFile() && !stat.isSymbolicLink()) throw Error('Unknown compiler cache entry preserved');
  }
}

function retainCompilerBudget(root, selected, requireOriginalOwner) {
  const deadline = Date.now() + 30000;
  const directories = fs.readdirSync(root).filter(name => name !== '.compiler-lock').map(name => {
    if (!/^[a-f0-9]{20}$/.test(name)) throw Error('Unknown native compiler cache content preserved');
    const directory = path.join(root, name);
    ownedDirectory(directory);
    return directory;
  });
  if (allocatedBytes(directories, deadline) <= retainedCompilerBytes) return;

  // Prefer dropping disposable data from the inactive toolchain. Keep the
  // selected Xcode CAS warm until every cheaper cache has been considered.
  directories.sort((a, b) => Number(a === selected) - Number(b === selected));
  for (const relative of regenerableCompilerPaths) {
    for (const directory of directories) {
      const candidate = path.join(directory, relative);
      if (!fs.existsSync(candidate)) continue;
      if (!compilerCacheIdle(directory, deadline)) continue;
      generatedCompilerTree(candidate, fs.lstatSync(directory).dev, deadline);
      if (!compilerCacheIdle(directory, deadline)) continue;
      requireOriginalOwner();
      fs.rmSync(candidate, { recursive: true });
      if (allocatedBytes(directories, deadline) <= retainedCompilerBytes) return;
    }
  }
  throw Error('Retained compiler cache exceeds 12 GiB; unverified or unclassified files remain');
}
function requiredNativeComponents(env, compiledResources) {
  const read = args => execFileSync('/usr/bin/xcrun', args, { env, encoding: 'utf8', timeout: 20000, maxBuffer: 4 * 1024 * 1024 });
  let xcodebuild, xcodeVersion, sdkVersion, sdkBuild;
  try {
    xcodebuild = fs.realpathSync(read(['--find', 'xcodebuild']).trim());
    xcodeVersion = execFileSync(xcodebuild, ['-version'], { env, encoding: 'utf8', timeout: 10000, maxBuffer: 65536 }).trim();
    sdkVersion = read(['--sdk', 'iphoneos', '--show-sdk-version']).trim();
    sdkBuild = read(['--sdk', 'iphoneos', '--show-sdk-build-version']).trim();
  } catch {
    throw Error('Selected Xcode device SDK unavailable; no compiler reservation created');
  }
  // These archives target iphoneos. Xcode verifies the actual asset compilation,
  // and the optional compiled-resource receipt is validated before admission.
  return { kind: 'aglit-ios-required-components-v1', xcodebuild, xcodeVersion,
    deviceSdk: { version: sdkVersion, build: sdkBuild }, ...(compiledResources ? { compiledResources } : {}) };
}
// A build stopped by the disk reserve or a crash never reaches close(), so its
// lock outlives it. Reclaim it only when the owner pid is dead, the lock has
// settled, and lsof/pgrep prove every cache slot idle; otherwise preserve it.
function reclaimDeadCompilerLock(root, lock, owner) {
  const held = () => Error('Native compiler cache lock held by another build; preserved');
  ownedDirectory(lock);
  const entries = fs.readdirSync(lock);
  if (entries.some(name => name !== 'owner.json')) throw held();
  let recorded = null;
  if (entries.length) {
    const s = fs.lstatSync(owner);
    if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.uid !== process.getuid() || s.size > 65536) throw held();
    try { recorded = JSON.parse(fs.readFileSync(owner, 'utf8')); } catch { throw held(); }
    if (recorded?.kind !== 'ios-native-compiler-cache' || !Number.isInteger(recorded.pid) || recorded.pid <= 0) throw held();
    if (recorded.pid === process.pid) throw held();
    try { process.kill(recorded.pid, 0); throw held(); }
    catch (error) { if (error.code !== 'ESRCH') throw error.code === 'EPERM' ? held() : error; }
  }
  // An empty lock may be a live owner between mkdir and its owner write.
  const settledMs = entries.length ? 5000 : 60000;
  if (Date.now() - fs.lstatSync(lock).mtimeMs < settledMs) throw held();
  const deadline = Date.now() + 120000;
  for (const name of fs.readdirSync(root)) {
    if (name === '.compiler-lock') continue;
    if (!/^[a-f0-9]{20}$/.test(name)) throw Error('Unknown native compiler cache content preserved');
    if (!compilerCacheIdle(path.join(root, name), deadline)) throw held();
  }
  if (entries.length) fs.unlinkSync(owner);
  fs.rmdirSync(lock);
  console.warn(JSON.stringify({ phase: 'ios-native-compiler-lock-reclaimed', deadPid: recorded?.pid ?? null, startedAt: recorded?.startedAt ?? null }));
}
function acquireCompilerCache(iosRoot, env = process.env, compiledResources = null) {
  if (process.platform !== 'darwin') throw Error('Native macOS compiler cache required');
  const source = fs.realpathSync(iosRoot);
  ownedDirectory(source);
  // A retained old writer must settle in its original source-local namespace.
  // Switching cache locations must never evade its active or unknown lock.
  let legacyOwner;
  try { legacyOwner = fs.lstatSync(path.join(source, 'build/local-compiler/.compiler-lock')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (legacyOwner) throw Error('Original source-local compiler owner must settle before shared cache admission');
  if (compiledResources) {
    let admitted;
    if (compiledResources.kind === 'aglit-ios-development-compiled-resources-v1') {
      if (source !== path.join(compiledResources.generatedRoot, 'packages/mobile-app/ios')) throw Error('Original generated Dev iOS source required');
      admitted = require('../../../scripts/deploy/ios-development-compiled-resources.cjs').readDevelopmentCompiledResources(
        compiledResources.sourceRoot, compiledResources.nativeRef, compiledResources.developmentRoot, compiledResources.manifest);
    } else {
      const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: source, encoding: 'utf8' }).trim();
      if (source !== path.join(root, 'packages/mobile-app/ios')) throw Error('Original iOS source required for compiled resources');
      const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
      admitted = require('../../../scripts/deploy/ios-compiled-resources.cjs').readCompiledResources(root, revision, compiledResources.manifest);
    }
    if (!admitted || JSON.stringify(admitted) !== JSON.stringify(compiledResources)) throw Error('Compiled resource admission changed');
  }
  const requiredComponents = requiredNativeComponents(env, compiledResources);
  const directory = compilerDirectory(source, env);
  const root = path.dirname(directory);
  // Validate every original-user parent; do not follow a substituted cache link.
  const home = fs.realpathSync(os.homedir());
  if (root !== path.join(home, '.aglit-ai/pipelines/cache/ios-native-compiler')) throw Error('Original shared compiler root required');
  for (const current of [home, path.join(home, '.aglit-ai'), path.join(home, '.aglit-ai/pipelines'), path.join(home, '.aglit-ai/pipelines/cache'), root]) {
    if (!fs.existsSync(current)) fs.mkdirSync(current, { mode: 0o700 });
    ownedDirectory(current);
  }
  const lock = path.join(root, '.compiler-lock');
  const owner = path.join(lock, 'owner.json');
  // Never allocate another lane to evade a lock. A lock is reclaimed only when
  // its recorded owner process is gone and no compiler uses any cache slot.
  try { fs.mkdirSync(lock, { mode: 0o700 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    reclaimDeadCompilerLock(root, lock, owner);
    fs.mkdirSync(lock, { mode: 0o700 });
  }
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
  const maintainRetainedCache = () => {
    try { retainCompilerBudget(root, directory, requireOriginalOwner); }
    catch (error) { console.warn('iOS compiler cache retention deferred: ' + error.message); }
  };
  maintainRetainedCache();
  let closed = false;
  const close = () => {
    if (closed) return;
    requireOriginalOwner();
    maintainRetainedCache();
    requireOriginalOwner();
    fs.unlinkSync(owner); fs.rmdirSync(lock); closed = true;
  };
  const nativeCacheArguments = () => {
    const xcodeMajor = Number(/^Xcode (\d+)\b/.exec(requiredComponents.xcodeVersion)?.[1]);
    if (!(xcodeMajor >= 26)) return [];
    requireOriginalOwner();
    const cas = path.join(directory, 'CompilationCache.noindex');
    try { fs.mkdirSync(cas, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    ownedDirectory(cas);
    return [
      'C_COMPILER_LAUNCHER=',
      'COMPILATION_CACHE_ENABLE_CACHING=YES',
      'COMPILATION_CACHE_ENABLE_DIAGNOSTIC_REMARKS=YES',
      'COMPILATION_CACHE_ENABLE_PLUGIN=NO',
      'COMPILATION_CACHE_KEEP_CAS_DIRECTORY=YES',
      'COMPILATION_CACHE_LIMIT_SIZE=5368709120',
      'COMPILATION_CACHE_REMOTE_SERVICE_PATH=',
      'COMPILATION_CACHE_CAS_PATH=' + cas,
    ];
  };
  return { directory, requiredComponents, nativeCacheArguments, close, closeAfterFailure() {
    if (closed) return;
    const deadline = Date.now() + 30000;
    do {
      requireOriginalOwner();
      if (compilerCacheIdle(directory, deadline)) { close(); return; }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(1000, remaining));
    } while (Date.now() < deadline);
    throw Error('Native compiler still active; original cache lock preserved');
  } };
}
module.exports = { compilerDirectory, acquireCompilerCache };
