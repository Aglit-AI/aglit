'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');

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
