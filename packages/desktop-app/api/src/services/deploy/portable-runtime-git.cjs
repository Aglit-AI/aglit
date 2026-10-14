'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const MANIFEST = 'portable-git.json';
const MAX_BYTES = 128 * 1024 * 1024;
const MAX_FILES = 1024;
const PUBLIC_VENDOR_CA_PEM = 'ucrt64/etc/ssl/cert.pem';
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const identity = st => [st.dev, st.ino, st.uid, st.mode, st.nlink, st.size, st.mtimeMs, st.ctimeMs].join(':');
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === keys.slice().sort().join(',');

function assertNativeTarget(data, platform, arch) {
  if (platform === 'win32') {
    if (data.length < 64 || data.subarray(0, 2).toString() !== 'MZ') throw Error('Native Git PE image required');
    const offset = data.readUInt32LE(60);
    if (offset > data.length - 6 || data.subarray(offset, offset + 4).toString('hex') !== '50450000' ||
        data.readUInt16LE(offset + 4) !== (arch === 'x64' ? 0x8664 : 0xaa64)) throw Error('Native Git PE target differs');
    return;
  }
  if (data.length < 8) throw Error('Native Git Mach-O image required');
  const magic = data.readUInt32BE(0), expected = arch === 'arm64' ? 0x0100000c : 0x01000007;
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) {
    const cpu = [0xcefaedfe, 0xcffaedfe].includes(magic) ? data.readUInt32LE(4) : data.readUInt32BE(4);
    if (cpu !== expected) throw Error('Native Git Mach-O target differs');
    return;
  }
  if (![0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca].includes(magic)) throw Error('Native Git Mach-O image required');
  const little = [0xbebafeca, 0xbfbafeca].includes(magic), read = offset => little ? data.readUInt32LE(offset) : data.readUInt32BE(offset);
  const count = read(4), stride = [0xcafebabf, 0xbfbafeca].includes(magic) ? 32 : 20;
  if (count < 1 || count > 32 || data.length < 8 + count * stride || !Array.from({ length: count }, (_, i) => read(8 + i * stride)).includes(expected)) throw Error('Native Git universal target differs');
}

function relative(value) {
  if (typeof value !== 'string' || value.length > 240 || !/^[A-Za-z0-9_./+-]+$/.test(value) ||
      value.split('/').some(p => !p || p === '.' || p === '..' || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)) ||
      /(?:^|\/)(?:\.git|\.env(?:\.[^/]*)?|\.ssh|\.git-credentials|profiles?|accounts?|auth\.json)(?:\/|$)/i.test(value) ||
      !['LICENSE.txt', 'COPYING'].includes(value) && !['bin/', 'cmd/', 'lib/', 'libexec/', 'certs/', 'licenses/', 'ucrt64/', 'usr/'].some(p => value.startsWith(p)) ||
      /\.(?:ts|tsx|c|cc|cpp|h|swift|map|pdb|key|pem|p12|pfx)$/i.test(value) && value !== PUBLIC_VENDOR_CA_PEM) throw Error('Unsafe portable Git resource');
  return value;
}
function heldBytes(file, maximum = MAX_BYTES, snapshot) {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > maximum) throw Error('Portable Git file custody denied');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const held = fs.fstatSync(fd), bytes = fs.readFileSync(fd);
    if (identity(before) !== identity(held) || identity(fs.fstatSync(fd)) !== identity(held) || identity(fs.lstatSync(file)) !== identity(held)) throw Error('Portable Git file changed during admission');
    snapshot?.(file, identity(held));
    return bytes;
  } finally { fs.closeSync(fd); }
}
function walk(root, prefix = '', files = []) {
  const directory = path.join(root, prefix);
  if (fs.lstatSync(directory).isSymbolicLink() || fs.realpathSync(directory) !== directory) throw Error('Portable Git directory must be canonical');
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    const name = prefix ? prefix + '/' + item.name : item.name;
    if (name === MANIFEST) continue;
    if (item.isSymbolicLink()) throw Error('Portable Git links are forbidden');
    if (item.isDirectory()) walk(root, name, files);
    else if (item.isFile()) { files.push(relative(name)); if (files.length > MAX_FILES) throw Error('Portable Git file budget exceeded'); }
    else throw Error('Portable Git special files are forbidden');
  }
  return files.sort();
}
function parseManifest(value) {
  if (!exact(value, ['kind', 'version', 'platform', 'arch', 'gitPath', 'execPath', 'caPath', 'files', 'provenance', 'qualification']) ||
      value.kind !== 'aglit-portable-git-v1' || value.version !== 1 || !['darwin', 'win32'].includes(value.platform) ||
      !['arm64', 'x64'].includes(value.arch) || value.gitPath !== (value.platform === 'darwin' ? 'bin/git' : 'cmd/git.exe') ||
      !['libexec/git-core', ...(value.platform === 'win32' ? ['ucrt64/bin'] : [])].includes(value.execPath) ||
      value.caPath !== null && !['certs/ca-bundle.crt', ...(value.platform === 'win32' ? ['ucrt64/etc/ssl/certs/ca-bundle.crt'] : [])].includes(value.caPath) ||
      value.platform === 'win32' && value.caPath === null) throw Error('Closed portable Git manifest required');
  if (!exact(value.provenance, ['sourceUrl', 'sourceSha256', 'licensePath']) || !/^[a-f0-9]{64}$/.test(value.provenance.sourceSha256 || '')) throw Error('Pinned Git source provenance required');
  const source = new URL(value.provenance.sourceUrl);
  if (source.protocol !== 'https:' || source.username || source.password || source.port || source.search || source.hash ||
      !['github.com', 'www.kernel.org', 'kernel.org'].includes(source.hostname)) throw Error('Primary public Git source required');
  relative(value.provenance.licensePath);
  if (!['LICENSE.txt', 'COPYING'].includes(value.provenance.licensePath) && !value.provenance.licensePath.startsWith('licenses/')) throw Error('Git license must be packaged');
  if (!exact(value.qualification, ['httpsRepository', 'gitVersion', 'result']) || value.qualification.result !== 'passed' ||
      !/^git version [0-9]+\.[0-9]+(?:\.[A-Za-z0-9._-]+)*$/.test(value.qualification.gitVersion || '')) throw Error('Actual Git HTTPS qualification required');
  const repo = new URL(value.qualification.httpsRepository);
  if (repo.protocol !== 'https:' || repo.hostname !== 'github.com' || repo.username || repo.password || repo.port || repo.search || repo.hash ||
      !/^\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+\.git$/.test(repo.pathname)) throw Error('Public GitHub HTTPS probe required');
  if (!Array.isArray(value.files) || !value.files.length || value.files.length > MAX_FILES) throw Error('Portable Git file budget invalid');
  const names = new Set(); let total = 0;
  for (const file of value.files) {
    if (!exact(file, ['path', 'bytes', 'sha256']) || !Number.isSafeInteger(file.bytes) || file.bytes < 1 || !/^[a-f0-9]{64}$/.test(file.sha256 || '')) throw Error('Invalid portable Git file record');
    relative(file.path); if (names.has(file.path)) throw Error('Duplicate portable Git file'); names.add(file.path); total += file.bytes;
  }
  if (total > MAX_BYTES) throw Error('Portable Git byte budget exceeded');
  for (const required of [value.gitPath, value.execPath + '/git-remote-http' + (value.platform === 'win32' ? '.exe' : ''),
    value.execPath + '/git-remote-https' + (value.platform === 'win32' ? '.exe' : ''), value.provenance.licensePath, ...(value.caPath ? [value.caPath] : [])]) {
    if (!names.has(required)) throw Error('Portable Git native/HTTPS/license closure missing');
  }
  return value;
}
function verifyPortableGit(root, expectedManifestSha, platform = process.platform, arch = process.arch, snapshot) {
  if (!path.isAbsolute(root) || !/^[a-f0-9]{64}$/.test(expectedManifestSha || '')) throw Error('Native baseline portable Git binding required');
  const bytes = heldBytes(path.join(root, MANIFEST), 512 * 1024, snapshot);
  if (sha(bytes) !== expectedManifestSha) throw Error('Portable Git manifest differs from native baseline');
  const manifest = parseManifest(JSON.parse(bytes));
  if (manifest.platform !== platform || manifest.arch !== arch) throw Error('Portable Git native target differs');
  if (JSON.stringify(walk(root)) !== JSON.stringify(manifest.files.map(f => f.path).sort())) throw Error('Portable Git file set differs');
  const nativeEntries = new Set([manifest.gitPath, manifest.execPath + '/git-remote-http' + (platform === 'win32' ? '.exe' : ''), manifest.execPath + '/git-remote-https' + (platform === 'win32' ? '.exe' : '')]);
  for (const file of manifest.files) {
    const data = heldBytes(path.join(root, file.path), MAX_BYTES, snapshot);
    if (data.length !== file.bytes || sha(data) !== file.sha256) throw Error('Portable Git resource differs');
    if (file.path === PUBLIC_VENDOR_CA_PEM || file.path === manifest.caPath) assertPublicCertificateBundle(data);
    if (nativeEntries.has(file.path)) {
      assertNativeTarget(data, platform, arch);
    }
  }
  return manifest;
}
function assertPublicCertificateBundle(bytes) {
  const text = bytes.toString('utf8');
  if (/-----BEGIN [^-]*PRIVATE KEY-----/.test(text)) throw Error('Private key forbidden in portable Git CA resource');
  const blocks = text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
  if (!blocks?.length) throw Error('Public certificates only in portable Git CA bundle');
  const labels = text.replace(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g, '')
    .split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  // curl/Mozilla bundles include public certificate labels followed by === separators.
  for (let i = 0; i < labels.length; i += 2) {
    if (!/^[A-Za-z0-9 ()_.,'+/-]{1,200}$/.test(labels[i]) || !/^=+$/.test(labels[i + 1] || '')) throw Error('Public certificates only in portable Git CA bundle');
  }
  for (const block of blocks) if (!new crypto.X509Certificate(block).ca) throw Error('Qualified CA certificate required');
}
function portableGitEnvironment(root, manifest) {
  const bin = path.join(root, manifest.platform === 'win32' ? 'cmd' : 'bin'), vendorBin = path.join(root, 'ucrt64', 'bin');
  const system = manifest.platform === 'win32' ? path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '/usr/bin:/bin';
  return { PATH: [bin, ...(manifest.platform === 'win32' ? [vendorBin] : []), system].join(manifest.platform === 'win32' ? ';' : ':'),
    GIT_EXEC_PATH: path.join(root, manifest.execPath), GIT_TEMPLATE_DIR: '',
    ...(manifest.caPath ? { GIT_SSL_CAINFO: path.join(root, manifest.caPath) } : {}),
    GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: manifest.platform === 'win32' ? 'NUL' : '/dev/null', LC_ALL: 'C' };
}
function resolvePortableGit(nativeRoot, baseline) {
  const root = path.join(nativeRoot, 'dist-electron', 'runtime', 'git');
  const snapshots = new Map();
  const manifest = verifyPortableGit(root, baseline?.runtimeGitManifestSha256, process.platform, process.arch, (file, stamp) => snapshots.set(file, stamp));
  return { executable: path.join(root, manifest.gitPath), env: portableGitEnvironment(root, manifest),
    assertCurrent() { if (fs.realpathSync(root) !== root) throw Error('Portable Git root changed');
      for (const [file, stamp] of snapshots) if (identity(fs.lstatSync(file)) !== stamp) throw Error('Admitted portable Git changed before execution'); },
  };
}
module.exports = { MANIFEST, MAX_BYTES, MAX_FILES, sha, heldBytes, walk, parseManifest, assertNativeTarget, assertPublicCertificateBundle, verifyPortableGit, portableGitEnvironment, resolvePortableGit };
