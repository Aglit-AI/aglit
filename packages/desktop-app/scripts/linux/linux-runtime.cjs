#!/usr/bin/env node
'use strict';
// Linux Desktop runtime: port a packaged Desktop (platform-neutral app.asar
// JavaScript plus extra resources) onto the official Electron Linux build and
// the Linux builds of every native npm package it carries, then write the
// archive and local build receipt that `aglit install --build` admits on Linux.
//
//   node linux-runtime.cjs assemble --resources <packaged Resources dir> --arch arm64|x64 --output <new dir>
//        [--electron-version 43.4.1] [--cloudflared-version 2026.10.4]
//   node linux-runtime.cjs from-npm (--runtime-version V | --source SHA) --arch arm64|x64 --output <new dir>
//        Same, starting from the company-published macOS Staging runtime on npm
//        (the Desktop and CLI Pipeline's Linux lane, which follows the Mac lane).
//
// Every download is pinned: Electron by its release SHASUMS256.txt, npm
// packages by the registry's sha512 integrity, cloudflared by GitHub's asset
// sha256 digest. Packages without a Linux build are removed and listed in the
// receipt (`unported`), so a Linux feature that needs one fails as "not found".
// See docs/development/linux-support.md.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const need = (value, message) => { if (!value) throw Error(message); };
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const log = (phase, fields = {}) => console.log(JSON.stringify({ phase, ...fields }));

async function download(url, limit) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(600000),
        headers: { 'user-agent': 'aglit-linux-runtime' } });
      need(response.ok && response.body, 'Download failed (' + response.status + '): ' + url);
      const chunks = []; let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length; need(size <= limit, 'Download exceeds its limit: ' + url); chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    } catch (error) {
      if (attempt >= 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 3000 * attempt));
    }
  }
}

// ---- asar: header read/rewrite. File data is kept byte for byte. ----
function readAsar(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const prefix = Buffer.alloc(16); fs.readSync(fd, prefix, 0, 16, 0);
    need(prefix.readUInt32LE(0) === 4, 'Invalid asar header');
    const headerSize = prefix.readUInt32LE(4), jsonSize = prefix.readUInt32LE(12);
    const json = Buffer.alloc(jsonSize); fs.readSync(fd, json, 0, jsonSize, 16);
    return { header: JSON.parse(json.toString('utf8')), dataOffset: 8 + headerSize, size: fs.fstatSync(fd).size };
  } finally { fs.closeSync(fd); }
}
function asarEntry(header, relative, create = false) {
  let node = header;
  for (const part of relative.split('/').filter(Boolean)) {
    need(node.files, 'Not a directory in asar: ' + relative);
    if (!node.files[part]) { if (!create) return null; node.files[part] = { files: {} }; }
    node = node.files[part];
  }
  return node;
}
function readAsarFile(asar, archive, relative) {
  const entry = asarEntry(asar.header, relative);
  if (!entry || entry.files || entry.link) return null;
  if (entry.unpacked) return fs.readFileSync(path.join(archive + '.unpacked', relative));
  const bytes = Buffer.alloc(entry.size), fd = fs.openSync(archive, 'r');
  try { fs.readSync(fd, bytes, 0, entry.size, asar.dataOffset + Number(entry.offset)); } finally { fs.closeSync(fd); }
  return bytes;
}
function writeAsar(source, asar, target) {
  const json = Buffer.from(JSON.stringify(asar.header), 'utf8');
  const padded = Math.ceil(json.length / 4) * 4;
  const headerPickle = Buffer.alloc(8 + padded);
  headerPickle.writeUInt32LE(4 + padded, 0); headerPickle.writeUInt32LE(json.length, 4); json.copy(headerPickle, 8);
  const sizePickle = Buffer.alloc(8); sizePickle.writeUInt32LE(4, 0); sizePickle.writeUInt32LE(headerPickle.length, 4);
  const out = fs.openSync(target, 'wx', 0o644), input = fs.openSync(source, 'r');
  try {
    fs.writeSync(out, sizePickle); fs.writeSync(out, headerPickle);
    const buffer = Buffer.alloc(8 * 1024 * 1024);
    for (let position = asar.dataOffset; position < asar.size;) {
      const read = fs.readSync(input, buffer, 0, buffer.length, position);
      need(read > 0, 'Short asar read'); fs.writeSync(out, buffer, 0, read); position += read;
    }
  } finally { fs.closeSync(out); fs.closeSync(input); }
}
// Make the header agree with app.asar.unpacked: every unpacked file is listed
// with its size and executable bit; listed unpacked files that are gone are dropped.
function syncUnpacked(header, unpacked) {
  function prune(node, relative) {
    for (const [name, child] of Object.entries(node.files || {})) {
      const childPath = relative ? relative + '/' + name : name;
      if (child.files) { prune(child, childPath); if (child.unpacked && !fs.existsSync(path.join(unpacked, childPath))) delete node.files[name]; }
      else if (child.unpacked && !fs.existsSync(path.join(unpacked, childPath))) delete node.files[name];
    }
  }
  prune(header, '');
  (function walk(relative) {
    for (const name of fs.readdirSync(path.join(unpacked, relative))) {
      const childPath = relative ? relative + '/' + name : name, full = path.join(unpacked, childPath);
      const stat = fs.lstatSync(full);
      need(!stat.isSymbolicLink(), 'Links are not admitted in the Linux runtime: ' + childPath);
      if (stat.isDirectory()) { asarEntry(header, childPath, true); walk(childPath); continue; }
      const parent = asarEntry(header, path.posix.dirname(childPath) === '.' ? '' : path.posix.dirname(childPath), true);
      const existing = parent.files[name];
      if (existing && !existing.unpacked) continue; // A packed copy keeps precedence; unchanged.
      parent.files[name] = { size: stat.size, unpacked: true, ...(stat.mode & 0o100 ? { executable: true } : {}) };
    }
  })('');
}

// ---- npm: integrity-checked tarballs ----
async function npmPackage(spec, work) {
  const [, name, version] = /^(@?[^@]+)@(.+)$/.exec(spec) || [];
  need(name && version, 'Invalid npm spec ' + spec);
  const meta = JSON.parse((await download('https://registry.npmjs.org/' + name.replace('/', '%2f') + '/' + encodeURIComponent(version), 4 * 1024 ** 2)).toString('utf8'));
  need(meta.name === name && meta.version === version && /^sha512-/.test(meta.dist?.integrity || ''), 'npm metadata differs for ' + spec);
  const tarball = new URL(meta.dist.tarball);
  need(tarball.protocol === 'https:' && tarball.hostname === 'registry.npmjs.org', 'Untrusted npm tarball for ' + spec);
  const bytes = await download(tarball.href, 512 * 1024 ** 2);
  need('sha512-' + crypto.createHash('sha512').update(bytes).digest('base64') === meta.dist.integrity, 'npm integrity differs for ' + spec);
  const directory = fs.mkdtempSync(path.join(work, 'npm-'));
  fs.writeFileSync(path.join(directory, 'package.tgz'), bytes);
  execFileSync('tar', ['-xzf', 'package.tgz'], { cwd: directory });
  fs.rmSync(path.join(directory, 'package.tgz'));
  return { root: path.join(directory, 'package'), integrity: meta.dist.integrity };
}
function replaceDirectory(source, target) {
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.renameSync(source, target);
}
const machO = new Set(['cffaedfe', 'cafebabe', 'feedfacf', 'cefaedfe']);
function isMachO(file) {
  const fd = fs.openSync(file, 'r'), head = Buffer.alloc(4);
  try { return fs.readSync(fd, head, 0, 4, 0) === 4 && machO.has(head.toString('hex')); } finally { fs.closeSync(fd); }
}

// Exact vendor archives for the registered Pipeline. Keep local assembly
// available for inspecting older releases with their vendor checksums.
const releaseInputs = {
  electron: {
    version: '43.8.1',
    arm64: '9b26d2a0a526ba136d5d6a3b3fa6365c00c982480afff0aac291e2adf1641369',
    x64: '7e11ff34c837de9ffcdfad2a73be1905704a6c17eb6baf5763428f20e4975a79',
  },
  cloudflared: {
    version: '2026.10.4',
    arm64: '2b7203b4fb0ba28a0c1e12f8855ce2c25f76d266a8d5edafac5540b6812acff6',
    x64: 'ae5e8add7884b0531d66bbca4570d1de491ff6da51e4ebe7eb160cdf241d9e42',
  },
};

function checkLinuxExecutable(file, arch) {
  const header = Buffer.alloc(20);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    need(fs.readSync(fd, header, 0, 20, 0) === 20 &&
      header.subarray(0, 6).toString('hex') === '7f454c460201' &&
      [2, 3].includes(header.readUInt16LE(16)) &&
      header.readUInt16LE(18) === ({ arm64: 183, x64: 62 })[arch],
    'Expected a Linux ' + arch + ' executable at ' + path.basename(file));
  } finally { fs.closeSync(fd); }
}

async function assemble({ resources, arch, output, electronVersion, cloudflaredVersion, source, runtime }) {
  need(['arm64', 'x64'].includes(arch), 'Choose --arch arm64 or x64');
  need(path.isAbsolute(resources) && fs.existsSync(path.join(resources, 'app.asar')), 'Packaged Resources directory with app.asar required');
  need(path.isAbsolute(output) && !fs.existsSync(output), 'Output must be a new absolute directory');
  fs.mkdirSync(output, { recursive: true, mode: 0o700 });
  const work = fs.mkdtempSync(path.join(output, '.work-'));
  const tree = path.join(output, 'tree');
  const sourceAsar = readAsar(path.join(resources, 'app.asar'));
  const manifest = JSON.parse(readAsarFile(sourceAsar, path.join(resources, 'app.asar'), 'package.json').toString('utf8'));
  const info = JSON.parse(fs.readFileSync(path.join(resources, 'app.asar.unpacked/dist-electron/desktop-app/build-info.json'), 'utf8'));
  const descriptor = manifest.aglitDesktopEnvironment;
  if (source) need(info.gitCommit === source, 'Desktop build does not match the requested source');
  if (runtime) {
    need(info.version === runtime.version, 'Desktop version differs from its runtime descriptor');
    require('node:assert/strict').deepEqual(descriptor, runtime.aglitDesktopEnvironment);
  }
  // installation.cjs linuxExecutableName: the product name, which Desktop startup checks.
  const executable = descriptor?.productName || 'Aglit AI';
  if (!electronVersion) {
    const plist = path.join(resources, '../Frameworks/Electron Framework.framework/Resources/Info.plist');
    electronVersion = /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(fs.readFileSync(plist, 'utf8'))?.[1];
  }
  need(/^\d+\.\d+\.\d+$/.test(electronVersion || ''), 'Pass --electron-version');
  log('linux-runtime-source', { version: info.version, gitCommit: info.gitCommit, environment: descriptor?.environment || 'production', electronVersion, arch });

  // 1. Official Electron for Linux.
  const electronBase = 'https://github.com/electron/electron/releases/download/v' + electronVersion + '/';
  const electronZip = 'electron-v' + electronVersion + '-linux-' + arch + '.zip';
  const sums = (await download(electronBase + 'SHASUMS256.txt', 1024 ** 2)).toString('utf8');
  const expected = sums.split('\n').map(line => line.trim().split(/\s+\*?/)).find(parts => parts[1] === electronZip)?.[0];
  need(/^[a-f0-9]{64}$/.test(expected || ''), 'Electron checksum not published for ' + electronZip);
  if (process.env.AGLIT_PIPELINE_RUN_ID) {
    need(electronVersion === releaseInputs.electron.version && expected === releaseInputs.electron[arch],
      'Linux Electron version or archive differs from the release pin');
  }
  const electron = await download(electronBase + electronZip, 512 * 1024 ** 2);
  need(sha256(electron) === expected, 'Electron archive checksum differs');
  fs.writeFileSync(path.join(work, electronZip), electron);
  fs.mkdirSync(tree, { mode: 0o755 });
  execFileSync('unzip', ['-q', path.join(work, electronZip), '-d', tree]);
  checkLinuxExecutable(path.join(tree, 'electron'), arch);
  fs.renameSync(path.join(tree, 'electron'), path.join(tree, executable));
  fs.rmSync(path.join(tree, 'resources/default_app.asar'), { force: true });
  log('linux-runtime-electron', { electronZip, sha256: expected });

  // 2. Packaged JavaScript and extra resources (macOS-only bundles excluded).
  const skip = name => name.endsWith('.lproj') || name.endsWith('.icns') || name === 'app.asar' || name === 'app.asar.unpacked';
  for (const name of fs.readdirSync(resources)) {
    if (skip(name)) continue;
    execFileSync('cp', ['-R', path.join(resources, name), path.join(tree, 'resources', name)]);
  }
  const unpacked = path.join(tree, 'resources/app.asar.unpacked');
  execFileSync('cp', ['-R', path.join(resources, 'app.asar.unpacked'), unpacked]);
  const modules = path.join(unpacked, 'node_modules');
  const packageJson = relative => {
    const local = path.join(modules, relative, 'package.json');
    if (fs.existsSync(local)) return JSON.parse(fs.readFileSync(local, 'utf8'));
    const packed = readAsarFile(sourceAsar, path.join(resources, 'app.asar'), 'node_modules/' + relative + '/package.json');
    return packed ? JSON.parse(packed.toString('utf8')) : null;
  };
  const ported = [];
  // 3a. Platform packages: the Linux sibling named by the parent's optionalDependencies.
  const siblings = [
    ['@anthropic-ai/claude-code', '@anthropic-ai/claude-code-darwin-arm64', '@anthropic-ai/claude-code-linux-' + arch],
    ['@openai/codex', '@openai/codex-darwin-arm64', '@openai/codex-linux-' + arch],
    ['@ffmpeg-installer/ffmpeg', '@ffmpeg-installer/darwin-arm64', '@ffmpeg-installer/linux-' + arch],
    ['sharp', '@img/sharp-darwin-arm64', '@img/sharp-linux-' + arch],
    ['@img/sharp-linux-' + arch, '@img/sharp-libvips-darwin-arm64', '@img/sharp-libvips-linux-' + arch],
    ['@lydell/node-pty', '@lydell/node-pty-darwin-arm64', '@lydell/node-pty-linux-' + arch],
    ['@roamhq/wrtc', '@roamhq/wrtc-darwin-arm64', '@roamhq/wrtc-linux-' + arch],
    ['@teddyzhu/clipboard', '@teddyzhu/clipboard-darwin-arm64', '@teddyzhu/clipboard-linux-' + arch + '-gnu'],
  ];
  for (const [parentName, darwin, linux] of siblings) {
    if (!fs.existsSync(path.join(modules, darwin))) continue;
    const parent = packageJson(parentName);
    let pin = parent?.optionalDependencies?.[linux];
    need(typeof pin === 'string', 'No Linux build pinned by ' + parentName + ' for ' + linux);
    const spec = pin.startsWith('npm:') ? pin.slice(4) : linux + '@' + pin;
    const fetched = await npmPackage(spec, work);
    replaceDirectory(fetched.root, path.join(modules, linux));
    fs.rmSync(path.join(modules, darwin), { recursive: true, force: true });
    ported.push({ package: spec, replaces: darwin, integrity: fetched.integrity });
  }
  // 3b. Packages that ship every platform's N-API prebuild in one tarball.
  for (const [name, directory] of [['better-sqlite3', 'prebuilds'], ['classic-level', 'prebuilds'], ['@qwen-code/audio-capture', 'prebuilds']]) {
    const local = packageJson(name);
    if (!local) continue;
    const fetched = await npmPackage(name + '@' + local.version, work);
    const from = path.join(fetched.root, directory), to = path.join(modules, name, directory);
    for (const entry of fs.readdirSync(from)) {
      if (!entry.startsWith('linux-' + arch)) continue;
      fs.rmSync(path.join(to, entry), { recursive: true, force: true });
      execFileSync('cp', ['-R', path.join(from, entry), path.join(to, entry)]);
    }
    for (const entry of fs.readdirSync(to)) if (entry.startsWith('darwin')) fs.rmSync(path.join(to, entry), { recursive: true, force: true });
    ported.push({ package: name + '@' + local.version, files: directory + '/linux-' + arch + '*', integrity: fetched.integrity });
  }
  // 3c. ripgrep vendored by qwen-code.
  const qwen = packageJson('@qwen-code/qwen-code');
  if (qwen && fs.existsSync(path.join(modules, '@qwen-code/qwen-code/vendor/ripgrep'))) {
    const fetched = await npmPackage('@qwen-code/qwen-code@' + qwen.version, work);
    const vendor = path.join(modules, '@qwen-code/qwen-code/vendor/ripgrep'), linuxRg = arch + '-linux';
    if (fs.existsSync(path.join(fetched.root, 'vendor/ripgrep', linuxRg))) {
      replaceDirectory(path.join(fetched.root, 'vendor/ripgrep', linuxRg), path.join(vendor, linuxRg));
      fs.rmSync(path.join(vendor, 'arm64-darwin'), { recursive: true, force: true });
      ported.push({ package: '@qwen-code/qwen-code@' + qwen.version, files: 'vendor/ripgrep/' + linuxRg, integrity: fetched.integrity });
    }
  }
  // 3d. cloudflared: the same release as the packaged binary, from GitHub with its published digest.
  const cloudflaredBinary = path.join(modules, 'cloudflared/bin/cloudflared');
  if (process.env.AGLIT_PIPELINE_RUN_ID) {
    need(fs.existsSync(cloudflaredBinary) && cloudflaredVersion === releaseInputs.cloudflared.version,
      'Linux release requires the pinned tunnel version');
  }
  if (fs.existsSync(cloudflaredBinary)) {
    need(/^\d{4}\.\d+\.\d+$/.test(cloudflaredVersion || ''), 'Pass --cloudflared-version (the packaged cloudflared --version)');
    const release = JSON.parse((await download('https://api.github.com/repos/cloudflare/cloudflared/releases/tags/' + cloudflaredVersion, 4 * 1024 ** 2)).toString('utf8'));
    const assetName = 'cloudflared-linux-' + (arch === 'x64' ? 'amd64' : arch); // cloudflared names x64 "amd64"
    const asset = release.assets?.find(item => item.name === assetName);
    need(asset && /^sha256:[a-f0-9]{64}$/.test(asset.digest || ''), 'cloudflared digest not published for ' + assetName);
    if (process.env.AGLIT_PIPELINE_RUN_ID) {
      need(asset.digest === 'sha256:' + releaseInputs.cloudflared[arch], 'Linux tunnel archive differs from the release pin');
    }
    const bytes = await download(asset.browser_download_url, 256 * 1024 ** 2);
    need('sha256:' + sha256(bytes) === asset.digest, 'cloudflared checksum differs');
    fs.writeFileSync(cloudflaredBinary, bytes, { mode: 0o755 }); fs.chmodSync(cloudflaredBinary, 0o755);
    checkLinuxExecutable(cloudflaredBinary, arch);
    ported.push({ package: 'cloudflared ' + cloudflaredVersion, files: assetName, digest: asset.digest });
  }
  for (const name of ['fsevents']) fs.rmSync(path.join(modules, name), { recursive: true, force: true });
  // 4. Remove remaining macOS executables; they have no Linux build yet.
  const unported = new Map();
  (function walk(directory) {
    for (const name of fs.readdirSync(directory)) {
      const full = path.join(directory, name), stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) { fs.unlinkSync(full); continue; }
      if (stat.isDirectory()) { if (name.endsWith('.app') || name.endsWith('.framework')) { record(full); fs.rmSync(full, { recursive: true }); } else walk(full); continue; }
      if (stat.isFile() && isMachO(full)) { record(full); fs.unlinkSync(full); }
    }
  })(path.join(tree, 'resources'));
  function record(full) {
    const relative = path.relative(path.join(tree, 'resources'), full).split(path.sep);
    const scoped = relative.indexOf('node_modules');
    const key = scoped >= 0 ? relative.slice(0, scoped + (relative[scoped + 1]?.startsWith('@') ? 3 : 2)).join('/') : relative.slice(0, Math.min(3, relative.length)).join('/');
    unported.set(key, (unported.get(key) || 0) + 1);
  }
  // 5. Packed header follows the ported unpacked tree.
  const asar = readAsar(path.join(resources, 'app.asar'));
  syncUnpacked(asar.header, unpacked);
  writeAsar(path.join(resources, 'app.asar'), asar, path.join(tree, 'resources/app.asar'));
  // 6. Archive and the local build receipt (updates.cjs localLinuxBuildBundle).
  const id = crypto.randomUUID(), capsule = path.join(output, id);
  fs.mkdirSync(capsule, { mode: 0o700 });
  const stem = descriptor ? 'Aglit.' + descriptor.environment : 'Aglit.AI';
  const zipName = stem + '-' + info.version + '-linux-' + arch + '.zip';
  execFileSync('zip', ['-q', '-r', '-X', path.join(capsule, zipName), '.'], { cwd: tree, maxBuffer: 64 * 1024 ** 2 });
  const zipBytes = fs.statSync(path.join(capsule, zipName)).size;
  const zipHash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(path.join(capsule, zipName))) zipHash.update(chunk);
  const built = { platform: 'linux', arch, version: info.version, source: info.gitCommit, linuxIntegrity: 'archive-sha256',
    ...(descriptor ? { aglitDesktopEnvironment: descriptor } : {}), electronVersion,
    electronSha256: expected, ...(runtime ? { sourceArchiveSha256: runtime.archive.sha256 } : {}),
    assets: [{ name: zipName, size: zipBytes, sha256: zipHash.digest('hex') }], ported, unported: Object.fromEntries(unported) };
  const receiptBytes = Buffer.from(JSON.stringify(built, null, 1) + '\n');
  fs.writeFileSync(path.join(capsule, 'built-package-receipt.json'), receiptBytes, { mode: 0o600 });
  fs.writeFileSync(path.join(capsule, 'operation.json'), JSON.stringify({ kind: 'aglit-native-package-build-operation-v1', packageName: 'desktop-app',
    platform: 'linux', id, state: 'built', source: info.gitCommit, builtReceiptSha256: sha256(receiptBytes) }) + '\n', { mode: 0o600 });
  // The archive is the artifact; the ~2 GB staging tree would only hold disk on the build host.
  fs.rmSync(work, { recursive: true, force: true }); fs.rmSync(tree, { recursive: true, force: true });
  log('linux-runtime-built', { capsule, archive: zipName, size: zipBytes, ported: ported.length, unported: Object.fromEntries(unported) });
  return { capsule };
}

// The Mac lane's published Staging runtime: descriptor + parts on npm, each
// checked against the company publisher, npm integrity and the descriptor digests.
const registry = 'https://registry.npmjs.org/';
async function companyManifest(name, version) {
  const meta = JSON.parse((await download(registry + name.replace('/', '%2f') + '/' + encodeURIComponent(version), 4 * 1024 ** 2)).toString('utf8'));
  need(meta.name === name && meta.version === version && meta._npmUser?.name === 'aglit-ai-dev' &&
    /^sha512-[A-Za-z0-9+/]{86}==$/.test(meta.dist?.integrity || ''), 'Company npm publisher and integrity required for ' + name + '@' + version);
  return meta;
}
async function stagingRuntimeVersion(source) {
  need(/^[a-f0-9]{40}$/.test(source || ''), 'Pass --source with a full commit');
  // Both Linux builds must still resolve their input after the next Mac
  // publication moves staging-darwin-arm64. Use the publisher's exact version.
  const root = path.resolve(__dirname, '../../../..');
  const core = require('../../../../scripts/deploy/package-release-version.cjs').packageVersion(root, 'cli', source, true);
  const version = require('../../../../scripts/deploy/npm-package-release.cjs').stagingVersion(core, source, 'mac');
  const cli = await companyManifest('@aglit-ai/cli', version);
  const pin = cli.aglitDesktopRuntimeEnvironments?.staging?.['darwin-arm64'];
  need(/^\d+\.\d+\.\d+-runtime\.darwin-arm64\.environment-staging$/.test(pin || ''), 'Mac Staging CLI has no staging runtime pin');
  return pin;
}

async function runtimeInput(options) {
  const version = options.runtimeVersion || await stagingRuntimeVersion(options.source);
  need(/^\d+\.\d+\.\d+-runtime\.darwin-arm64(?:\.environment-(?:dev|staging))?$/.test(version), 'Unexpected runtime version ' + version);
  const contract = require('../../../../scripts/deploy/npm-runtime-contract.cjs');
  const { packageFile } = require('../../../cli/src/runtime-download.cjs');
  const descriptor = await companyManifest('@aglit-ai/cli', version);
  const runtime = contract.descriptor(JSON.parse(await packageFile(descriptor, 'runtime/desktop-runtime.json', 65536)));
  need(runtime.platform === 'mac' && contract.descriptorVersion(runtime) === version, 'Unexpected Mac runtime descriptor');
  if (options.source) need(runtime.sourceCommit === options.source, 'Mac runtime source differs from the requested commit');
  const parts = await Promise.all(runtime.chunks.map(chunk => companyManifest(chunk.package, chunk.version)));
  return { version, runtime, parts };
}

async function fromNpm(options) {
  need(path.isAbsolute(options.output || '') && !fs.existsSync(options.output), 'Output must be a new absolute directory');
  const download_ = path.join(path.dirname(options.output), path.basename(options.output) + '.mac-source');
  need(!fs.existsSync(download_), 'Remove the previous ' + download_ + ' first');
  fs.mkdirSync(download_, { mode: 0o700 });
  try {
    const { version, runtime, parts } = await runtimeInput(options);
    const archive = path.join(download_, 'desktop.zip');
    await require('../../../cli/src/runtime-download.cjs').downloadArchive({ descriptor: runtime, parts, destination: archive });
    log('linux-runtime-mac-source', { version, sourceCommit: runtime.sourceCommit, archiveSha256: runtime.archive.sha256 });
    const mac = path.join(download_, 'mac');
    execFileSync(process.platform === 'darwin' ? 'ditto' : 'unzip', process.platform === 'darwin' ? ['-x', '-k', archive, mac] : ['-q', archive, '-d', mac]);
    fs.rmSync(archive);
    const product = runtime.aglitDesktopEnvironment?.productName || 'Aglit AI';
    const resources = path.join(mac, product + '.app/Contents/Resources');
    let cloudflaredVersion = options.cloudflaredVersion;
    if (!cloudflaredVersion && process.platform === 'darwin') {
      const binary = path.join(resources, 'app.asar.unpacked/node_modules/cloudflared/bin/cloudflared');
      cloudflaredVersion = /version (\d{4}\.\d+\.\d+)/.exec(execFileSync(binary, ['--version'], { encoding: 'utf8', timeout: 30000 }))?.[1];
    }
    return await assemble({ ...options, resources, cloudflaredVersion, source: runtime.sourceCommit, runtime });
  } finally { fs.rmSync(download_, { recursive: true, force: true }); }
}

if (require.main === module) {
  const [command, ...args] = process.argv.slice(2), options = {};
  const names = { '--runtime-version': 'runtimeVersion', '--source': 'source', '--resources': 'resources', '--arch': 'arch', '--output': 'output', '--electron-version': 'electronVersion', '--cloudflared-version': 'cloudflaredVersion' };
  for (let index = 0; index < args.length; index += 2) {
    const name = names[args[index]];
    if (!name || args[index + 1] === undefined) { console.error('Unknown option ' + args[index]); process.exit(2); }
    options[name] = args[index + 1];
  }
  if (!['assemble', 'from-npm'].includes(command)) { console.error('Use: linux-runtime.cjs assemble --resources DIR | from-npm --source SHA, with --arch arm64|x64 --output DIR'); process.exit(2); }
  if (command === 'from-npm' && !options.runtimeVersion && !options.source) options.source = process.env.AGLIT_PIPELINE_SOURCE_COMMIT;
  (command === 'assemble' ? assemble(options) : fromNpm(options)).catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
}
module.exports = { checkLinuxExecutable, assemble, fromNpm, runtimeInput, readAsar, writeAsar, syncUnpacked };
