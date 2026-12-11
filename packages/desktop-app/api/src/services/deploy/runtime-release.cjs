'use strict';

// The same bounded, signed format is used by Pipeline and installed app updaters.
// It contains application bytes only; native dependencies stay in the sealed shell.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
const MAX_BYTES = 192 * 1024 * 1024;
// Shells without overlay support verify against this budget.
const LEGACY_MAX_BYTES = 128 * 1024 * 1024;
const MAX_FILES = 12000;
const MANIFEST = 'runtime-release.json';
const ENTRY = 'dist-electron/desktop-app/electron/main.js';
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
// aglit-application-overlay-v1: a signed update may replace the whole installed
// node_modules/@aglit-ai scope (Mac). Builders read this marker in the baseline.
const OVERLAY = 'node_modules/@aglit-ai/';
const OVERLAY_MARKER = 'aglit-application-overlay-v1';
function overlayPackage(name) {
  if (typeof name !== 'string' || !name.startsWith(OVERLAY)) return null;
  const match = /^([a-z0-9][a-z0-9-]{0,63})\/(.+)$/.exec(name.slice(OVERLAY.length));
  if (!match) throw Error('Unsafe application runtime path');
  return match[1];
}

function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) throw Error('Unknown runtime release inputs');
}
function safeName(name) {
  const overlay = overlayPackage(name);
  if (typeof name !== 'string' || name.length > 240 || !/^[A-Za-z0-9_./@+-]+$/.test(name) ||
      name.split('/').some(part => !part || part === '.' || part === '..' ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) ||
      name !== 'package.json' && !overlay && !['dist/', 'dist-electron/desktop-app/', 'dist-electron/public-api/', 'dist-electron/types/'].some(prefix => name.startsWith(prefix)) ||
      /(?:^|\/)(?:node_modules|\.env)(?:\.|\/|$)/i.test(overlay ? name.slice(OVERLAY.length) : name) ||
      /\.(?:map|ts|tsx|node|exe|dll|dylib|so|pem|key|p12|pfx)$/i.test(name)) {
    throw Error('Unsafe application runtime path');
  }
  return name;
}
function identity(stat) { return [stat.dev, stat.ino, stat.uid, stat.mode, stat.nlink, stat.size, stat.mtimeMs, stat.ctimeMs].join(':'); }
function regularFile(file, limit = MAX_BYTES) {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > limit) throw Error('Runtime release must be a bounded unlinked regular file');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const held = fs.fstatSync(fd);
    if (identity(held) !== identity(before)) throw Error('Runtime file custody changed during open');
    const bytes = fs.readFileSync(fd);
    if (identity(fs.fstatSync(fd)) !== identity(held) || identity(fs.lstatSync(file)) !== identity(held)) throw Error('Runtime file custody changed during read');
    return bytes;
  } finally { fs.closeSync(fd); }
}
function nativeWindowsNodeDigest(file, copyTo) {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || !before.ino ||
      before.size < 1 || before.size > 256 * 1024 * 1024 ||
      fs.realpathSync(file).toLowerCase() !== path.resolve(file).toLowerCase()) throw Error('Canonical unlinked native Node required');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let output;
  try {
    const held = fs.fstatSync(fd), hash = crypto.createHash('sha256'), buffer = Buffer.alloc(65536);
    if (identity(held) !== identity(before)) throw Error('Native Node changed during open');
    // Create rather than CopyFile so the new file inherits its private staging
    // directory's ACL instead of an installed public executable's DACL.
    if (copyTo) output = fs.openSync(copyTo, 'wx', 0o444);
    let offset = 0;
    for (;;) {
      const count = fs.readSync(fd, buffer, 0, buffer.length, offset);
      if (!count) break;
      offset += count;
      if (offset > held.size) throw Error('Native Node exceeded its held size');
      hash.update(buffer.subarray(0, count));
      if (output !== undefined) for (let written = 0; written < count;) {
        const part = fs.writeSync(output, buffer, written, count - written);
        if (!part) throw Error('Native Node copy made no progress');
        written += part;
      }
    }
    if (offset !== held.size || identity(fs.fstatSync(fd)) !== identity(held) ||
        identity(fs.lstatSync(file)) !== identity(held)) throw Error('Native Node changed during read');
    return { stat: held, identity: identity(held), sha256: hash.digest('hex') };
  } finally {
    try { if (output !== undefined) fs.closeSync(output); } finally { fs.closeSync(fd); }
  }
}
function verifyNativeWindowsNode(installed, selected, profileRoot) {
  require('./runtime-release-windows-custody.cjs').verify(path.dirname(selected), profileRoot, { file: selected });
  const a = nativeWindowsNodeDigest(installed), b = nativeWindowsNodeDigest(selected);
  if ((a.stat.dev === b.stat.dev && a.stat.ino === b.stat.ino) ||
      a.stat.size !== b.stat.size || a.sha256 !== b.sha256 ||
      identity(fs.lstatSync(installed)) !== a.identity || identity(fs.lstatSync(selected)) !== b.identity)
    throw Error('Runtime native Node copy binding changed');
}
function privateDirectory(directory, strict = false) {
  if (process.platform === 'win32') { require('./runtime-release-windows-custody.cjs').verify(directory,directory); return fs.lstatSync(directory); }
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || stat.mode & (strict ? 0o077 : 0o022) ||
      fs.realpathSync(directory) !== directory) throw Error('Runtime directory must belong to the original private OS profile');
  if (strict && process.platform === 'darwin') {
    const acl = execFileSync('/bin/ls', ['-lde', directory], { encoding: 'utf8', timeout: 5000, maxBuffer: 65536 });
    if (acl.split('\n').some(line => /^\s*\d+:.*\ballow\b/.test(line))) throw Error('Runtime profile has an unqualified extended ACL grant');
  }
  return stat;
}
function privateRuntimeTree(root, profileRoot) {
  if (!profileRoot || !path.isAbsolute(profileRoot) || !path.isAbsolute(root)) throw Error('Original runtime profile confinement required');
  if(process.platform==='win32'){require('./runtime-release-windows-custody.cjs').verify(root,profileRoot,{tree:true});return;}
  privateDirectory(profileRoot, true);
  let ancestor = path.dirname(profileRoot);
  for (;;) {
    const stat = fs.lstatSync(ancestor);
    if (!stat.isDirectory() || stat.isSymbolicLink() || ![0, process.getuid()].includes(stat.uid) ||
        stat.mode & 0o022 && !(stat.mode & 0o1000)) throw Error('Runtime profile ancestor custody is unverified');
    const parent = path.dirname(ancestor); if (parent === ancestor) break; ancestor = parent;
  }
  const relative = path.relative(profileRoot, root);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('Runtime release is outside its original profile');
  let current = profileRoot;
  for (const part of relative.split(path.sep)) { current = path.join(current, part); privateDirectory(current); }
  const visit = directory => { for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, item.name);
    // These locally bound native resources are checked against the sealed baseline separately.
    if (file === path.join(root, 'dist-electron/desktop-app/scripts') || file === path.join(root, 'dist-electron/runtime')) continue;
    if (file === path.join(root, 'node_modules')) {
      if (fs.lstatSync(file).isSymbolicLink()) continue;
      // Overlay: a private directory of native links plus the signed workspace scope.
      privateDirectory(file);
      for (const entry of fs.readdirSync(file)) {
        const child = path.join(file, entry), stat = fs.lstatSync(child);
        if (entry === '@aglit-ai' && stat.isDirectory() && !stat.isSymbolicLink()) { privateDirectory(child); visit(child); }
        else if (entry === '@aglit-ai' || !stat.isSymbolicLink()) throw Error('Runtime native dependency binding changed');
      }
      continue;
    }
    const stat = fs.lstatSync(file);
    if (stat.isDirectory() && !stat.isSymbolicLink()) { privateDirectory(file); visit(file); }
    else if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.mode & 0o022) throw Error('Runtime file ownership, permissions or links changed');
  } };
  visit(root);
}
function privateSubdirectory(profileRoot, directory) {
  privateDirectory(profileRoot, true);
  const relative = path.relative(profileRoot, directory);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('Runtime staging is outside its original profile');
  let current = profileRoot;
  for (const part of relative.split(path.sep)) { current = path.join(current, part);
    if(process.platform==='win32')require('./runtime-release-windows-custody.cjs').verify(current,profileRoot,{create:!fs.existsSync(current)});
    else {if (!fs.existsSync(current)) fs.mkdirSync(current, { mode: 0o700 });privateDirectory(current);}
  }
  return current;
}
async function holdRuntimeCustody(root, profileRoot) {
  privateRuntimeTree(root, profileRoot);
  const native=process.platform==='win32'?await require('./runtime-release-windows-custody.cjs').hold(root,profileRoot):undefined;
  const files = [...(native?[]:[root]), path.join(root, MANIFEST), path.join(root, 'package.json'), path.join(root, ENTRY)];
  const held = []; let closed = false;
  try {
    for (const file of files) { const before = fs.lstatSync(file), fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      held.push({ file, fd, stat: fs.fstatSync(fd) });
      if (identity(before) !== identity(held[held.length - 1].stat)) throw Error('Runtime custody changed');
    }
    return { assertCurrent() { if (closed) throw Error('Runtime custody is closed'); native?.assertCurrent(); if(!native)privateRuntimeTree(root, profileRoot);
      for (const item of held) if (identity(fs.fstatSync(item.fd)) !== identity(item.stat) || identity(fs.lstatSync(item.file)) !== identity(item.stat)) throw Error('Runtime named/held identity changed before launch');
    }, close() { if (!closed) { closed = true; for (const item of held) fs.closeSync(item.fd); native?.close(); } } };
  } catch (error) { for (const item of held) fs.closeSync(item.fd); native?.close(); throw error; }
}
function publicKey(value) {
  if (typeof value !== 'string' || !value.trim()) throw Error('Runtime updates require a compiled release verification key');
  if (!value.trim().startsWith('-----BEGIN PUBLIC KEY-----')) throw Error('Runtime verification key must be public SPKI PEM');
  const key = crypto.createPublicKey(value);
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Runtime releases require an Ed25519 key');
  if (key.export({ type: 'spki', format: 'pem' }).trim() !== value.trim()) throw Error('Runtime verification key must be canonical public SPKI PEM');
  return key;
}
function readEnvelope(bytes, key) {
  const envelope = JSON.parse(bytes.toString('utf8'));
  object(envelope, ['manifest', 'signature']);
  const m = envelope.manifest;
  object(m, ['version', 'source', 'platform', 'arch', 'baselineFingerprint', 'buildInfo', 'files']);
  if (m.version !== 1 || !/^[a-f0-9]{40}$/.test(m.source || '') ||
      !['darwin', 'win32', 'linux'].includes(m.platform) || !['arm64', 'x64'].includes(m.arch) ||
      !/^[a-f0-9]{64}$/.test(m.baselineFingerprint || '') ||
      !Array.isArray(m.files) || !m.files.length || m.files.length > MAX_FILES ||
      typeof envelope.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(envelope.signature) ||
      !crypto.verify(null, Buffer.from(JSON.stringify(m)), publicKey(key), Buffer.from(envelope.signature, 'base64'))) {
    throw Error('Runtime release signature or manifest is invalid');
  }
  object(m.buildInfo, ['buildId', 'fingerprint', 'supervisorFingerprint', 'publisherFingerprint', 'createdAt', 'gitCommit', 'dirty']);
  if (m.buildInfo.gitCommit !== m.source || m.buildInfo.dirty !== false ||
      !/^[a-f0-9]{64}$/.test(m.buildInfo.fingerprint || '')) throw Error('Runtime build identity is invalid');
  let total = 0;
  const names = new Set();
  for (const file of m.files) {
    object(file, ['path', 'sha256', 'bytes']);
    safeName(file.path);
    const folded = file.path.toLowerCase();
    if (names.has(folded) || !/^[a-f0-9]{64}$/.test(file.sha256 || '') ||
        !Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes > MAX_BYTES) {
      throw Error('Invalid or colliding runtime file');
    }
    names.add(folded);
    total += file.bytes;
    if (total > MAX_BYTES) throw Error('Application runtime exceeds its size budget');
  }
  if (!names.has('package.json') || !names.has(ENTRY.toLowerCase()) || !names.has('dist/index.html') ||
      !names.has('dist-electron/desktop-app/build-info.json')) throw Error('Runtime entrypoint, build identity or UI is missing');
  return envelope;
}
function assertBaseline(manifest, baseline, platform = process.platform, arch = process.arch) {
  if (manifest.platform !== platform || manifest.arch !== arch ||
      !baseline || baseline.dirty !== false || baseline.fingerprint !== manifest.baselineFingerprint ||
      baseline.supervisorFingerprint !== manifest.buildInfo.supervisorFingerprint ||
      (baseline.publisherFingerprint || null) !== (manifest.buildInfo.publisherFingerprint || null)) {
    throw Object.assign(Error('Runtime release requires a matching native installer'), { code: 'runtime_baseline_mismatch' });
  }
}
const overlayPackages = manifest => [...new Set(manifest.files.map(file => overlayPackage(file.path)).filter(Boolean))].sort();
// The installed workspace scope: packed in app.asar (read through Electron) and unpacked beside it.
function nativeScope(nativeRoot) {
  if (process.platform !== 'darwin' || !process.versions.electron || path.basename(nativeRoot) !== 'app.asar.unpacked')
    throw Error('Application overlays require the sealed Mac native shell');
  const names = new Set();
  for (const root of [nativeRoot, path.join(path.dirname(nativeRoot), 'app.asar')]) {
    const scope = path.join(root, 'node_modules/@aglit-ai');
    if (fs.existsSync(scope)) for (const name of fs.readdirSync(scope)) names.add(name);
  }
  return [...names].sort();
}
function assertOverlay(manifest, nativeRoot) {
  const packages = overlayPackages(manifest);
  if (!packages.length) return false;
  if (!nativeRoot || JSON.stringify(packages) !== JSON.stringify(nativeScope(nativeRoot)))
    throw Error('Application overlay must replace the whole installed workspace scope');
  // Manifests (main, exports, bin, install scripts) stay exactly the installed ones.
  for (const name of packages) {
    const signed = manifest.files.find(file => file.path === OVERLAY + name + '/package.json');
    const installed = [nativeRoot, path.join(path.dirname(nativeRoot), 'app.asar')]
      .map(root => path.join(root, 'node_modules/@aglit-ai', name, 'package.json')).find(file => fs.existsSync(file));
    if (!signed || !installed || sha(fs.readFileSync(installed)) !== signed.sha256)
      throw Error('Application overlay package manifests must match the installed ones');
  }
  return true;
}
function walk(root, prefix, output = [], nativeRoot) {
  const directory = path.join(root, prefix);
  if (prefix === 'dist-electron/desktop-app/scripts' && nativeRoot &&
      fs.realpathSync(directory) === fs.realpathSync(path.join(nativeRoot, prefix))) return output;
  if (fs.lstatSync(directory).isSymbolicLink()) throw Error('Runtime directories must not be links');
  for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const name = prefix + '/' + entry.name;
    if (nativeRoot && name === 'dist-electron/runtime') continue;
    if (entry.isSymbolicLink() && !(nativeRoot && name === 'dist-electron/desktop-app/scripts')) throw Error('Runtime content must not contain links');
    if (entry.isDirectory() || entry.isSymbolicLink()) walk(root, name, output, nativeRoot);
    else if (entry.isFile()) {
      safeName(name);
      output.push(name);
      if (output.length > MAX_FILES) throw Error('Too many runtime files');
    } else throw Error('Unsupported runtime file type');
  }
  return output;
}
async function packRuntimeRelease(options) {
  object(options, ['root', 'output', 'source', 'platform', 'arch', 'baseline', 'buildInfo', 'privateKey', 'overlay']);
  if (options.overlay !== undefined && typeof options.overlay !== 'boolean') throw Error('Invalid runtime overlay option');
  const overlay = options.overlay === true, modules = path.join(options.root, 'node_modules');
  if (overlay && options.platform !== 'darwin') throw Error('Application overlays are Mac only');
  if (fs.existsSync(modules) && (!overlay || fs.readdirSync(modules).join('/') !== '@aglit-ai') || overlay && !fs.existsSync(modules))
    throw Error('Runtime packaging root has unexpected dependencies');
  const budget = overlay ? MAX_BYTES : LEGACY_MAX_BYTES;
  if (!path.isAbsolute(options.root) || !path.isAbsolute(options.output) || fs.existsSync(options.output)) {
    throw Error('Runtime packaging requires isolated absolute paths');
  }
  const key = crypto.createPrivateKey(options.privateKey);
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Runtime releases require an Ed25519 signing key');
  const names = ['package.json', ...walk(options.root, 'dist'), ...walk(options.root, 'dist-electron'),
    ...(overlay ? walk(options.root, 'node_modules/@aglit-ai') : [])].sort();
  const chunks = [];
  let total = 0;
  const files = names.map(name => {
    const bytes = regularFile(path.join(options.root, name));
    total += bytes.length;
    if (total > budget) throw Error('Application runtime exceeds its size budget');
    chunks.push(bytes);
    return { path: name, sha256: sha(bytes), bytes: bytes.length };
  });
  const manifest = { version: 1, source: options.source, platform: options.platform, arch: options.arch,
    baselineFingerprint: options.baseline.fingerprint, buildInfo: options.buildInfo, files };
  const envelope = Buffer.from(JSON.stringify({ manifest,
    signature: crypto.sign(null, Buffer.from(JSON.stringify(manifest)), key).toString('base64') }));
  const verifyKey = crypto.createPublicKey(key).export({ type: 'spki', format: 'pem' });
  readEnvelope(envelope, verifyKey);
  assertBaseline(manifest, options.baseline, options.platform, options.arch);
  if (envelope.length > 2 * 1024 * 1024) throw Error('Runtime manifest exceeds its size budget');
  const header = Buffer.alloc(4); header.writeUInt32BE(envelope.length);
  const archive = await gzip(Buffer.concat([header, envelope, ...chunks]), { level: 1 });
  fs.writeFileSync(options.output, archive, { flag: 'wx', mode: 0o444 });
  return { source: manifest.source, sha256: sha(archive), bytes: archive.length,
    expandedBytes: total, baselineFingerprint: manifest.baselineFingerprint };
}
async function inspectArchive(archive, key) {
  const archiveBytes=regularFile(archive);
  const decoded = await gunzip(archiveBytes, { maxOutputLength: MAX_BYTES + 2 * 1024 * 1024 + 4 });
  if (decoded.length < 5) throw Error('Truncated runtime archive');
  const length = decoded.readUInt32BE(0);
  if (!length || length > 2 * 1024 * 1024 || decoded.length < 4 + length) throw Error('Invalid runtime header');
  const envelopeBytes = decoded.subarray(4, 4 + length);
  const envelope = readEnvelope(envelopeBytes, key);
  let offset = 4 + length;
  const files = envelope.manifest.files.map(file => {
    const bytes = decoded.subarray(offset, offset + file.bytes); offset += file.bytes;
    if (bytes.length !== file.bytes || sha(bytes) !== file.sha256) throw Error('Runtime archive file checksum mismatch');
    return { ...file, data: bytes };
  });
  if (offset !== decoded.length) throw Error('Unexpected runtime archive bytes');
  return { envelope, envelopeBytes, files, archiveSha256:sha(archiveBytes) };
}
function verifyRuntimeDirectory(root, key, baseline, nativeRoot, profileRoot, installedWindowsResources = false) {
  privateRuntimeTree(root, profileRoot);
  if (!path.isAbsolute(root) || fs.lstatSync(root).isSymbolicLink() || fs.realpathSync(root) !== root) {
    throw Error('Runtime release directory must be private and canonical');
  }
  const envelopeBytes = regularFile(path.join(root, MANIFEST), 2 * 1024 * 1024);
  if (path.basename(root) !== sha(envelopeBytes)) throw Error('Runtime directory identity changed');
  const envelope = readEnvelope(envelopeBytes, key);
  assertBaseline(envelope.manifest, baseline);
  if (fs.readdirSync(root).some(name => !['package.json', MANIFEST, 'dist', 'dist-electron', 'node_modules'].includes(name))) throw Error('Unexpected runtime root content');
  const overlay = assertOverlay(envelope.manifest, nativeRoot);
  if (installedWindowsResources) {
    // The sealed Windows application resolves dependencies and native scripts
    // directly from the installed resources. A generation must never shadow them.
    if (process.platform !== 'win32' || overlay ||
        ['node_modules', 'dist-electron/runtime', 'dist-electron/desktop-app/scripts'].some(name =>
          fs.lstatSync(path.join(root, name), { throwIfNoEntry: false })))
      throw Error('Windows application must use the original installed native resources');
    if (!fs.statSync(path.join(nativeRoot, 'node_modules')).isDirectory())
      throw Error('Installed Windows dependencies are unavailable');
  }
  const actual = ['package.json', ...walk(root, 'dist'), ...walk(root, 'dist-electron', [], installedWindowsResources ? undefined : nativeRoot),
    ...(overlay ? walk(root, 'node_modules/@aglit-ai') : [])].sort();
  const expected = envelope.manifest.files.map(file => file.path).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw Error('Runtime file set changed');
  for (const file of envelope.manifest.files) {
    const bytes = regularFile(path.join(root, file.path));
    if (bytes.length !== file.bytes || sha(bytes) !== file.sha256) throw Error('Runtime file changed');
  }
  const app = JSON.parse(regularFile(path.join(root, 'package.json'), 16000).toString('utf8'));
  object(app, ['name', 'productName', 'version', 'main']);
  // Retain signed legacy runtimes while newly built releases use the display name.
  if (app.name !== '@aglit-ai/desktop-app' || !['Aglit Mini Computer', 'Aglit AI'].includes(app.productName) || app.main !== ENTRY ||
      typeof app.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(app.version)) throw Error('Invalid runtime application metadata');
  const actualInfo = JSON.parse(regularFile(path.join(root, 'dist-electron/desktop-app/build-info.json')).toString('utf8'));
  if (actualInfo.gitCommit !== envelope.manifest.source || actualInfo.fingerprint !== envelope.manifest.buildInfo.fingerprint ||
      actualInfo.dirty !== false) throw Error('Runtime health identity does not match its signed manifest');
  if (overlay) {
    // Every installed dependency except the workspace scope is a link to its sealed original.
    const modules = path.join(root, 'node_modules'), nativeModules = path.join(nativeRoot, 'node_modules');
    const bound = fs.readdirSync(nativeModules).filter(name => name !== '@aglit-ai');
    if (fs.lstatSync(modules).isSymbolicLink() ||
        JSON.stringify(fs.readdirSync(modules).sort()) !== JSON.stringify([...bound, '@aglit-ai'].sort()) ||
        JSON.stringify(fs.readdirSync(path.join(modules, '@aglit-ai')).sort()) !== JSON.stringify(overlayPackages(envelope.manifest)) ||
        bound.some(name => !fs.lstatSync(path.join(modules, name)).isSymbolicLink() ||
          fs.realpathSync(path.join(modules, name)) !== fs.realpathSync(path.join(nativeModules, name))))
      throw Error('Runtime native dependency binding changed');
  } else if (!installedWindowsResources && nativeRoot && fs.realpathSync(path.join(root, 'node_modules')) !== fs.realpathSync(path.join(nativeRoot, 'node_modules'))) {
    throw Error('Runtime native dependency binding changed');
  }
  if (nativeRoot && !installedWindowsResources) {
    const name = process.platform === 'win32' ? 'node.exe' : 'node';
    const installed = path.join(nativeRoot, 'dist-electron/runtime', name), selected = path.join(root, 'dist-electron/runtime', name);
    if (process.platform === 'win32') {
      verifyNativeWindowsNode(installed, selected, profileRoot);
    } else if (fs.realpathSync(selected) !== fs.realpathSync(installed)) throw Error('Runtime native Node binding changed');
  }
  return { root, entryPath: path.join(root, ENTRY), manifest: envelope.manifest };
}
async function stageRuntimeRelease(options, expectedArchiveSha256, installedWindowsResources = false) {
  object(options, ['archive', 'directory', 'publicKey', 'baseline', 'nativeRoot', 'profileRoot']);
  if (!path.isAbsolute(options.directory) || !path.isAbsolute(options.nativeRoot)) throw Error('Invalid runtime staging paths');
  const inspected = await inspectArchive(options.archive, options.publicKey);
  if (expectedArchiveSha256 !== undefined && inspected.archiveSha256 !== expectedArchiveSha256)
    throw Error('Application archive checksum differs');
  return stageRuntimeFiles({ ...options, inspected }, installedWindowsResources);
}
function stageRuntimeFiles(options, installedWindowsResources = false) {
  const inspected = options.inspected;
  inspected.envelope = readEnvelope(inspected.envelopeBytes, options.publicKey);
  if (inspected.files.length !== inspected.envelope.manifest.files.length) throw Error('Runtime staged file count mismatch');
  for (let index = 0; index < inspected.files.length; index++) {
    const file = inspected.files[index], expected = inspected.envelope.manifest.files[index];
    if (file.path !== expected.path || file.data.length !== expected.bytes || sha(file.data) !== expected.sha256) throw Error('Runtime staged file mismatch');
  }
  assertBaseline(inspected.envelope.manifest, options.baseline);
  const overlay = assertOverlay(inspected.envelope.manifest, options.nativeRoot);
  // The overlay's private node_modules is symlink-based; Windows keeps the native binding.
  if (overlay && process.platform !== 'darwin') throw Error('Application overlays are Mac only');
  privateSubdirectory(options.profileRoot, options.directory);
  const directory = fs.realpathSync(options.directory);
  const root = path.join(directory, sha(inspected.envelopeBytes));
  if (fs.existsSync(root)) return verifyRuntimeDirectory(root, options.publicKey, options.baseline, options.nativeRoot, options.profileRoot, installedWindowsResources);
  const temporary = fs.mkdtempSync(path.join(directory, '.incoming-'));
  try {
    for (const file of inspected.files) {
      const destination = path.join(temporary, file.path);
      fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
      fs.writeFileSync(destination, file.data, { flag: 'wx', mode: 0o444 });
    }
    fs.writeFileSync(path.join(temporary, MANIFEST), inspected.envelopeBytes, { flag: 'wx', mode: 0o444 });
    if (!installedWindowsResources) bindInstalledRuntime(temporary, options, overlay);
    fs.renameSync(temporary, root);
    return verifyRuntimeDirectory(root, options.publicKey, options.baseline, options.nativeRoot, options.profileRoot, installedWindowsResources);
  } catch (error) {
    fs.rmSync(temporary, { recursive: true, force: true });
    throw error;
  }
}
function bindInstalledRuntime(temporary, options, overlay) {
  // Only this locally resolved installed baseline can provide native dependencies.
  const nativeModules = path.join(options.nativeRoot, 'node_modules');
  if (overlay) {
    for (const name of fs.readdirSync(nativeModules)) if (name !== '@aglit-ai')
      fs.symlinkSync(path.join(nativeModules, name), path.join(temporary, 'node_modules', name));
  } else fs.symlinkSync(nativeModules, path.join(temporary, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const scripts = path.join(options.nativeRoot, 'dist-electron/desktop-app/scripts');
  if (fs.existsSync(scripts)) fs.symlinkSync(scripts, path.join(temporary, 'dist-electron/desktop-app/scripts'),
    process.platform === 'win32' ? 'junction' : 'dir');
  fs.mkdirSync(path.join(temporary, 'dist-electron/runtime'), { recursive: true });
  const node = process.platform === 'win32' ? 'node.exe' : 'node';
  const nativeNode = path.join(options.nativeRoot, 'dist-electron/runtime', node);
  const runtimeNode = path.join(temporary, 'dist-electron/runtime', node);
  // A hard link changes the sealed baseline's link count and ctime. Keep the
  // Windows native file unlinked and bind a fresh copy by its complete bytes.
  if (process.platform === 'win32') {
    const original = nativeWindowsNodeDigest(nativeNode, runtimeNode);
    verifyNativeWindowsNode(nativeNode, runtimeNode, options.profileRoot);
    if (identity(fs.lstatSync(nativeNode)) !== original.identity) throw Error('Sealed native Node changed during copy');
  }
  else fs.symlinkSync(nativeNode, runtimeNode);
}
module.exports = { MAX_BYTES, LEGACY_MAX_BYTES, OVERLAY_MARKER, ENTRY, MANIFEST, sha, safeName, publicKey, packRuntimeRelease, inspectArchive,
  stageRuntimeRelease, stageRuntimeFiles, readEnvelope, verifyRuntimeDirectory, assertBaseline, holdRuntimeCustody, privateDirectory, privateSubdirectory, regularFile };
