'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const receiptName = 'managed-full-windows-app.json';
const buildPath = 'resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json';
const requiredFiles = [
  'Aglit AI.exe', 'ffmpeg.dll', 'icudtl.dat', 'resources.pak',
  'd3dcompiler_47.dll', 'libEGL.dll', 'libGLESv2.dll', 'v8_context_snapshot.bin',
  'chrome_100_percent.pak', 'chrome_200_percent.pak', 'locales/en-US.pak',
  'resources/app.asar', buildPath,
  'resources/app.asar.unpacked/dist-electron/desktop-app/electron/main.js',
  'resources/app.asar.unpacked/dist-electron/runtime/node.exe',
  'resources/app.asar.unpacked/node_modules/cloudflared/bin/cloudflared.exe',
  'resources/app.asar.unpacked/dist-electron/desktop-app/native/WindowsInputHelper.exe',
];

function hashFile(filename) {
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.allocUnsafe(128 * 1024);
  const fd = fs.openSync(filename, 'r');
  try {
    let count;
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null))) {
      hash.update(buffer.subarray(0, count));
    }
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

function assertX64Pe(filename) {
  const fd = fs.openSync(filename, 'r');
  try {
    const dos = Buffer.alloc(64), pe = Buffer.alloc(6);
    if (fs.readSync(fd, dos, 0, dos.length, 0) !== dos.length || dos.toString('ascii', 0, 2) !== 'MZ') {
      throw new Error(`Full Windows bundle requires a native PE executable: ${filename}`);
    }
    const offset = dos.readUInt32LE(60);
    if (offset < 64 || offset > fs.fstatSync(fd).size - pe.length ||
        fs.readSync(fd, pe, 0, pe.length, offset) !== pe.length ||
        pe.readUInt32LE(0) !== 0x4550 || pe.readUInt16LE(4) !== 0x8664) {
      throw new Error(`Full Windows bundle requires x64 PE bytes: ${filename}`);
    }
  } finally { fs.closeSync(fd); }
}

// Shared read-only native dependency admission. Callers retain their own
// inventory/custody, compiled identity, privacy and activation boundaries.
function managedWindowsNativeClosurePaths(paths) {
  for (const required of requiredFiles) {
    if (!paths.has(required)) throw new Error(`Full Windows artifact is incomplete: ${required}`);
  }
  const sqliteCandidates = [
    'resources/app.asar.unpacked/node_modules/better-sqlite3/build/Release/better_sqlite3.node',
    'resources/app.asar.unpacked/node_modules/better-sqlite3/prebuilds/win32-x64.node',
  ];
  const sqliteNative = sqliteCandidates.find(candidate => paths.has(candidate));
  if (!sqliteNative) throw new Error('Full Windows bundle is missing its x64 SQLite native addon');
  return Object.freeze([
    'resources/app.asar.unpacked/dist-electron/desktop-app/native/WindowsInputHelper.exe',
    sqliteNative,
    'resources/app.asar.unpacked/node_modules/cloudflared/bin/cloudflared.exe',
    'Aglit AI.exe',
    'resources/app.asar.unpacked/dist-electron/runtime/node.exe',
  ]);
}

function assertManagedWindowsNativeClosure(root, paths) {
  for (const native of managedWindowsNativeClosurePaths(paths)) assertX64Pe(path.join(root, native));
}

function inventory(root) {
  const files = [];
  const seen = new Set();
  let entries = 0;
  function visit(directory, prefix = '') {
    for (const name of fs.readdirSync(directory).sort()) {
      if (++entries > 100000) throw new Error('Full Windows bundle exceeds the bounded entry inventory');
      const relative = prefix ? `${prefix}/${name}` : name;
      if (relative === receiptName) continue;
      if (/[\x00-\x1f\\:<>"|?*]/.test(name) || /[. ]$/.test(name) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) ||
          /^(?:\.git|\.codex|codex-home|codex-proxy-home|\.env(?:\..*)?)$/i.test(name)) {
        throw new Error(`Unexpected private or unsafe path in full Windows bundle: ${relative}`);
      }
      if (seen.has(relative.toLowerCase())) throw new Error(`Windows path collision: ${relative}`);
      seen.add(relative.toLowerCase());
      const filename = path.join(directory, name), stat = fs.lstatSync(filename);
      if (stat.isSymbolicLink()) throw new Error(`Full Windows bundle cannot contain links: ${relative}`);
      if (stat.isDirectory()) visit(filename, relative);
      else if (stat.isFile()) {
        if (files.length >= 50000) throw new Error('Full Windows bundle exceeds the bounded file inventory');
        files.push({ path: relative, size: stat.size, sha256: hashFile(filename) });
      } else throw new Error(`Unsupported file in full Windows bundle: ${relative}`);
    }
  }
  visit(root);
  return files;
}

function prepareManagedWindowsFullBundle(root, expectedCommit, options = {}) {
  if (Object.keys(options).some(key => !['sharedInstallerSha256', 'allowUnsignedWindows'].includes(key)) ||
      (options.allowUnsignedWindows !== undefined && typeof options.allowUnsignedWindows !== 'boolean') ||
      (options.allowUnsignedWindows && !options.sharedInstallerSha256) ||
      (options.sharedInstallerSha256 !== undefined && !/^[a-f0-9]{64}$/.test(options.sharedInstallerSha256))) {
    throw new Error('Invalid shared installer provenance');
  }
  if (!root || !fs.existsSync(root)) {
    throw new Error('Full Windows upgrade requires a native bundle built on a trusted allens-* Windows host. Set AGLIT_MANAGED_WINDOWS_FULL_APP_PATH to its complete win-unpacked directory.');
  }
  root = fs.realpathSync(root);
  const build = JSON.parse(fs.readFileSync(path.join(root, buildPath), 'utf8'));
  if (!/^[a-f0-9]{40}$/i.test(expectedCommit || '') || build.gitCommit !== expectedCommit ||
      build.dirty !== false || !/^[a-f0-9]{64}$/i.test(build.fingerprint || '') ||
      typeof build.buildId !== 'string' || !build.buildId.trim()) {
    throw new Error('Full Windows artifact must be a clean native build of the exact requested commit');
  }
  const files = inventory(root), paths = new Set(files.filter(file => file.size > 0).map(file => file.path));
  assertManagedWindowsNativeClosure(root, paths);
  const byPath = new Map(files.map(file => [file.path, file]));
  const compiledPaths = new Set();
  if (!Array.isArray(build.files) || !build.files.length || build.files.length > 50000) {
    throw new Error('Full Windows artifact requires its compiled-file build manifest');
  }
  for (const file of build.files) {
    if (typeof file.path !== 'string' || /(^\/|[\\:]|(^|\/)\.{1,2}(\/|$)|\/\/)/.test(file.path) ||
        compiledPaths.has(file.path)) throw new Error('Invalid compiled-file build manifest path');
    compiledPaths.add(file.path);
    const actual = byPath.get(`resources/app.asar.unpacked/dist-electron/desktop-app/${file.path}`);
    if (!actual || actual.size !== file.bytes || actual.sha256 !== file.sha256) {
      throw new Error(`Full Windows compiled bytes differ from build identity: ${file.path}`);
    }
  }
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify({
    supervisorFingerprint: build.supervisorFingerprint,
    publisherFingerprint: build.publisherFingerprint,
    files: build.files.map(file => [file.path, file.sha256, file.bytes]),
    uiBuild: build.uiBuild,
  })).digest('hex');
  if (!compiledPaths.has('electron/main.js') || !compiledPaths.has('native/WindowsInputHelper.exe') || fingerprint !== build.fingerprint ||
      build.buildId !== fingerprint.slice(0, 12)) {
    throw new Error('Full Windows artifact build fingerprint is inconsistent');
  }
  const receipt = {
    version: 1, platform: 'win32', arch: 'x64', executable: 'Aglit AI.exe',
    gitCommit: build.gitCommit, fingerprint: build.fingerprint, buildId: build.buildId, files,
  };
  // The exact receipt hash transports this requirement to the native installer.
  // It cannot be removed without failing the pre-existing receipt hash gate.
  if (options.sharedInstallerSha256) receipt.sharedInstallerSha256 = options.sharedInstallerSha256;
  if (options.allowUnsignedWindows === true) receipt.allowUnsignedWindows = true;
  const target = path.join(root, receiptName), temporary = `${target}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(receipt)}\n`, { flag: 'wx' });
    fs.renameSync(temporary, target);
  } finally { fs.rmSync(temporary, { force: true }); }
  const extraArgs = ['--full-app-bundle'];
  if (options.sharedInstallerSha256) {
    extraArgs.push('--shared-installer-sha256', options.sharedInstallerSha256,
      '--full-app-source-commit', expectedCommit);
  }
  if (options.allowUnsignedWindows === true) extraArgs.push('--allow-unsigned-windows');
  return { sourceApp: root, mode: 'full', patchMode: 'full-app-bundle', extraArgs };
}

module.exports = { prepareManagedWindowsFullBundle, assertManagedWindowsNativeClosure, managedWindowsNativeClosurePaths, requiredFiles, receiptName };

if (require.main === module) {
  const [root, commit, ...args] = process.argv.slice(2);
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === '--shared-installer-sha256' && options.sharedInstallerSha256 === undefined) {
      options.sharedInstallerSha256 = args[++index];
      if (!/^[a-f0-9]{64}$/.test(options.sharedInstallerSha256 || '')) throw new Error('Invalid shared installer SHA-256');
    } else if (flag === '--allow-unsigned-windows' && options.allowUnsignedWindows === undefined) {
      options.allowUnsignedWindows = true;
    } else throw new Error(`Unknown or duplicate full-bundle option: ${flag}`);
  }
  prepareManagedWindowsFullBundle(root, commit, options);
}
