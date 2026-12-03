#!/usr/bin/env node
'use strict';
// Builds the local Windows guest application store for Desktop Dev from the
// published npm runtime (@aglit-ai/cli@<version>-runtime.win32-x64). GitHub
// release repositories are retired; npm is the only guest software channel.
//
// Usage (on the Windows Dev computer):
//   node scripts/dev/prepare-windows-npm-guest.cjs --store <profile>\development-application-v1 [--version 5.0.23291] [--zip <assembled desktop.zip>]
// Writes <store>/builds/<sourceCommit>/{baseline.json,application.zip} and
// <store>/current.json: the development-application-v1 catalog that Windows
// Dev setup installs into a new mini computer.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');

const args = process.argv.slice(2);
const arg = (name, fallback) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : fallback; };
const store = arg('store');
const version = arg('version', '5.0.23291');
const prebuilt = arg('zip');
const registry = 'https://registry.npmjs.org/@aglit-ai/cli';
if (!store || !path.isAbsolute(store)) throw Error('--store <absolute dir> required');
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Closed runtime version required');

const sha256File = file => new Promise((resolve, reject) => {
  const hash = crypto.createHash('sha256');
  fs.createReadStream(file).on('data', chunk => hash.update(chunk)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
});
async function fetchJson(url) {
  const response = await fetch(url); if (!response.ok) throw Error('npm metadata unavailable: ' + response.status + ' ' + url);
  return response.json();
}
async function fetchBuffer(url) {
  const response = await fetch(url); if (!response.ok) throw Error('npm tarball unavailable: ' + response.status + ' ' + url);
  return Buffer.from(await response.arrayBuffer());
}
// Minimal ustar reader for one npm tarball (gzip).
function tarFile(tgz, wanted) {
  const tar = zlib.gunzipSync(tgz);
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(header.subarray(124, 136).toString('utf8').replace(/\0.*$/s, '').trim() || '0', 8);
    const full = prefix ? prefix + '/' + name : name;
    if (full === wanted) return tar.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw Error('npm tarball entry missing: ' + wanted);
}

async function assemble(target) {
  const spec = version + '-runtime.win32-x64';
  const meta = await fetchJson(registry + '/' + spec);
  const descriptor = JSON.parse(tarFile(await fetchBuffer(meta.dist.tarball), 'package/runtime/desktop-runtime.json').toString('utf8'));
  if (descriptor.kind !== 'aglit-cli-desktop-runtime-v4' || descriptor.version !== version || !descriptor.archive || !Array.isArray(descriptor.chunks) || !/^[a-f0-9]{64}$/.test(descriptor.archive.sha256)) throw Error('Closed npm runtime descriptor required');
  const temp = target + '.partial';
  fs.rmSync(temp, {force: true});
  const out = fs.openSync(temp, 'w', 0o600);
  try {
    for (const part of descriptor.chunks) {
      if (part.package !== '@aglit-ai/cli' || !/^runtime\/[A-Za-z0-9._-]+$/.test(part.file)) throw Error('Closed npm runtime chunk required');
      const partMeta = await fetchJson(registry + '/' + part.version);
      const bytes = tarFile(await fetchBuffer(partMeta.dist.tarball), 'package/' + part.file);
      if (bytes.length !== part.size || crypto.createHash('sha256').update(bytes).digest('hex') !== part.sha256) throw Error('npm runtime part changed: ' + part.version);
      fs.writeSync(out, bytes);
      process.stdout.write('part ' + part.version + '\n');
    }
  } finally { fs.closeSync(out); }
  if (fs.statSync(temp).size !== descriptor.archive.size || await sha256File(temp) !== descriptor.archive.sha256) throw Error('Assembled npm runtime differs from descriptor');
  fs.renameSync(temp, target);
  return target;
}

// Central-directory zip reader with streamed per-entry hashing.
function zipEntries(fd, size) {
  const tailLength = Math.min(size, 65557), tail = Buffer.alloc(tailLength);
  fs.readSync(fd, tail, 0, tailLength, size - tailLength);
  let eocd = -1; for (let i = tailLength - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw Error('Zip directory missing');
  const count = tail.readUInt16LE(eocd + 10), cdSize = tail.readUInt32LE(eocd + 12), cdOffset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw Error('Zip64 runtime archives are not supported');
  const cd = Buffer.alloc(cdSize); fs.readSync(fd, cd, 0, cdSize, cdOffset);
  const entries = [];
  for (let p = 0, n = 0; n < count; n++) {
    if (cd.readUInt32LE(p) !== 0x02014b50) throw Error('Zip central entry invalid');
    const method = cd.readUInt16LE(p + 10), compressed = cd.readUInt32LE(p + 20), bytes = cd.readUInt32LE(p + 24);
    const nameLength = cd.readUInt16LE(p + 28), extraLength = cd.readUInt16LE(p + 30), commentLength = cd.readUInt16LE(p + 32), local = cd.readUInt32LE(p + 42);
    const name = cd.subarray(p + 46, p + 46 + nameLength).toString('utf8').replace(/\\/g, '/');
    entries.push({name, method, compressed, bytes, local});
    p += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}
function hashEntry(fd, entry) {
  const header = Buffer.alloc(30); fs.readSync(fd, header, 0, 30, entry.local);
  if (header.readUInt32LE(0) !== 0x04034b50) throw Error('Zip local entry invalid: ' + entry.name);
  const start = entry.local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256'); let total = 0;
    if (entry.compressed === 0) { resolve({sha256: hash.digest('hex'), bytes: 0}); return; }
    const raw = fs.createReadStream(null, {fd, start, end: start + entry.compressed - 1, autoClose: false});
    const stream = entry.method === 0 ? raw : entry.method === 8 ? raw.pipe(zlib.createInflateRaw()) : null;
    if (!stream) { reject(Error('Unsupported zip method ' + entry.method + ': ' + entry.name)); return; }
    raw.on('error', reject);
    stream.on('data', chunk => { total += chunk.length; hash.update(chunk); }).on('error', reject)
      .on('end', () => total === entry.bytes ? resolve({sha256: hash.digest('hex'), bytes: total}) : reject(Error('Zip entry size differs: ' + entry.name)));
  });
}

(async () => {
  fs.mkdirSync(store, {recursive: true});
  const staging = path.join(store, 'staging');
  fs.mkdirSync(staging, {recursive: true});
  const zip = prebuilt ? path.resolve(prebuilt) : await assemble(path.join(staging, 'desktop-' + version + '.zip'));
  const size = fs.statSync(zip).size, archiveSha = await sha256File(zip);
  const fd = fs.openSync(zip, 'r');
  const files = []; let buildInfo;
  try {
    for (const entry of zipEntries(fd, size)) {
      if (entry.name.endsWith('/')) continue;
      const pin = await hashEntry(fd, entry);
      files.push({path: entry.name, bytes: pin.bytes, sha256: pin.sha256});
      if (entry.name === 'resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json') {
        const header = Buffer.alloc(30); fs.readSync(fd, header, 0, 30, entry.local);
        const start = entry.local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
        const raw = Buffer.alloc(entry.compressed); fs.readSync(fd, raw, 0, entry.compressed, start);
        buildInfo = JSON.parse((entry.method === 8 ? zlib.inflateRawSync(raw) : raw).toString('utf8'));
      }
    }
  } finally { fs.closeSync(fd); }
  if (!buildInfo || buildInfo.dirty !== false || !/^[a-f0-9]{40}$/.test(buildInfo.gitCommit || '') || !/^[a-f0-9]{64}$/.test(buildInfo.fingerprint || '') || buildInfo.version !== version)
    throw Error('Clean published build identity required: ' + JSON.stringify({gitCommit: buildInfo?.gitCommit, version: buildInfo?.version, dirty: buildInfo?.dirty, fingerprint: !!buildInfo?.fingerprint}));
  const codex = files.find(row => /^resources\/app\.asar\.unpacked\/node_modules\/@openai\/codex(?:-win32-x64)?\/(?:[A-Za-z0-9._-]+\/)*codex\.exe$/.test(row.path));
  if (!codex) throw Error('Published Codex binary missing');
  const baseline = {
    arch: 'x64', baselineFingerprint: buildInfo.fingerprint, bytes: size, codexBinary: codex.path, codexSha256: codex.sha256,
    fastGitUpdates: false, files, kind: 'aglit-development-windows-guest-v1', launcher: 'Aglit AI.exe', platform: 'win32',
    sha256: archiveSha, sourceCommit: buildInfo.gitCommit,
    supervisor: 'resources/app.asar.unpacked/dist-electron/desktop-app/electron/runtime-supervisor.js', version,
  };
  // Validate with the product contract before publishing the store.
  const contract = path.join(__dirname, '../../packages/host-setup-shared/src/contracts/customer-windows-guest-baseline-contract.ts');
  const {code} = require('esbuild').transformSync(fs.readFileSync(contract, 'utf8'), {loader: 'ts', format: 'cjs', target: 'node18'});
  const mod = {exports: {}}; new Function('module', 'exports', 'require', code)(mod, mod.exports, require);
  const rejected = files.filter(row => !mod.exports.windowsBaselineRelativePath(row.path) || !mod.exports.windowsBaselineFileBytes(row.path, row.bytes));
  if (rejected.length) throw Error('Contract rejects ' + rejected.length + ' paths, e.g. ' + rejected.slice(0, 8).map(row => row.path + ':' + row.bytes).join(', '));
  mod.exports.parseCustomerWindowsDevelopmentGuestBaseline(baseline);
  const build = path.join(store, 'builds', buildInfo.gitCommit);
  fs.mkdirSync(build, {recursive: true});
  fs.writeFileSync(path.join(build, 'baseline.json'), JSON.stringify(baseline), {mode: 0o600});
  const archive = path.join(build, 'application.zip');
  if (path.resolve(zip) !== path.resolve(archive)) { fs.rmSync(archive, {force: true}); fs.renameSync(zip, archive); }
  fs.rmSync(staging, {recursive: true, force: true});
  if (process.platform === 'win32') {
    // Owner-only ACL, as Desktop Dev requires for private development software.
    // USERDOMAIN can be WORKGROUP on non-domain hosts, so grant by SID.
    const sid = execFileSync('whoami', ['/user', '/fo', 'csv', '/nh'], {encoding: 'utf8'}).trim().split(',').pop().replace(/"/g, '');
    if (!/^S-1-5-21-[\d-]+$/.test(sid)) throw new Error('Current Windows user SID not found');
    const user = '*' + sid;
    // Make only the store root private; children inherit it. Applying /inheritance:r with /T
    // to files leaves them with an empty DACL, which Desktop Dev then fails to open (EPERM).
    execFileSync('icacls', [store, '/inheritance:r', '/grant:r', user + ':(OI)(CI)F', '*S-1-5-18:(OI)(CI)F', '/C', '/Q'], {stdio: 'inherit'});
    execFileSync('icacls', [path.join(store, '*'), '/reset', '/T', '/C', '/Q'], {stdio: 'inherit'});
    // Desktop Dev also requires each build directory itself to be protected and owner-private.
    execFileSync('icacls', [build, '/inheritance:r', '/grant:r', user + ':(OI)(CI)F', '*S-1-5-18:(OI)(CI)F', '/C', '/Q'], {stdio: 'inherit'});
    execFileSync('icacls', [store, '/setowner', user, '/T', '/C', '/Q'], {stdio: 'inherit'});
  }
  const selection = path.join(store, 'current.json');
  const pendingSelection = selection + '-' + crypto.randomUUID();
  fs.writeFileSync(pendingSelection, JSON.stringify({kind: 'aglit-local-development-build-v1', sourceCommit: buildInfo.gitCommit}), {flag: 'wx', mode: 0o600});
  fs.renameSync(pendingSelection, selection);
  console.log(JSON.stringify({store, sourceCommit: buildInfo.gitCommit, version, files: files.length, bytes: size, sha256: archiveSha}));
})().catch(error => { console.error(error.message); process.exit(1); });
