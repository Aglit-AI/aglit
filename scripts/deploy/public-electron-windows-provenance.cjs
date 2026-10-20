'use strict';
// Content proof only. The caller owns native runtime/source admission, the
// closed containing archive and the actual sibling ASAR. No payload execution.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const PACKET_SHA256 = '1af8d1924bac4e83251d7e633f3559393acd7ca757358497d56354e2d7483c7b';
const MAX_HEADER = 32 * 1024 ** 2;
const MAX_LOCK = 4 * 1024 ** 2;
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const need = value => { if (!value) throw Error('windows-electron-provenance'); };
const closed = (value, keys) => need(value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join('\0') === [...keys].sort().join('\0'));
let packet;
try {
  const packetBytes = fs.readFileSync(path.join(__dirname, 'public-electron-windows-provenance.json'));
  need(packetBytes.length <= 65536 && sha(packetBytes) === PACKET_SHA256);
  packet = JSON.parse(packetBytes);
  need(packet.version === 1 && packet.kind === 'aglit-public-windows-electron-transform-sources-v1' &&
    packet.modules.length === 57 && packet.packages.length === 3);
} catch {
  if (require.main === module) { process.stderr.write('Windows Electron provenance unavailable\n'); process.exit(1); }
  throw Error('windows-electron-provenance');
}
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function sourceBinding(lock, patch) {
  need(Buffer.isBuffer(lock) && lock.length > 0 && lock.length <= MAX_LOCK &&
    Buffer.isBuffer(patch) && patch.length === packet.builderPatch.bytes && sha(patch) === packet.builderPatch.sha256);
  const text = lock.toString('utf8');
  need(Buffer.from(text).equals(lock));
  for (const source of packet.packages) {
    const expression = new RegExp('^  ' + escape(source.package + '@' + source.version) +
      ':\\r?\\n    resolution: \\{integrity: ' + escape(source.integrity) + '\\}\\r?$', 'gm');
    need([...text.matchAll(expression)].length === 1);
  }
  need([...text.matchAll(/^  app-builder-lib@26\.15\.3: 6ff6f0592f33c88de6bbf162e0cb8405dde1640965e0c51cb673aa7e97117db5\r?$/gm)].length === 1);
  const snapshot = /^  app-builder-lib@26\.15\.3\(patch_hash=6ff6f0592f33c88de6bbf162e0cb8405dde1640965e0c51cb673aa7e97117db5\)[^\r\n]*:\r?\n((?:    [^\r\n]*\r?\n|\r?\n)*)/gm;
  const snapshots = [...text.matchAll(snapshot)];
  need(snapshots.length === 1 && /^      resedit: 1\.7\.2\r?$/m.test(snapshots[0][1]));
  need([...text.matchAll(/^  resedit@1\.7\.2:\r?\n    dependencies:\r?\n      pe-library: 0\.4\.1\r?$/gm)].length === 1);
  need(/^  electron@43\.4\.1:\r?$/m.test(text));
}
function verifiedModules(sources) {
  closed(sources, packet.modules.map(row => row.id));
  const result = new Map();
  for (const row of packet.modules) {
    const body = sources[row.id];
    need(Buffer.isBuffer(body) && body.length === row.bytes && sha(body) === row.sha256 &&
      Buffer.from(body.toString('utf8')).equals(body));
    result.set(row.id, body);
  }
  return result;
}
function canonicalHeader(header) {
  need(Buffer.isBuffer(header) && header.length > 0 && header.length <= MAX_HEADER);
  const text = header.toString('utf8');
  need(Buffer.from(text).equals(header));
  const value = JSON.parse(text);
  closed(value, ['files']);
  need(value.files && typeof value.files === 'object' && !Array.isArray(value.files) &&
    JSON.stringify(value) === text); // rejects duplicate keys/noncanonical writer metadata
  return sha(header);
}
async function proveWindowsElectronInternal(input) {
  closed(input, ['candidate', 'asarHeader', 'officialExe', 'sourceLock', 'builderPatch', 'moduleSources', 'sourceCommit']);
  need(typeof input.sourceCommit === 'string' && /^[a-f0-9]{40}$/.test(input.sourceCommit));
  need(Buffer.isBuffer(input.candidate) && input.candidate.length === packet.electron.memberBytes &&
    Buffer.isBuffer(input.officialExe) && input.officialExe.length === packet.electron.memberBytes &&
    sha(input.officialExe) === packet.electron.memberSha256);
  sourceBinding(input.sourceLock, input.builderPatch);
  const modules = verifiedModules(input.moduleSources);
  const headerSha256 = canonicalHeader(input.asarHeader);
  const cache = new Map();
  const builderId = 'app-builder-lib/out/electron/electronWin.js';
  const integrityId = 'app-builder-lib/out/asar/integrity.js';
  const sentinel = 'aglit-in-memory-official-electron.exe';
  let reads = 0, writes = 0, generated;
  function load(id) {
    if (cache.has(id)) return cache.get(id).exports;
    const body = modules.get(id);
    need(body);
    const module = { exports: {} };
    cache.set(id, module);
    const requireClosed = request => {
      if (id === integrityId) {
        if (request === 'crypto') return crypto;
        if (request === 'path') return path.win32;
        if (request === 'builder-util') return Object.freeze({}); // no extra-resource matchers
        if (request === 'fs/promises') return Object.freeze({
          readdir: async directory => { need(directory === 'resources'); return ['app.asar']; },
        });
        if (request === './asar') return Object.freeze({
          readAsarHeader: async file => { need(file === 'resources\\app.asar'); return { header: input.asarHeader }; },
        });
      }
      if (id === builderId) {
        if (request === 'fs/promises') return Object.freeze({
          readFile: async file => { need(file === sentinel && ++reads === 1); return input.officialExe; },
          writeFile: async (file, bytes) => { need(file === sentinel && ++writes === 1 && Buffer.isBuffer(bytes)); generated = bytes; },
        });
        // This exact pinned builder module uses builder-util only to log after
        // generating bytes. A silent log capability cannot read/write payloads.
        if (request === 'builder-util') return Object.freeze({ log: Object.freeze({ info() {}, filePath: value => value }) });
        if (request === 'path') return path;
        if (request === 'resedit') return load('resedit/dist/index.js');
      }
      if (id.startsWith('resedit/') && request === 'pe-library') return load('pe-library/dist/index.js');
      need(typeof request === 'string' && request.startsWith('.') && !request.includes('\\') && !request.includes('\0'));
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(id), request));
      need(target.startsWith(id.split('/')[0] + '/dist/') && modules.has(target));
      return load(target);
    };
    const wrapper = vm.runInThisContext('(function(exports,require,module,__filename,__dirname){\n' +
      body.toString('utf8') + '\n})', { filename: 'public-source/' + id, timeout: 5000 });
    wrapper(module.exports, requireClosed, module, id, path.posix.dirname(id));
    return module.exports;
  }
  // Execute the same pinned builder header-hash code. Its filesystem capability
  // exposes only the retained, independently closed sibling header in memory.
  const integrityModule = load(integrityId);
  need(Object.keys(integrityModule).join(',') === 'computeData' && typeof integrityModule.computeData === 'function');
  const integrity = await integrityModule.computeData({ resourcesPath: 'resources', resourcesRelativePath: 'resources',
    resourcesDestinationPath: 'resources', extraResourceMatchers: [] });
  need(Object.keys(integrity).join(',') === 'resources\\app.asar' &&
    integrity['resources\\app.asar'].algorithm === 'SHA256' && integrity['resources\\app.asar'].hash === headerSha256);
  const builder = load(builderId);
  need(Object.keys(builder).join(',') === 'addWinAsarIntegrity' && typeof builder.addWinAsarIntegrity === 'function');
  await builder.addWinAsarIntegrity(sentinel, integrity);
  need(reads === 1 && writes === 1 && Buffer.isBuffer(generated) && generated.length === input.candidate.length &&
    generated.equals(input.candidate));
  return Object.freeze({
    version: 1, kind: 'aglit-public-windows-electron-byte-proof-v1', sourceCommit: input.sourceCommit,
    candidateBytes: generated.length, candidateSha256: sha(generated), asarHeaderBytes: input.asarHeader.length,
    asarHeaderSha256: headerSha256, officialMemberSha256: packet.electron.memberSha256,
    officialArchiveSha256: packet.electron.archiveSha256, sourcePacketSha256: PACKET_SHA256,
    sourceLockSha256: sha(input.sourceLock), builderPatchSha256: sha(input.builderPatch),
    moduleClosureSha256: sha(Buffer.from(JSON.stringify(packet.modules.map(row => [row.id, row.bytes, row.sha256])))),
  });
}
async function proveWindowsElectron(input) {
  try { return await proveWindowsElectronInternal(input); }
  catch { throw Error('windows-electron-provenance'); }
}
async function commandLine() {
  need(process.argv.length === 2);
  let total = 0, chunks = [];
  const maximum = packet.electron.memberBytes * 2 + MAX_HEADER + MAX_LOCK + 1024 ** 2 + 65536;
  for await (const chunk of process.stdin) { total += chunk.length; need(total <= maximum); chunks.push(chunk); }
  const bytes = Buffer.concat(chunks); chunks = [];
  need(bytes.length >= 4);
  const metaSize = bytes.readUInt32LE(0);
  need(metaSize > 0 && metaSize <= 1024 ** 2 && 4 + metaSize <= bytes.length);
  const metadata = JSON.parse(bytes.subarray(4, 4 + metaSize).toString('utf8'));
  closed(metadata, ['version', 'sourceCommit', 'candidateBytes', 'officialExeBytes', 'asarHeaderBytes', 'sourceLockBytes', 'builderPatchBytes', 'moduleSources']);
  need(metadata.version === 1 && metadata.candidateBytes === packet.electron.memberBytes &&
    metadata.officialExeBytes === packet.electron.memberBytes && Number.isSafeInteger(metadata.asarHeaderBytes) &&
    metadata.asarHeaderBytes > 0 && metadata.asarHeaderBytes <= MAX_HEADER &&
    Number.isSafeInteger(metadata.sourceLockBytes) && metadata.sourceLockBytes > 0 && metadata.sourceLockBytes <= MAX_LOCK &&
    metadata.builderPatchBytes === packet.builderPatch.bytes);
  closed(metadata.moduleSources, packet.modules.map(row => row.id));
  const moduleSources = Object.create(null);
  for (const row of packet.modules) {
    const encoded = metadata.moduleSources[row.id];
    need(typeof encoded === 'string' && encoded.length <= Math.ceil(row.bytes / 3) * 4);
    const body = Buffer.from(encoded, 'base64');
    need(body.toString('base64') === encoded); moduleSources[row.id] = body;
  }
  let at = 4 + metaSize;
  const take = size => { need(at + size <= bytes.length); const part = bytes.subarray(at, at + size); at += size; return part; };
  const officialExe = take(metadata.officialExeBytes), candidate = take(metadata.candidateBytes),
    asarHeader = take(metadata.asarHeaderBytes), sourceLock = take(metadata.sourceLockBytes), builderPatch = take(metadata.builderPatchBytes);
  need(at === bytes.length);
  const receipt = await proveWindowsElectron({ officialExe, candidate, asarHeader, sourceLock, builderPatch,
    moduleSources, sourceCommit: metadata.sourceCommit });
  process.stdout.write(JSON.stringify(receipt) + '\n');
}
module.exports = { proveWindowsElectron };
if (require.main === module) {
  const timeout = setTimeout(() => process.exit(1), 180000); timeout.unref();
  commandLine().catch(() => { process.stderr.write('Windows Electron provenance unavailable\n'); process.exitCode = 1; });
}
