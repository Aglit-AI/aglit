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
function readCompilerLock(lock) {
  ownedDirectory(lock);
  const directory = fs.lstatSync(lock);
  const file = path.join(lock, 'owner.json');
  const owner = fs.lstatSync(file);
  if (directory.mode & 0o077 || !owner.isFile() || owner.isSymbolicLink() || owner.uid !== process.getuid() ||
      owner.nlink !== 1 || owner.mode & 0o077 || owner.size < 1 || owner.size > 4096 ||
      JSON.stringify(fs.readdirSync(lock)) !== '["owner.json"]') throw Error('Unknown native compiler lock');
  const stamp = stat => [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
  const bytes = fs.readFileSync(file);
  const value = JSON.parse(bytes);
  return {
    value,
    unchanged: () => stamp(directory) === stamp(fs.lstatSync(lock)) &&
      stamp(owner) === stamp(fs.lstatSync(file)) && fs.readFileSync(file).equals(bytes),
  };
}
function compilerOwnerExited(pid) {
  if (!Number.isSafeInteger(pid) || pid < 2) return false;
  try { process.kill(pid, 0); } catch (error) { return error.code === 'ESRCH'; }
  return false;
}
function archiveClosedCompilerLock(root, lock) {
  const original = readCompilerLock(lock);
  const owner = original.value;
  if (owner.version !== 1 || owner.kind !== 'ios-native-compiler-cache' ||
      typeof owner.directory !== 'string' || path.dirname(owner.directory) !== root ||
      !/^[a-f0-9]{20}$/.test(path.basename(owner.directory)) ||
      typeof owner.source !== 'string' || !path.isAbsolute(owner.source) ||
      !compilerOwnerExited(owner.pid) || !compilerCacheIdle(owner.directory, Date.now() + 30000)) return false;

  // Serialize the final identity check and rename across concurrent retries.
  const guard = path.join(path.dirname(root), '.ios-native-compiler-recovery');
  fs.mkdirSync(guard, { mode: 0o700 });
  try {
    if (!original.unchanged() || !compilerOwnerExited(owner.pid)) return false;
    const archive = fs.mkdtempSync(path.join(path.dirname(root), 'closed-compiler-lock-'));
    fs.renameSync(lock, path.join(archive, 'lock'));
    return true;
  } finally { fs.rmdirSync(guard); }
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
  let xcodebuild, xcodeVersion, sdkVersion, sdkBuild, runtimes, images = {};
  try {
    xcodebuild = fs.realpathSync(read(['--find', 'xcodebuild']).trim());
    xcodeVersion = execFileSync(xcodebuild, ['-version'], { env, encoding: 'utf8', timeout: 10000, maxBuffer: 65536 }).trim();
    sdkVersion = read(['--sdk', 'iphoneos', '--show-sdk-version']).trim();
    sdkBuild = read(['--sdk', 'iphoneos', '--show-sdk-build-version']).trim();
    if (!compiledResources) {
      runtimes = JSON.parse(read(['simctl', 'list', 'runtimes', '--json']));
      if (!Array.isArray(runtimes.runtimes) || runtimes.runtimes.length > 256) throw Error('Invalid native component inventory');
    }
  } catch {
    throw Error('Selected Xcode component inventory unavailable; no compiler reservation created');
  }
  // This device build copies already compiled resources. The caller's receipt
  // was revalidated against the exact checkout and cache before component admission.
  if (compiledResources) return { kind: 'aglit-ios-required-components-v1', xcodebuild, xcodeVersion, deviceSdk: { version: sdkVersion, build: sdkBuild }, compiledResources };
  // Bundled runtimes need not have a separately registered disk image. Retain
  // matching image metadata when available without making it an admission rule.
  try {
    const value = JSON.parse(read(['simctl', 'runtime', 'list', '--json']));
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length <= 256) images = value;
  } catch { /* The available runtime inventory remains authoritative. */ }
  const availableIosRuntimes = [];
  for (const runtime of runtimes.runtimes) {
    if (runtime?.isAvailable !== true || !/^com\.apple\.CoreSimulator\.SimRuntime\.iOS-[0-9-]+$/.test(runtime.identifier || '')) continue;
    if (!/^\d+(?:\.\d+){1,2}$/.test(runtime.version || '') || !/^[A-Za-z0-9]{1,32}$/.test(runtime.buildversion || '')) continue;
    const image = Object.values(images).find(value => value?.state === 'Ready' && value.platformIdentifier === 'com.apple.platform.iphonesimulator' && value.runtimeIdentifier === runtime.identifier && value.build === runtime.buildversion);
    if (typeof runtime.bundlePath !== 'string' || typeof runtime.runtimeRoot !== 'string' || !path.isAbsolute(runtime.bundlePath) || !path.isAbsolute(runtime.runtimeRoot)) continue;
    let bundlePath, runtimeRoot;
    try {
      bundlePath = fs.realpathSync(runtime.bundlePath); runtimeRoot = fs.realpathSync(runtime.runtimeRoot);
      if (!fs.statSync(bundlePath).isDirectory() || !fs.statSync(runtimeRoot).isDirectory()) continue;
    } catch { continue; }
    const imageMetadata = image && /^[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12}$/.test(image.identifier || '') ? { imageIdentifier: image.identifier } : {};
    availableIosRuntimes.push({ identifier: runtime.identifier, ...imageMetadata, version: runtime.version, build: runtime.buildversion, bundlePath, runtimeRoot });
  }
  // CoreSimulator availability is a necessary component check, not proof that
  // actool or a product build succeeded. Do not impose SDK/runtime equality.
  if (!availableIosRuntimes.length) throw Error('An available iOS Simulator runtime is required for native asset compilation; install compatible platform support in the selected Xcode before building');
  return { kind: 'aglit-ios-required-components-v1', xcodebuild, xcodeVersion, deviceSdk: { version: sdkVersion, build: sdkBuild }, availableIosRuntimes };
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
  try { fs.mkdirSync(lock, { mode: 0o700 }); }
  catch (error) {
    if (error.code !== 'EEXIST' || !archiveClosedCompilerLock(root, lock)) throw error;
    fs.mkdirSync(lock, { mode: 0o700 });
  }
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
