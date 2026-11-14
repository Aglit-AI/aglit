#!/usr/bin/env node
'use strict';

// Admit existing standard installer bytes. Never build, sign, publish or install.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const MAX_ARCHIVE_BYTES = 8 * 1024 ** 3;
const RECEIPT_KEYS = ['version', 'platform', 'source', 'parentReceiptDigest', 'archive', 'sha256', 'admission', 'createdAt'];

function fields(value, names) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !names.includes(key))) throw Error('Unknown admission option or receipt field');
}
function identity(options) {
  if (typeof options.stateDirectory !== 'string' || !path.isAbsolute(options.stateDirectory) ||
      typeof options.releaseId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(options.releaseId) ||
      !['mac', 'win'].includes(options.platform) ||
      options.allowUnsignedWindows !== undefined && typeof options.allowUnsignedWindows !== 'boolean' ||
      options.allowUnsignedWindows === true && options.platform !== 'win' ||
      options.allowUnnotarizedManagedMac !== undefined && typeof options.allowUnnotarizedManagedMac !== 'boolean' ||
      options.allowUnnotarizedManagedMac === true && options.platform !== 'mac') throw Error('Invalid release admission identity or policy');
  return path.resolve(options.stateDirectory);
}
function directory(filename, create = false) {
  if (create && !fs.existsSync(filename)) fs.mkdirSync(filename, { mode: 0o700 });
  const stat = fs.lstatSync(filename);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Admission directories must be real directories');
}
function stateRoot(filename) {
  directory(filename);
  if (fs.realpathSync(filename) !== filename) throw Error('Use the canonical pipeline state directory');
}
function openFile(filename, limit) {
  if (fs.lstatSync(filename).isSymbolicLink()) throw Error('Admission input cannot be a symbolic link');
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  const stat = fs.fstatSync(fd);
  if (!stat.isFile() || stat.size < 1 || stat.size > limit) {
    fs.closeSync(fd); throw Error('Admission input must be a bounded regular file');
  }
  return fd;
}
function readReceipt(filename) {
  const fd = openFile(filename, 1024 * 1024);
  try {
    const buffer = Buffer.alloc(1024 * 1024 + 1);
    let size = 0, count;
    while (size < buffer.length && (count = fs.readSync(fd, buffer, size, buffer.length - size, null))) size += count;
    if (size > 1024 * 1024) throw Error('Admission receipt exceeds limit');
    const bytes = buffer.subarray(0, size);
    return { value: JSON.parse(bytes.toString('utf8')), digest: crypto.createHash('sha256').update(bytes).digest('hex') };
  } finally { fs.closeSync(fd); }
}
function hashArchive(filename) {
  const fd = openFile(filename, MAX_ARCHIVE_BYTES), hash = crypto.createHash('sha256');
  const buffer = Buffer.alloc(1024 * 1024);
  let size = 0, count;
  try {
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null))) {
      size += count; if (size > MAX_ARCHIVE_BYTES) throw Error('Archive exceeds limit');
      hash.update(buffer.subarray(0, count));
    }
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}
function copyArchive(source, target, expected) {
  return require('./pipeline-release-archive-copy.cjs').copyReleaseArchive(source, target, expected);
}
function sealedCandidate(state, releaseId, platform) {
  const root = path.join(state, 'candidates'); directory(root);
  const candidate = path.join(root, releaseId); directory(candidate);
  const payload = path.join(candidate, 'payload'); directory(payload);
  const filename = path.join(payload, 'receipt.json');
  const receipt = readReceipt(filename), value = receipt.value;
  fields(value, ['version', 'sha', 'payloads']);
  if (Object.keys(value).length !== 3 || ![1, 2].includes(value.version) || !/^[a-f0-9]{40}$/.test(value.sha || '') ||
      !value.payloads || typeof value.payloads !== 'object' || Array.isArray(value.payloads) ||
      Object.keys(value.payloads).some(key => !['mac', 'win', 'linux'].includes(key)) || !value.payloads[platform]) {
    throw Error('A sealed candidate for this platform and exact source is required');
  }
  // Verify the original sealed platform payload before binding a new installer to it.
  const archive = value.version === 2
    ? require('./pipeline-archive-candidate.cjs').readArchiveCandidate(payload, value.sha, platform)
    : null;
  if (value.version === 1) require('./pipeline-artifacts.cjs').readCandidate(payload, value.sha, [platform]);
  if (readReceipt(filename).digest !== receipt.digest) throw Error('Candidate receipt changed during verification');
  return { filename, source: value.sha, parentReceiptDigest: receipt.digest, archive };
}
function nativeCommand(program, args, label, options = {}) {
  const result = spawnSync(program, args, { encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024, ...options });
  if (result.error || result.status !== 0) throw Error(label + ' failed');
  return result;
}
function nativeAdmission(prepared, platform, allowUnsignedWindows, allowUnnotarizedManagedMac) {
  const app = prepared.payload.sourceApp;
  if (platform === 'mac') {
    const display = nativeCommand('/usr/bin/codesign', ['--display', '--verbose=4', app], 'Mac signing identity verification');
    const flags=[...display.stderr.matchAll(/^CodeDirectory .*?flags=0x([a-f0-9]+)/gmi)];
    const publisherTeam = allowUnnotarizedManagedMac ? 'JXF6MR68Q8' : '8DVJD3J343';
    if (!/^Authority=Developer ID Application:/m.test(display.stderr) || !display.stderr.split(/\r?\n/).includes('TeamIdentifier=' + publisherTeam) || flags.length!==1 || !(parseInt(flags[0][1],16)&0x10000)) {
      throw Error('Aglit Developer ID and hardened runtime are required');
    }
    if(allowUnnotarizedManagedMac)return 'signed-managed-vm';
    // Public/native installer admission still requires Apple's ticket.
    nativeCommand('/usr/bin/xcrun', ['stapler', 'validate', app], 'Mac notarization ticket verification');
    return 'notarized';
  }
  const script = '$ErrorActionPreference="Stop"; $s=Get-AuthenticodeSignature -LiteralPath $env:AGLIT_ADMISSION_EXECUTABLE; ' +
    'if($s.Status -eq "Valid" -and $s.SignerCertificate.Subject -match "(?:^|,\\s*)CN=Aglit AI(?:,|$)"){[Console]::Out.Write("authenticode")} ' +
    'elseif($env:AGLIT_ADMISSION_ALLOW_UNSIGNED -eq "1" -and $s.Status -eq "NotSigned"){[Console]::Out.Write("unsigned-explicit")} ' +
    'else{throw "Windows signature rejected"}';
  const result = nativeCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 'Native Windows signature verification', {
    env: { ...process.env, AGLIT_ADMISSION_EXECUTABLE: path.join(app, 'Aglit AI.exe'), AGLIT_ADMISSION_ALLOW_UNSIGNED: allowUnsignedWindows ? '1' : '0' },
  });
  const admission = result.stdout.trim();
  if (!['authenticode', 'unsigned-explicit'].includes(admission)) throw Error('Unexpected Windows signature result');
  return admission;
}
async function readAdmittedRelease(options) {
  fields(options, ['stateDirectory', 'releaseId', 'platform', 'source', 'parentReceiptDigest', 'allowUnsignedWindows', 'allowUnnotarizedManagedMac']);
  const state = identity(options); stateRoot(state);
  if (!/^[a-f0-9]{40}$/.test(options.source || '') || !/^[a-f0-9]{64}$/.test(options.parentReceiptDigest || '')) throw Error('Invalid expected admission binding');
  const root = path.join(state, 'admitted-releases'), release = path.join(root, options.releaseId), target = path.join(release, options.platform);
  if (!fs.existsSync(path.join(target, 'receipt.json'))) throw Error('Standard ' + options.platform + ' release archive is not admitted; prepare it before deploying');
  for (const name of [root, release, target]) directory(name);
  const receipt = readReceipt(path.join(target, 'receipt.json')).value;
  fields(receipt, RECEIPT_KEYS);
  const allowed = options.platform === 'mac' ? options.allowUnnotarizedManagedMac === true ? ['notarized','signed-managed-vm'] : ['notarized'] : options.allowUnsignedWindows === true ? ['authenticode', 'unsigned-explicit'] : ['authenticode'];
  if (Object.keys(receipt).length !== RECEIPT_KEYS.length || receipt.version !== 1 || receipt.platform !== options.platform ||
      receipt.source !== options.source || receipt.parentReceiptDigest !== options.parentReceiptDigest ||
      receipt.archive !== path.join(target, 'release.zip') || !/^[a-f0-9]{64}$/.test(receipt.sha256 || '') ||
      !allowed.includes(receipt.admission) || !Number.isSafeInteger(receipt.createdAt) || receipt.createdAt < 1) throw Error('Admitted release receipt or signing policy mismatch');
  // Keep lease heartbeats running while the command listener hashes large archives.
  const fd = openFile(receipt.archive, MAX_ARCHIVE_BYTES), hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(receipt.archive, { fd, autoClose: true, highWaterMark: 1024 * 1024 });
  let size = 0;
  for await (const bytes of stream) {
    size += bytes.length; if (size > MAX_ARCHIVE_BYTES) throw Error('Admitted archive exceeds limit');
    hash.update(bytes);
  }
  if (hash.digest('hex') !== receipt.sha256) throw Error('Admitted archive checksum mismatch');
  return receipt;
}
function admitRelease(options) {
  fields(options, ['stateDirectory', 'releaseId', 'platform', 'archive', 'sha256', 'allowUnsignedWindows', 'allowUnnotarizedManagedMac', 'verifyOnly']);
  const state = identity(options); stateRoot(state);
  if (typeof options.archive !== 'string' || !path.isAbsolute(options.archive) || !options.archive.toLowerCase().endsWith('.zip') ||
      !/^[a-f0-9]{64}$/.test(options.sha256 || '') || options.verifyOnly !== undefined && typeof options.verifyOnly !== 'boolean') throw Error('Admission requires an absolute standard ZIP and expected SHA-256');
  if (options.platform === 'mac' && (process.platform !== 'darwin' || process.arch !== 'arm64') ||
      options.platform === 'win' && process.platform !== 'win32') throw Error('Admission requires native ' + (options.platform === 'mac' ? 'Apple silicon macOS' : 'Windows') + ' validation');
  const candidate = sealedCandidate(state, options.releaseId, options.platform);
  if (candidate.archive && candidate.archive.sha256 !== options.sha256) throw Error('Archive differs from sealed candidate');
  const root = path.join(state, 'admitted-releases'), release = path.join(root, options.releaseId), target = path.join(release, options.platform);
  let staging, lock, prepared;
  try {
    if (options.verifyOnly) staging = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-admission-verify-'));
    else {
      directory(root, true); directory(release, true);
      const lockPath = path.join(release, '.' + options.platform + '-admission-lock');
      fs.mkdirSync(lockPath, { mode: 0o700 }); lock = lockPath;
      if (fs.existsSync(target)) throw Error('Release already admitted; immutable admissions cannot be overwritten');
      staging = fs.mkdtempSync(path.join(release, '.' + options.platform + '-admission-'));
    }
    const archive = path.join(staging, 'release.zip'); copyArchive(options.archive, archive, options.sha256);
    prepared = require('./shared-release-payload.cjs').prepareSharedReleasePayload({
      archive, sha256: options.sha256, source: candidate.source, platform: options.platform,
      allowUnsignedWindows: options.allowUnsignedWindows === true, allowUnnotarizedManagedMac: options.allowUnnotarizedManagedMac === true,
    });
    const admission = nativeAdmission(prepared, options.platform, options.allowUnsignedWindows === true, options.allowUnnotarizedManagedMac === true);
    if (readReceipt(candidate.filename).digest !== candidate.parentReceiptDigest) throw Error('Candidate receipt changed during admission');
    if (hashArchive(archive) !== options.sha256) throw Error('Staged archive changed during admission');
    const receipt = { version: 1, platform: options.platform, source: candidate.source, parentReceiptDigest: candidate.parentReceiptDigest,
      archive: path.join(target, 'release.zip'), sha256: options.sha256, admission, createdAt: Date.now() };
    if (options.verifyOnly) return { ...receipt, verifiedOnly: true, admitted: false };
    const filename = path.join(staging, 'receipt.json'), fd = fs.openSync(filename, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(receipt, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.chmodSync(archive, 0o444); fs.chmodSync(filename, 0o444);
    if (fs.existsSync(target)) throw Error('Admission destination appeared during validation');
    fs.renameSync(staging, target); staging = undefined;
    return receipt;
  } finally {
    try { prepared?.dispose(); } finally {
      try { if (staging) fs.rmSync(staging, { recursive: true, force: true }); }
      finally { if (lock) fs.rmdirSync(lock); }
    }
  }
}
function parseOptions(args) {
  const values = { '--state-directory': 'stateDirectory', '--release-id': 'releaseId', '--platform': 'platform', '--archive': 'archive', '--sha256': 'sha256' };
  const switches = { '--allow-unsigned-windows': 'allowUnsignedWindows', '--verify-only': 'verifyOnly', '--allow-signed-managed-mac': 'allowUnnotarizedManagedMac' };
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const flag = args[index], key = values[flag] || switches[flag];
    if (!key || Object.hasOwn(options, key)) throw Error('Unknown or duplicate admission argument');
    if (switches[flag]) options[key] = true;
    else { const value = args[++index]; if (!value || value.startsWith('--')) throw Error('Missing admission argument value'); options[key] = value; }
  }
  return options;
}
module.exports = { admitRelease, readAdmittedRelease, parseOptions };
if (require.main === module) {
  try { console.log(JSON.stringify(admitRelease(parseOptions(process.argv.slice(2))), null, 2)); }
  catch (error) { console.error(String(error.message || 'Release admission failed')); process.exitCode = 1; }
}
, 'm').test(display.stderr) || flags.length!==1 || !(parseInt(flags[0][1],16)&0x10000)) {
      throw Error('Aglit Developer ID and hardened runtime are required');
    }
    if(allowUnnotarizedManagedMac)return 'signed-managed-vm';
    // Public/native installer admission still requires Apple's ticket.
    nativeCommand('/usr/bin/xcrun', ['stapler', 'validate', app], 'Mac notarization ticket verification');
    return 'notarized';
  }
  const script = '$ErrorActionPreference="Stop"; $s=Get-AuthenticodeSignature -LiteralPath $env:AGLIT_ADMISSION_EXECUTABLE; ' +
    'if($s.Status -eq "Valid" -and $s.SignerCertificate.Subject -match "(?:^|,\\s*)CN=Aglit AI(?:,|$)"){[Console]::Out.Write("authenticode")} ' +
    'elseif($env:AGLIT_ADMISSION_ALLOW_UNSIGNED -eq "1" -and $s.Status -eq "NotSigned"){[Console]::Out.Write("unsigned-explicit")} ' +
    'else{throw "Windows signature rejected"}';
  const result = nativeCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 'Native Windows signature verification', {
    env: { ...process.env, AGLIT_ADMISSION_EXECUTABLE: path.join(app, 'Aglit AI.exe'), AGLIT_ADMISSION_ALLOW_UNSIGNED: allowUnsignedWindows ? '1' : '0' },
  });
  const admission = result.stdout.trim();
  if (!['authenticode', 'unsigned-explicit'].includes(admission)) throw Error('Unexpected Windows signature result');
  return admission;
}
async function readAdmittedRelease(options) {
  fields(options, ['stateDirectory', 'releaseId', 'platform', 'source', 'parentReceiptDigest', 'allowUnsignedWindows', 'allowUnnotarizedManagedMac']);
  const state = identity(options); stateRoot(state);
  if (!/^[a-f0-9]{40}$/.test(options.source || '') || !/^[a-f0-9]{64}$/.test(options.parentReceiptDigest || '')) throw Error('Invalid expected admission binding');
  const root = path.join(state, 'admitted-releases'), release = path.join(root, options.releaseId), target = path.join(release, options.platform);
  if (!fs.existsSync(path.join(target, 'receipt.json'))) throw Error('Standard ' + options.platform + ' release archive is not admitted; prepare it before deploying');
  for (const name of [root, release, target]) directory(name);
  const receipt = readReceipt(path.join(target, 'receipt.json')).value;
  fields(receipt, RECEIPT_KEYS);
  const allowed = options.platform === 'mac' ? options.allowUnnotarizedManagedMac === true ? ['notarized','signed-managed-vm'] : ['notarized'] : options.allowUnsignedWindows === true ? ['authenticode', 'unsigned-explicit'] : ['authenticode'];
  if (Object.keys(receipt).length !== RECEIPT_KEYS.length || receipt.version !== 1 || receipt.platform !== options.platform ||
      receipt.source !== options.source || receipt.parentReceiptDigest !== options.parentReceiptDigest ||
      receipt.archive !== path.join(target, 'release.zip') || !/^[a-f0-9]{64}$/.test(receipt.sha256 || '') ||
      !allowed.includes(receipt.admission) || !Number.isSafeInteger(receipt.createdAt) || receipt.createdAt < 1) throw Error('Admitted release receipt or signing policy mismatch');
  // Keep lease heartbeats running while the command listener hashes large archives.
  const fd = openFile(receipt.archive, MAX_ARCHIVE_BYTES), hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(receipt.archive, { fd, autoClose: true, highWaterMark: 1024 * 1024 });
  let size = 0;
  for await (const bytes of stream) {
    size += bytes.length; if (size > MAX_ARCHIVE_BYTES) throw Error('Admitted archive exceeds limit');
    hash.update(bytes);
  }
  if (hash.digest('hex') !== receipt.sha256) throw Error('Admitted archive checksum mismatch');
  return receipt;
}
function admitRelease(options) {
  fields(options, ['stateDirectory', 'releaseId', 'platform', 'archive', 'sha256', 'allowUnsignedWindows', 'allowUnnotarizedManagedMac', 'verifyOnly']);
  const state = identity(options); stateRoot(state);
  if (typeof options.archive !== 'string' || !path.isAbsolute(options.archive) || !options.archive.toLowerCase().endsWith('.zip') ||
      !/^[a-f0-9]{64}$/.test(options.sha256 || '') || options.verifyOnly !== undefined && typeof options.verifyOnly !== 'boolean') throw Error('Admission requires an absolute standard ZIP and expected SHA-256');
  if (options.platform === 'mac' && (process.platform !== 'darwin' || process.arch !== 'arm64') ||
      options.platform === 'win' && process.platform !== 'win32') throw Error('Admission requires native ' + (options.platform === 'mac' ? 'Apple silicon macOS' : 'Windows') + ' validation');
  const candidate = sealedCandidate(state, options.releaseId, options.platform);
  if (candidate.archive && candidate.archive.sha256 !== options.sha256) throw Error('Archive differs from sealed candidate');
  const root = path.join(state, 'admitted-releases'), release = path.join(root, options.releaseId), target = path.join(release, options.platform);
  let staging, lock, prepared;
  try {
    if (options.verifyOnly) staging = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-admission-verify-'));
    else {
      directory(root, true); directory(release, true);
      const lockPath = path.join(release, '.' + options.platform + '-admission-lock');
      fs.mkdirSync(lockPath, { mode: 0o700 }); lock = lockPath;
      if (fs.existsSync(target)) throw Error('Release already admitted; immutable admissions cannot be overwritten');
      staging = fs.mkdtempSync(path.join(release, '.' + options.platform + '-admission-'));
    }
    const archive = path.join(staging, 'release.zip'); copyArchive(options.archive, archive, options.sha256);
    prepared = require('./shared-release-payload.cjs').prepareSharedReleasePayload({
      archive, sha256: options.sha256, source: candidate.source, platform: options.platform,
      allowUnsignedWindows: options.allowUnsignedWindows === true, allowUnnotarizedManagedMac: options.allowUnnotarizedManagedMac === true,
    });
    const admission = nativeAdmission(prepared, options.platform, options.allowUnsignedWindows === true, options.allowUnnotarizedManagedMac === true);
    if (readReceipt(candidate.filename).digest !== candidate.parentReceiptDigest) throw Error('Candidate receipt changed during admission');
    if (hashArchive(archive) !== options.sha256) throw Error('Staged archive changed during admission');
    const receipt = { version: 1, platform: options.platform, source: candidate.source, parentReceiptDigest: candidate.parentReceiptDigest,
      archive: path.join(target, 'release.zip'), sha256: options.sha256, admission, createdAt: Date.now() };
    if (options.verifyOnly) return { ...receipt, verifiedOnly: true, admitted: false };
    const filename = path.join(staging, 'receipt.json'), fd = fs.openSync(filename, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(receipt, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.chmodSync(archive, 0o444); fs.chmodSync(filename, 0o444);
    if (fs.existsSync(target)) throw Error('Admission destination appeared during validation');
    fs.renameSync(staging, target); staging = undefined;
    return receipt;
  } finally {
    try { prepared?.dispose(); } finally {
      try { if (staging) fs.rmSync(staging, { recursive: true, force: true }); }
      finally { if (lock) fs.rmdirSync(lock); }
    }
  }
}
function parseOptions(args) {
  const values = { '--state-directory': 'stateDirectory', '--release-id': 'releaseId', '--platform': 'platform', '--archive': 'archive', '--sha256': 'sha256' };
  const switches = { '--allow-unsigned-windows': 'allowUnsignedWindows', '--verify-only': 'verifyOnly', '--allow-signed-managed-mac': 'allowUnnotarizedManagedMac' };
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const flag = args[index], key = values[flag] || switches[flag];
    if (!key || Object.hasOwn(options, key)) throw Error('Unknown or duplicate admission argument');
    if (switches[flag]) options[key] = true;
    else { const value = args[++index]; if (!value || value.startsWith('--')) throw Error('Missing admission argument value'); options[key] = value; }
  }
  return options;
}
module.exports = { admitRelease, readAdmittedRelease, parseOptions };
if (require.main === module) {
  try { console.log(JSON.stringify(admitRelease(parseOptions(process.argv.slice(2))), null, 2)); }
  catch (error) { console.error(String(error.message || 'Release admission failed')); process.exitCode = 1; }
}
