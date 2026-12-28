'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const need = (value, message) => { if (!value) throw Error(message); };

// Transport failures only: never a limit, integrity or HTTP status failure,
// and never once the caller's signal ended.
function transientDownload(error, signal) {
  return !signal.aborted && (error?.name === 'TypeError' ||
    /terminated|ECONNRESET|ETIMEDOUT|EPIPE|socket|other side closed/i.test(String(error?.message) + ' ' + String(error?.cause?.code || error?.cause?.message || '')));
}
// Read a single payload from a verified npm tarball. Native tar writes only to
// stdout: package paths, links and lifecycle scripts never write into the guest.
async function packageFile(manifest, file, maximum, signal = AbortSignal.timeout(480000)) {
  const url = new URL(manifest.dist.tarball);
  need(url.protocol === 'https:' && url.hostname === 'registry.npmjs.org' && !url.port && !url.username && !url.password &&
    /^sha512-[A-Za-z0-9+/]{86}==$/.test(manifest.dist.integrity), 'Untrusted runtime npm package');
  need(['runtime/desktop-runtime.json', 'runtime/part.bin'].includes(file), 'Unknown runtime payload');
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-runtime-'));
  const archive = path.join(directory, 'package.tgz');
  try {
    // One dropped connection used to fail the whole update (Iris, 2026-12-08).
    for (let attempt = 1; ; attempt++) {
      const attemptSignal = AbortSignal.any([signal, AbortSignal.timeout(120000)]);
      try {
        const response = await fetch(url, {redirect: 'error', signal: attemptSignal});
        need(response.ok && response.body, 'Runtime npm download unavailable');
        fs.rmSync(archive, {force: true});
        const fd = fs.openSync(archive, 'wx', 0o600), digest = crypto.createHash('sha512');
        let size = 0;
        try {
          for await (const chunk of response.body) {
            size += chunk.length; need(size <= maximum + 2 * 1024 ** 2, 'Runtime npm package exceeds limit');
            digest.update(chunk);
            let offset = 0;
            while (offset < chunk.length) offset += fs.writeSync(fd, chunk, offset, chunk.length - offset);
          }
          need('sha512-' + digest.digest('base64') === manifest.dist.integrity, 'Runtime npm integrity differs');
        } finally { fs.closeSync(fd); }
        break;
      } catch (error) {
        if (attempt >= 4 || !transientDownload(error, signal)) throw error;
        await new Promise(resolve => setTimeout(resolve, 2000 * attempt));
        signal.throwIfAborted();
      }
    }
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/tar.exe') :
      process.platform === 'linux' && !fs.existsSync('/usr/bin/tar') ? '/bin/tar' : '/usr/bin/tar';
    // Older Windows 10 installations may lack System32/tar.exe. Use the
    // bootstrap's bounded USTAR reader for small descriptors and as a fallback
    // for parts. Only the requested, verified member can enter the private dir.
    if (file === 'runtime/desktop-runtime.json' || !fs.existsSync(tar)) {
      unpackPackage(fs.readFileSync(archive), directory, maximum + 2 * 1024 ** 2, new Set([file]));
      const payload = path.join(directory, file);
      const size = fs.statSync(payload).size;
      need(size > 0 && size <= maximum, 'Runtime payload exceeds limit');
      return fs.readFileSync(payload);
    }
    const {stdout} = await run(tar, ['-xOf', archive, 'package/' + file], {encoding: 'buffer', maxBuffer: maximum + 1, timeout: 30000, windowsHide: true});
    need(stdout.length > 0 && stdout.length <= maximum, 'Runtime payload exceeds limit');
    return stdout;
  } finally { fs.rmSync(directory, {recursive: true, force: true}); }
}

// The same verified part stream feeds normal downloads and native baseline
// admission, whose existing descriptor custody stays owned by its native worker.
async function* archiveParts({descriptor, parts, signal}) {
  need(parts.length === descriptor.chunks.length && parts.length > 0 && parts.length <= 32, 'Runtime part graph differs');
  const sha256 = crypto.createHash('sha256'), sha512 = crypto.createHash('sha512');
  let received = 0;
  for (const [index, part] of descriptor.chunks.entries()) {
    need(parts[index].name === part.package && parts[index].version === part.version, 'Runtime part identity differs');
    const bytes = await packageFile(parts[index], part.file, part.size, signal);
    need(bytes.length === part.size && crypto.createHash('sha256').update(bytes).digest('hex') === part.sha256 &&
      crypto.createHash('sha512').update(bytes).digest('base64') === part.sha512, 'Runtime part checksum differs');
    received += bytes.length; sha256.update(bytes); sha512.update(bytes);
    yield bytes;
  }
  need(received === descriptor.archive.size && sha256.digest('hex') === descriptor.archive.sha256 &&
    sha512.digest('base64') === descriptor.archive.sha512, 'Runtime archive checksum differs');
}

async function downloadArchive({descriptor, parts, destination, onProgress = () => {}}) {
  const fd = fs.openSync(destination, 'wx', 0o600), owned = fs.fstatSync(fd);
  let received = 0, verified = false;
  try {
    for await (const bytes of archiveParts({descriptor, parts})) {
      let offset = 0;
      while (offset < bytes.length) offset += fs.writeSync(fd, bytes, offset, bytes.length - offset);
      received += bytes.length; onProgress(received);
    }
    fs.fsyncSync(fd); verified = true;
  } finally {
    fs.closeSync(fd);
    if (!verified) {
      const current = fs.lstatSync(destination);
      if (current.dev === owned.dev && current.ino === owned.ino && current.isFile() && !current.isSymbolicLink()) fs.unlinkSync(destination);
    }
  }
}
module.exports = {packageFile, archiveParts, downloadArchive};

const archiveLimit = 2 * 1024 ** 2;
const dependencyNames = /^(?:@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]*$/;


// The CLI and descriptor are small. Desktop parts already land in the staged
// package tree, so do not keep a second full runtime in the npm retry cache.
const registryCacheEntries = 32;
const registryCacheBytes = registryCacheEntries * archiveLimit;
const registryCacheMaxAgeMs = 24 * 60 * 60 * 1000;

function registryCacheDirectory() {
  const configured = process.env.npm_config_cache || process.env.NPM_CONFIG_CACHE ||
    (process.platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData/Local'), 'npm-cache')
      : path.join(os.homedir(), '.npm'));
  need(path.isAbsolute(configured), 'Absolute npm cache directory required');
  const directory = path.join(configured, '_aglit-runtime');
  fs.mkdirSync(directory, {recursive: true, mode: 0o700});
  const stat = fs.lstatSync(directory);
  need(stat.isDirectory() && !stat.isSymbolicLink() &&
    (process.platform === 'win32' || stat.uid === process.getuid() && !(stat.mode & 0o077)),
  'Private npm archive cache required');
  return fs.realpathSync(directory);
}

function readRegistryCache(file, integrity, maximum) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const before = fs.fstatSync(fd);
    need(before.isFile() && before.nlink === 1 && before.size > 0 && before.size <= maximum &&
      (process.getuid === undefined || before.uid === process.getuid()), 'Invalid cached npm archive');
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const length = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      need(length > 0, 'Incomplete cached npm archive');
      offset += length;
    }
    const after = fs.fstatSync(fd);
    need(['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].every(key => before[key] === after[key]) &&
      'sha512-' + crypto.createHash('sha512').update(bytes).digest('base64') === integrity,
    'Cached npm archive integrity differs');
    return bytes;
  } finally { fs.closeSync(fd); }
}

function pruneRegistryCache(directory, incomingBytes = 0) {
  let total = 0, count = 0;
  const archives = [];
  for (const name of fs.readdirSync(directory)) {
    if (!/^[a-f0-9]{128}\.tgz$/.test(name) && !/^[a-f0-9]{128}\.[a-f0-9-]{36}\.pending$/.test(name)) continue;
    const file = path.join(directory, name);
    let stat;
    try { stat = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 ||
        process.getuid !== undefined && stat.uid !== process.getuid()) continue;
    total += stat.size; count++;
    // Partial writers count against the budget and retain their own custody.
    if (name.endsWith('.tgz')) archives.push({file, stat});
  }
  archives.sort((a, b) => a.stat.mtimeMs - b.stat.mtimeMs);
  const staleBefore = Date.now() - registryCacheMaxAgeMs;
  for (const archive of archives) {
    if (archive.stat.mtimeMs >= staleBefore &&
        total + incomingBytes <= registryCacheBytes && count + (incomingBytes ? 1 : 0) <= registryCacheEntries) break;
    try { fs.unlinkSync(archive.file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    total -= archive.stat.size; count--;
  }
  return total + incomingBytes <= registryCacheBytes && count + (incomingBytes ? 1 : 0) <= registryCacheEntries;
}

function writeRegistryCache(directory, file, bytes) {
  if (!pruneRegistryCache(directory, bytes.length)) return;
  const temporary = file.slice(0, -4) + '.' + crypto.randomUUID() + '.pending';
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, file);
    if (process.platform !== 'win32') {
      const fd = fs.openSync(directory, 'r');
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    }
    pruneRegistryCache(directory);
  } finally {
    try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

async function registryArchive(dist, maximum, signal = AbortSignal.timeout(120000)) {
  const url = new URL(dist.tarball);
  need(url.origin === 'https://registry.npmjs.org' && !url.username && !url.password &&
    /^sha512-[A-Za-z0-9+/]{86}==$/.test(dist.integrity), 'Untrusted npm archive');
  signal.throwIfAborted();
  let cache, cachedFile;
  try {
    cache = registryCacheDirectory();
    cachedFile = path.join(cache, Buffer.from(dist.integrity.slice(7), 'base64').toString('hex') + '.tgz');
    const bytes = readRegistryCache(cachedFile, dist.integrity, maximum);
    signal.throwIfAborted();
    fs.utimesSync(cachedFile, new Date(), new Date());
    return bytes;
  } catch {
    // A missing, damaged or unavailable cache does not authorize its bytes.
    // Fetch the original registry package and verify its published integrity.
    signal.throwIfAborted();
  }
  // A runtime is 17 parts of ~67 MB. One dropped connection ("terminated",
  // "fetch failed") used to fail the whole update; on Iris's Wi-Fi that kept a
  // device on a 4-day-old build. Retry only transport failures, never a limit,
  // integrity or HTTP status failure, and never past the caller's signal.
  let bytes;
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, {redirect: 'error', signal});
      need(response.ok && response.body, 'Aglit package download unavailable');
      const digest = crypto.createHash('sha512'), chunks = [];
      let total = 0;
      for await (const chunk of response.body) {
        total += chunk.length;
        need(total <= maximum, 'npm archive exceeds limit');
        digest.update(chunk);
        chunks.push(chunk);
      }
      need('sha512-' + digest.digest('base64') === dist.integrity, 'npm archive integrity differs');
      bytes = Buffer.concat(chunks, total);
      break;
    } catch (error) {
      if (attempt >= 4 || !transientDownload(error, signal)) throw error;
      await new Promise(resolve => setTimeout(resolve, 2000 * attempt));
      signal.throwIfAborted();
    }
  }
  if (cache && cachedFile && maximum <= archiveLimit) {
    try { writeRegistryCache(cache, cachedFile, bytes); }
    catch { /* Cache storage never invalidates a verified registry download. */ }
  }
  return bytes;
}

// npm packs these releases and reviewed dependencies as regular USTAR files.
// Reject extension headers, links and ambiguous or escaping paths before writing.
function unpackPackage(bytes, destination, maximum, selected) {
  const tar = require('node:zlib').gunzipSync(bytes, {maxOutputLength: maximum});
  const seen = new Set();
  let offset = 0;
  for (; offset + 512 <= tar.length; ) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const field = (start, end) => header.subarray(start, end).toString('latin1').replace(/\0.*$/s, '');
    const name = [field(345, 500), field(0, 100)].filter(Boolean).join('/');
    const relative = name.split('/').slice(1);
    const key = name.toLowerCase();
    const size = field(124, 136).trim();
    need(name.startsWith('package/') && header.subarray(257, 262).toString() === 'ustar' &&
      (header[156] === 0 || header[156] === 48) && !seen.has(key) && seen.size < 1024 &&
      relative.every(part => /^[A-Za-z0-9_@.+-]+$/.test(part) && !part.endsWith('.') &&
        !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) && /^[0-7]+$/.test(size),
    'Unsafe npm archive member');
    seen.add(key);
    const start = offset + 512, length = parseInt(size, 8);
    offset = start + Math.ceil(length / 512) * 512;
    need(Number.isSafeInteger(offset) && offset <= tar.length, 'Incomplete npm archive');
    const file = relative.join('/');
    if (selected && !selected.has(file)) continue;
    const target = path.join(destination, ...relative);
    fs.mkdirSync(path.dirname(target), {recursive: true, mode: 0o700});
    fs.writeFileSync(target, tar.subarray(start, start + length), {flag: 'wx', mode: 0o600});
  }
  need(seen.size && tar.length - offset >= 1024 && tar.subarray(offset).every(byte => byte === 0) &&
    (!selected || [...selected].every(file => seen.has('package/' + file.toLowerCase()))), 'Incomplete npm archive');
}

function readIdentity(directory, expected) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  need(manifest.name === expected.name && manifest.version === expected.version, 'npm package identity differs');
  return manifest;
}

function unpackVendors(directory, manifest) {
  const bundle = JSON.parse(fs.readFileSync(path.join(directory, 'src/npm-vendors.json'), 'utf8'));
  const installed = new Map();
  for (const [name, item] of Object.entries(bundle)) {
    need(dependencyNames.test(name) && typeof item.version === 'string' &&
      /^sha512-[A-Za-z0-9+/]{86}==$/.test(item.integrity), 'Invalid bundled dependency');
    const bytes = Buffer.from(item.archive, 'base64');
    need('sha512-' + crypto.createHash('sha512').update(bytes).digest('base64') === item.integrity,
      'Bundled dependency integrity differs');
    const target = path.join(directory, 'node_modules', name);
    unpackPackage(bytes, target, archiveLimit);
    installed.set(name, readIdentity(target, {name, version: item.version}));
  }
  const required = new Set(Object.keys(manifest.dependencies || {}));
  for (const name of required) {
    const dependency = installed.get(name);
    need(dependency, 'Bundled dependency is missing');
    for (const child of Object.keys(dependency.dependencies || {})) required.add(child);
  }
  need(required.size === installed.size &&
    Object.entries(manifest.dependencies || {}).every(([name, version]) => installed.get(name).version === version),
  'Bundled dependency graph differs');
}

async function extractRegistryPackage(manifest, destination, files, limit = archiveLimit, signal) {
  const bytes = await registryArchive(manifest.dist, limit, signal);
  unpackPackage(bytes, destination, limit + archiveLimit, files && new Set(files));
  return readIdentity(destination, manifest);
}

async function stageRegistryPackages(directory, manifests, signal, runtimeRoot = directory) {
  const stageOne = async (index, signal) => {
    const manifest = manifests[index];
    need(dependencyNames.test(manifest.installName), 'Invalid npm package destination');
    const target = path.join(index ? runtimeRoot : directory, 'node_modules', manifest.installName);
    if (!index) {
      const identity = await extractRegistryPackage(manifest, target, null, archiveLimit, signal);
      unpackVendors(target, identity);
    } else {
      await extractRegistryPackage(manifest, target,
        ['package.json', index === 1 ? 'runtime/desktop-runtime.json' : 'runtime/part.bin'],
        index === 1 ? archiveLimit : 66 * 1024 ** 2, signal);
    }
  };
  // First validate the launcher and descriptor. Use a sliding window for
  // independent parts so one retry does not stall every later download.
  for (let index = 0; index < Math.min(2, manifests.length); index++) {
    signal.throwIfAborted();
    await stageOne(index, signal);
  }
  if (manifests.length <= 2) return;
  const staging = manifests[0].version.includes('-staging.');
  const available = process.availableMemory?.() ?? 0;
  const width = staging && available >= 3 * 1024 ** 3 ? 4 : available >= 1024 ** 3 ? 2 : 1;
  const cancel = new AbortController();
  const combined = AbortSignal.any([signal, cancel.signal]);
  let next = 2;
  async function downloadParts() {
    while (next < manifests.length) {
      combined.throwIfAborted();
      // Always retain one worker. Retire extra workers under memory pressure.
      if (next >= 2 + width && process.availableMemory?.() < 1024 ** 3 && remaining > 1) {
        remaining--;
        return;
      }
      await stageOne(next++, combined);
    }
  }
  let remaining = Math.min(width, manifests.length - 2);
  const workers = Array.from({ length: remaining }, downloadParts);
  try { await Promise.all(workers); }
  catch (error) {
    cancel.abort();
    await Promise.allSettled(workers);
    throw error;
  }
}

// Platforms with published Desktop runtimes. Keep in step with environment.cjs
// runtimePlatforms; this bootstrap runs standalone before the CLI is extracted.
function supportedPlatform(platform = process.platform, arch = process.arch) {
  return ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64', 'linux-arm64'].includes(platform + '-' + arch);
}
// Linux keeps the npm-free command shim under XDG_DATA_HOME (install.sh).
function linuxDataHome() {
  const configured = process.env.XDG_DATA_HOME;
  return configured && path.isAbsolute(configured) ? configured : path.join(os.homedir(), '.local/share');
}

// Per-platform production packages use the same exact OS and CPU binding as
// Staging and carry only their own qualified production runtime pin.
function isPlatformProductionCli(manifest, platform = process.platform, arch = process.arch) {
  if (!supportedPlatform(platform, arch)) return false;
  const key = platform + '-' + arch;
  return typeof manifest?.version === 'string' &&
    /^\d+\.\d+\.\d+-production\.[a-f0-9]{12}\.(darwin-arm64|darwin-x64|win32-x64|linux-x64|linux-arm64)$/.test(manifest.version) &&
    manifest.version.endsWith('.' + key) && manifest.os?.length === 1 && manifest.os[0] === platform &&
    manifest.cpu?.length === 1 && manifest.cpu[0] === arch &&
    manifest.bin?.aglit === 'bin/aglit.cjs' && Object.keys(manifest.bin).length === 1 &&
    Object.keys(manifest.aglitDesktopRuntimeVersions || {}).join(',') === key &&
    new RegExp('^\\d+\\.\\d+\\.\\d+-runtime\\.' + key + '$').test(manifest.aglitDesktopRuntimeVersions[key]);
}

// The npm-free installer's command shim (Aglit CLI/<channel>/<command>.cjs). It
// can outlive the installation it names: a mini computer guest keeps a retired
// physical root whose CLI and runtime were removed. It therefore uses the first
// launcher whose selected CLI and runtime still exist, then this bootstrap CLI.
function bootstrapShimSource({installed, mini, entry, environment}) {
  const launchers = [installed, mini].filter(Boolean);
  return "'use strict';\n" +
    "const fs = require('node:fs'), path = require('node:path');\n" +
    "const {spawnSync} = require('node:child_process');\n" +
    "const launchers = " + JSON.stringify(launchers) + ";\n" +
    "const entry = " + JSON.stringify(entry) + ";\n" +
    "// aglit-bootstrap-shim-v2: skip a launcher whose selected CLI or runtime is gone.\n" +
    "function usable(launcher) {\n" +
    "  try {\n" +
    "    const root = path.dirname(launcher);\n" +
    "    const cli = JSON.parse(fs.readFileSync(path.join(root, 'cli-installation.json'), 'utf8')).current;\n" +
    "    const installed = JSON.parse(fs.readFileSync(path.join(root, 'installation.json'), 'utf8'));\n" +
    "    return fs.existsSync(launcher) && fs.existsSync(path.join(cli.directory, 'node_modules/@aglit-ai/cli/bin/aglit.cjs')) &&\n" +
    "      typeof installed.executable === 'string' && fs.existsSync(installed.executable);\n" +
    "  } catch { return false; }\n" +
    "}\n" +
    "const target = launchers.find(usable) || entry;\n" +
    "const env = {...process.env, AGLIT_CLI_ENVIRONMENT:" + JSON.stringify(environment) + "};\n" +
    "const args = process.argv.slice(2);\n" +
    "const result = spawnSync(process.execPath, [target, ...args], {stdio:'inherit', windowsHide:true, env});\n" +
    "process.exitCode = result.status ?? 1;\n";
}
// The first shim form: it chose the physical launcher whenever that file existed.
function firstBootstrapShimSource({installed, entry, environment}) {
  return "'use strict';\n" +
    "const {existsSync} = require('node:fs');\n" +
    "const {spawnSync} = require('node:child_process');\n" +
    "const installed = " + JSON.stringify(installed) + ";\n" +
    "const target = existsSync(installed) ? installed : " + JSON.stringify(entry) + ";\n" +
    "const env = {...process.env, AGLIT_CLI_ENVIRONMENT:" + JSON.stringify(environment) + "};\n" +
    "const args = process.argv.slice(2);\n" +
    "const result = spawnSync(process.execPath, [target, ...args], {stdio:'inherit', windowsHide:true, env});\n" +
    "process.exitCode = result.status ?? 1;\n";
}
function miniComputerLauncher() {
  const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') : process.env.LOCALAPPDATA;
  return base ? path.join(base, 'Aglit Customer Guest', 'cli-installation', 'cli-launcher.cjs') : null;
}
// Rewrites first-form shims in place, so installs made before v2 stop routing to a
// half-removed installation. Only an exact first-form file is replaced.
function refreshBootstrapShims() {
  const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') :
    process.platform === 'win32' ? process.env.LOCALAPPDATA : process.platform === 'linux' ? linuxDataHome() : null;
  if (!base) return [];
  const refreshed = [];
  for (const [environment, command] of [['production', 'aglit'], ['staging', 'aglit-staging']]) {
    const shim = path.join(base, 'Aglit CLI', environment, command + '.cjs');
    let text;
    try {
      const stat = fs.lstatSync(shim);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096 || process.platform !== 'win32' && stat.uid !== process.getuid()) continue;
      text = fs.readFileSync(shim, 'utf8');
    } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    const installed = /^const installed = (".*");$/m.exec(text), entry = /^const target = existsSync\(installed\) \? installed : (".*");$/m.exec(text);
    if (!installed || !entry) continue;
    const values = {installed: JSON.parse(installed[1]), entry: JSON.parse(entry[1]), environment};
    if (text !== firstBootstrapShimSource(values)) continue;
    const pending = shim + '.' + crypto.randomUUID();
    fs.writeFileSync(pending, bootstrapShimSource({...values, mini: environment === 'production' ? miniComputerLauncher() : null}), {flag: 'wx', mode: 0o600});
    try { fs.renameSync(pending, shim); } finally { if (fs.existsSync(pending)) fs.unlinkSync(pending); }
    refreshed.push(shim);
  }
  return refreshed;
}

// No network calls or browser launches from the installer. Only fixed categories
// go into the optional link. The website applies its own analytics consent.
function setupReportPlatform() {
  const family = {darwin: 'macos', win32: 'windows', linux: 'linux'}[process.platform] || 'other';
  let major = 'unknown';
  try {
    const [version, , build] = os.release().split('.').map(Number);
    if (family === 'windows' && version === 10 && build > 0) {
      major = build >= 22000 ? 'nt_10_22000_plus' : 'nt_10_pre_22000';
    } else if (family === 'windows' && version > 0 && version < 100) major = 'nt_' + version;
    else if (family === 'linux' && version > 0 && version < 100) major = 'kernel_' + version;
    else if (family === 'macos') {
      const product = require('node:child_process').execFileSync('/usr/bin/sw_vers', ['-productVersion'],
        {encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore']}).split('.')[0];
      if (/^[1-9]\d?$/.test(product)) major = 'mac_' + product;
    }
  } catch { /* Reporting must not replace the original setup error. */ }
  const arch = process.arch === 'ia32' ? 'x86' : ['arm64', 'x64'].includes(process.arch) ? process.arch : 'other';
  return [family, major, arch].join('.');
}

function reportInstallIssue(stage, error) {
  const platform = process.platform === 'win32' ? 'WIN' : process.platform === 'darwin' ? 'MAC' : process.platform === 'linux' ? 'LINUX' : 'OTHER';
  const hints = {
    PLATFORM: 'Use the official installer on an Apple silicon Mac or Windows x64 PC.',
    RELEASE: 'Check access to registry.npmjs.org and retry the installer later.',
    FOLDER: 'Check free disk space and write access to your user folder, then rerun the installer.',
    PACKAGE: 'Check your connection and free disk space, then retry the official installer.',
    LAUNCHER: 'Check write access to your user folder and rerun the installer.',
    HANDOFF: 'Reopen a regular terminal and rerun the installer.',
    TERMINAL: 'Run init in a terminal for guided setup or provide --name for unattended setup.',
    ELEVATED: 'Close this Administrator window and rerun setup in a non-administrator PowerShell.',
    DESKTOP: 'Check your connection and free disk space, then retry setup.',
    START: 'Check Desktop with the status command, then retry setup in a regular terminal.',
    VERSION: 'Update Desktop and the CLI before retrying setup.',
    SERVER: 'Check the account server and sign-in provider, then retry setup.',
    SIGNIN: 'Retry setup interactively and complete sign-in with the intended account.',
    ACCESS: 'Check Remote Control and any pending local approvals, then resume setup.',
    PERMISSIONS: 'Review screen capture and control permissions in system settings, then resume setup.',
    SETTINGS: 'Check your computer name and sign-in, then retry setup.',
    MODEL: 'Check connected accounts with the models list command or defer model setup.',
    TEAM: 'Check your team membership and retry setup.',
    SSH: 'Check Remote Control and SSH status before retrying setup.',
    BROWSER: 'Check Chrome and the browser extension, then retry browser setup.',
    VERIFY: 'Check Desktop status and permissions, then resume setup.',
  };
  if (!Object.hasOwn(hints, stage)) return;
  let outcome = 'FAILED', hint = hints[stage];
  if (error === undefined) outcome = 'PENDING';
  else if (error.code === 'ENOSPC') {
    outcome = 'DISK'; hint = 'Free disk space and retry.';
  } else if (['EACCES', 'EPERM'].includes(error.code)) {
    outcome = 'DENIED'; hint = 'Check folder permissions and retry as your regular user.';
  } else if (/^(Timed out waiting for the “[^”]+” window|Touch ID for “[^”]+” was not confirmed)/.test(error.message || '')) {
    // Named approval-window errors carry no account, code or token; show them instead of the stage hint.
    outcome = 'TIMEOUT'; hint = error.message;
  } else if (error.name === 'TimeoutError' || error.code === 'ETIMEDOUT' || error.message === 'Sign-in timed out. Run aglit init to resume.') {
    outcome = 'TIMEOUT';
  } else if (error.message === 'fetch failed' || error.message === 'terminated') {
    outcome = 'NETWORK'; hint = 'Check your network connection and retry.';
  } else if (/^(No published verified Desktop runtime|A required verified Desktop runtime part is not published|The Aglit CLI npm release |No npm-free Aglit |Published npm CLI has no runtime)/.test(error.message)) {
    outcome = 'UNAVAILABLE'; hint = 'No compatible release is available. Retry later using the official installer.';
  } else if (error.message?.startsWith('Existing unowned installation directory preserved:')) {
    outcome = 'CONFLICT'; hint = 'An existing installation folder was preserved. Contact support before moving or deleting it.';
  } else if (error.message === 'Quit the original environment app normally before migration; active work was preserved') {
    outcome = 'BUSY'; hint = 'Save your work, quit the existing Aglit app normally and retry setup.';
  } else if (['Bundled dependency integrity differs', 'npm package identity differs',
      'npm archive integrity differs', 'Runtime npm integrity differs', 'Runtime part checksum differs', 'Runtime archive checksum differs', 'Untrusted npm archive'].includes(error.message)) {
    outcome = 'INTEGRITY'; hint = 'Package verification failed. Stop and report the code. Do not bypass verification.';
  } else if (error.message?.startsWith('This verified Windows release is unsigned.')) {
    outcome = 'UNSIGNED'; hint = 'Windows release approval is required. Use interactive setup to review the prompt or wait for a signed release.';
  }
  if (stage === 'PLATFORM') {
    if (!['darwin', 'win32', 'linux'].includes(process.platform)) outcome = 'UNSUPPORTED_OS';
    else if (!supportedPlatform()) outcome = 'UNSUPPORTED_ARCH';
  }
  process.stderr.write('aglit: [AGLIT-' + platform + '-' + stage + '-' + outcome + '] ' + hint + '\n');
  if (process.stderr.isTTY) {
    const channel = require.main === module ? process.argv[3] : process.env.AGLIT_CLI_ENVIRONMENT;
    if (channel === 'dev') return;
    const site = channel === 'staging' ? 'https://staging.aglit.ai' : 'https://aglit.ai';
    process.stderr.write('Optional setup help (shares code, OS version and CPU type with Google Analytics only if you allow analytics):\n' +
      site + '/download/#setup=' + setupReportPlatform() + '.' + stage + '.' + outcome + '\n');
  }
}

// One bootstrap per standalone process. Keep the installer entry marker intact.
let bootstrapStage = 'PLATFORM';
async function bootstrapCli(root, environment) {
  need(['production', 'staging'].includes(environment) && supportedPlatform(),
    'Unsupported platform for Aglit setup');
  bootstrapStage = 'RELEASE';
  const tag = environment === 'staging' ? 'staging' : 'latest';
  const endpoint = 'https://registry.npmjs.org/@aglit-ai%2fcli/';
  const versions = [tag, tag + '-' + process.platform + '-' + process.arch];
  const manifests = await Promise.all(versions.map(async selector => {
    const response = await fetch(endpoint + selector, {redirect: 'error', signal: AbortSignal.timeout(15000)});
    if (response.status === 404 && selector !== tag) return null;
    need(response.ok, 'Aglit ' + tag + ' release is unavailable');
    return response.json();
  }));
  const versionOrder = (a, b) => a.version.split(/[.-]/).slice(0, 3).map(Number)
    .reduce((order, piece, index) => order || piece - Number(b.version.split(/[.-]/)[index]), 0);
  const command = environment === 'staging' ? 'aglit-staging' : 'aglit';
  // A shared CLI can list darwin and x64 for two different computers.
  // Only consider it when it also carries this computer's runtime.
  const key = process.platform + '-' + process.arch;
  const release = manifests.filter(value => {
    const pins = environment === 'staging' ? value?.aglitDesktopRuntimeEnvironments?.staging : value?.aglitDesktopRuntimeVersions;
    return !['darwin-x64', 'linux-x64', 'linux-arm64'].includes(key) || Boolean(pins?.[key]);
  }).filter(value => value?.aglitCliVendorBundle === 1 && value.name === '@aglit-ai/cli' &&
    (/^\d+\.\d+\.\d+(?:-staging\.[a-f0-9]{12}(?:\.(?:darwin-arm64|darwin-x64|win32-x64|linux-x64|linux-arm64|\d+))?)?$/.test(value.version) ||
      environment === 'production' && isPlatformProductionCli(value)) &&
    (environment === 'staging') === value.version.includes('-staging.') &&
    (value.bin?.[command] === 'bin/aglit.cjs' || environment === 'staging' && value.bin?.aglit === 'bin/aglit.cjs') &&
    value.os?.includes(process.platform) && value.cpu?.includes(process.arch)).sort((a, b) => versionOrder(b, a))[0];
  need(release, 'No npm-free Aglit ' + tag + ' release is published for this computer yet');
  bootstrapStage = 'FOLDER';
  const directory = fs.mkdtempSync(path.join(root, 'cli-'));
  const target = path.join(directory, 'package');
  try {
    bootstrapStage = 'PACKAGE';
    const identity = await extractRegistryPackage(release, target);
    unpackVendors(target, identity);
  } catch (error) {
    fs.rmSync(directory, {recursive: true, force: true});
    throw error;
  }
  bootstrapStage = 'LAUNCHER';
  const entry = path.join(target, 'bin/aglit.cjs');
  // Same per-user base as installation.cjs: Linux keeps installations under ~/.config.
  const nativeBase = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') :
    process.platform === 'linux' ? path.join(os.homedir(), '.config') :
    process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming');
  const releaseEnvironment = require(path.join(target, 'src/environment.cjs'));
  const nativeRoot = releaseEnvironment.installationRoot?.(nativeBase, environment) ??
    path.join(nativeBase, releaseEnvironment.current(environment).rootName);
  const installedLauncher = path.join(nativeRoot, 'cli-launcher.cjs');
  const launcher = path.join(root, command + '.cjs');
  const source = bootstrapShimSource({installed: installedLauncher, mini: environment === 'production' ? miniComputerLauncher() : null, entry, environment});
  const pending = launcher + '.' + crypto.randomUUID();
  fs.writeFileSync(pending, source, {flag: 'wx', mode: 0o600});
  try { fs.renameSync(pending, launcher); }
  finally { if (fs.existsSync(pending)) fs.unlinkSync(pending); }
  bootstrapStage = 'HANDOFF';
  const result = require('node:child_process').spawnSync(process.execPath, [entry, 'init', '--channel', tag], {stdio: 'inherit', windowsHide: true,
    env: {...process.env, AGLIT_CLI_ENVIRONMENT: environment}});
  if (result.error) reportInstallIssue(bootstrapStage, result.error);
  process.exitCode = result.status ?? 1;
}

Object.assign(module.exports, {reportInstallIssue, registryArchive, stageRegistryPackages, isPlatformProductionCli, bootstrapShimSource, refreshBootstrapShims});
if (require.main === module) bootstrapCli(process.argv[2], process.argv[3]).catch(error => {
  reportInstallIssue(bootstrapStage, error);
  process.exitCode = 1;
});
