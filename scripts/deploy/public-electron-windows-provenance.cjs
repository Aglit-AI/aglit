'use strict';
// Content proof only. The caller owns native runtime/source admission, the
// closed containing archive and the actual sibling ASAR. No payload execution.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const PACKET_SHA256 = 'b6a86187b2fae64bc57de12333846765921332a7643d7ce974fa6133676f6a37';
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
  need(packet.version === 2 && packet.kind === 'aglit-public-windows-electron-transform-sources-v2' &&
    packet.modules.length === 58 && packet.packages.length === 3);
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
  need([...text.matchAll(/^  app-builder-lib@26\.15\.3: 948f6728c921a09f9804fc6eae29c18de7e50dd993e680bee8df7bf7cd4df2c3\r?$/gm)].length === 1);
  const snapshot = /^  app-builder-lib@26\.15\.3\(patch_hash=948f6728c921a09f9804fc6eae29c18de7e50dd993e680bee8df7bf7cd4df2c3\)[^\r\n]*:\r?\n((?:    [^\r\n]*\r?\n|\r?\n)*)/gm;
  const snapshots = [...text.matchAll(snapshot)];
  // pnpm creates separate snapshots for peer dependency contexts. Every
  // context must retain the reviewed patch and the same single resedit edge.
  const peerHeaders = [...text.matchAll(/^  app-builder-lib@26\.15\.3\([^\r\n]*\):\r?$/gm)]
    .map(row => row[0].replace(/\r$/, ''));
  const peerHeaderSet = new Set(peerHeaders);
  need(snapshots.length > 0 && snapshots.length <= 64 && peerHeaders.length === snapshots.length &&
    peerHeaderSet.size === peerHeaders.length &&
    snapshots.every(row => peerHeaderSet.has(row[0].split(/\r?\n/, 1)[0])));
  for (const row of snapshots) {
    const edges = [...row[1].matchAll(/^      resedit:[^\r\n]*$/gm)];
    need(edges.length === 1 && edges[0][0] === '      resedit: 1.7.2');
  }
  need([...text.matchAll(/^  resedit@1\.7\.2:\r?\n    dependencies:\r?\n      pe-library: 0\.4\.1\r?$/gm)].length === 1);
  need(/^  electron@43\.8\.1:\r?$/m.test(text));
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
function iconPins(productName) {
  const channel = productName === undefined ? 'production' :
    productName === 'Aglit Computer Use (Dev)' ? 'dev' :
    productName === 'Aglit Computer Use (Staging)' ? 'staging' : null;
  need(channel !== null);
  const branding = packet.branding;
  return [branding.channelIcons[channel], {bytes: branding.iconBytes, sha256: branding.iconSha256}];
}
function windowsX64SigningFields(bytes) {
  need(bytes.length >= 64 && bytes.readUInt16LE(0) === 0x5a4d);
  const header = bytes.readUInt32LE(0x3c);
  const optional = header + 24;
  const checksum = optional + 64;
  const security = optional + 112 + 32;
  need(security + 8 <= bytes.length && bytes.readUInt32LE(header) === 0x00004550 &&
    bytes.readUInt16LE(optional) === 0x20b && bytes.readUInt32LE(optional + 108) >= 5);
  return {checksum, security, start: bytes.readUInt32LE(security), size: bytes.readUInt32LE(security + 4)};
}

// The containing scanner verifies the original embedded signature and inspects
// each of the checksum, directory entry and trailer as unproved bytes.
function matchesSignedImage(candidate, generated) {
  const {checksum, security, start, size} = windowsX64SigningFields(generated);
  need(start === 0 && size === 0);
  const signed = windowsX64SigningFields(candidate);
  const aligned = Math.ceil(generated.length / 8) * 8;
  return signed.checksum === checksum && signed.security === security &&
    signed.start === aligned && signed.size > 8 && signed.start + signed.size === candidate.length &&
    candidate.subarray(generated.length, signed.start).every(byte => byte === 0) &&
    candidate.subarray(0, checksum).equals(generated.subarray(0, checksum)) &&
    candidate.subarray(checksum + 4, security).equals(generated.subarray(checksum + 4, security)) &&
    candidate.subarray(security + 8, generated.length).equals(generated.subarray(security + 8));
}

function enableSignedDesktopFuses(executable) {
  // @electron/fuses wire v1, as configured by the signed Desktop build.
  const sentinel = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');
  const first = executable.indexOf(sentinel);
  const wire = first + sentinel.length;
  need(first >= 0 && first === executable.lastIndexOf(sentinel) && wire + 11 <= executable.length &&
    executable[wire] === 1 && executable[wire + 1] === 9);
  // Embedded ASAR integrity validation and loading only from the ASAR.
  for (const index of [4, 5]) {
    const offset = wire + 2 + index;
    need(executable[offset] === 0x30);
    executable[offset] = 0x31;
  }
}

async function proveWindowsElectronInternal(input) {
  closed(input, ['candidate', 'asarHeader', 'officialExe', 'sourceLock', 'builderPatch', 'moduleSources', 'sourceCommit', 'brandingIcon', ...(input.expectedProductName===undefined?[]:['expectedProductName'])]);
  need(input.expectedProductName===undefined||['Aglit Computer Use (Dev)','Aglit Computer Use (Staging)'].includes(input.expectedProductName));
  need(typeof input.sourceCommit === 'string' && /^[a-f0-9]{40}$/.test(input.sourceCommit));
  need(Buffer.isBuffer(input.candidate) && input.candidate.length >= packet.electron.memberBytes && input.candidate.length <= packet.branding.maximumCandidateBytes &&
    Buffer.isBuffer(input.officialExe) && input.officialExe.length === packet.electron.memberBytes &&
    sha(input.officialExe) === packet.electron.memberSha256);
  need(Buffer.isBuffer(input.brandingIcon) && iconPins(input.expectedProductName).some(pin =>
    input.brandingIcon.length === pin.bytes && sha(input.brandingIcon) === pin.sha256));
  sourceBinding(input.sourceLock, input.builderPatch);
  const modules = verifiedModules(input.moduleSources);
  const headerSha256 = canonicalHeader(input.asarHeader);
  const cache = new Map();
  const builderId = 'app-builder-lib/out/electron/electronWin.js';
  const integrityId = 'app-builder-lib/out/asar/integrity.js';
  const editorId = 'app-builder-lib/out/util/resEdit.js';
  const sentinel = 'aglit-in-memory-official-electron.exe';
  let reads = 0, writes = 0, generated, iconReads = 0;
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
      if (id === editorId) {
        if (request === 'resedit') return load('resedit/dist/index.js');
        if (request === 'builder-util') return Object.freeze({ log: Object.freeze({ warn() { need(false); } }) });
        if (request === 'fs/promises') return Object.freeze({
          readFile: async file => {
            if (file === 'aglit-fixed-public-icon.ico') { need(++iconReads === 1); return input.brandingIcon; }
            need(file === sentinel && ++reads === 2 && Buffer.isBuffer(generated)); return generated;
          },
          writeFile: async (file, bytes) => { need(file === sentinel && ++writes === 2 && Buffer.isBuffer(bytes)); generated = bytes; },
        });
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
  need(reads === 1 && writes === 1 && Buffer.isBuffer(generated));
  const signedImage = windowsX64SigningFields(input.candidate).size !== 0;
  if (input.expectedProductName!==undefined || !generated.equals(input.candidate)) {
    // Select only a reviewed public product identity and release number; generate
    // every resource again from official bytes, the pinned editor and source icon.
    const resedit = load('resedit/dist/index.js');
    const candidateResources = resedit.NtExecutableResource.from(resedit.NtExecutable.from(input.candidate, {ignoreCert: true}));
    const versions = resedit.Resource.VersionInfo.fromEntries(candidateResources.entries);
    need(versions.length === 1);
    const values = versions[0].getStringValues({ lang: 1033, codepage: 1200 });
    const productName = values.ProductName;
    need(typeof productName === 'string' && (input.expectedProductName===undefined?packet.branding.productNames.includes(productName):productName===input.expectedProductName) &&
      values.FileDescription === productName);
    const release = values.FileVersion;
    need(typeof release === 'string' && /^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})$/.test(release));
    const numbers = release.split('.').map(Number);
    need(numbers[0] === packet.branding.major && numbers[1] === packet.branding.minor && numbers.every(n => n <= 65535));
    const editor = load(editorId);
    need(Object.keys(editor).join(',') === 'editWindowsResources' && typeof editor.editWindowsResources === 'function');
    let versionStrings = {ProductName: productName, FileDescription: productName};
    if (signedImage) {
      // Electron-builder uses its full signed resource editor. Reproduce only
      // the reviewed product identity and the builder's four-digit copyright year.
      const copyright = values.LegalCopyright;
      need(typeof copyright === 'string' && new RegExp('^Copyright \u00a9 20[0-9]{2} ' + escape(productName) + '$').test(copyright));
      versionStrings = {
        FileDescription: productName,
        ProductName: productName,
        LegalCopyright: copyright,
        InternalName: input.expectedProductName ?? 'Aglit AI',
        OriginalFilename: '',
      };
    }
    await editor.editWindowsResources({ file: sentinel,
      versionStrings, fileVersion: release, productVersion: release, iconPath: 'aglit-fixed-public-icon.ico' });
    need(reads === 2 && writes === 2 && iconReads === 1);
  }
  if (signedImage) {
    enableSignedDesktopFuses(generated);
    need(matchesSignedImage(input.candidate, generated));
  } else {
    need(generated.equals(input.candidate));
  }
  return Object.freeze({
    version: 2, kind: 'aglit-public-windows-electron-byte-proof-v2', sourceCommit: input.sourceCommit,
    candidateBytes: input.candidate.length, candidateSha256: sha(input.candidate), asarHeaderBytes: input.asarHeader.length,
    asarHeaderSha256: headerSha256, officialMemberSha256: packet.electron.memberSha256,
    officialArchiveSha256: packet.electron.archiveSha256, sourcePacketSha256: PACKET_SHA256,
    sourceLockSha256: sha(input.sourceLock), builderPatchSha256: sha(input.builderPatch), brandingIconSha256: sha(input.brandingIcon),
    moduleClosureSha256: sha(Buffer.from(JSON.stringify(packet.modules.map(row => [row.id, row.bytes, row.sha256])))),
    ...(input.expectedProductName===undefined?{}:{expectedProductName:input.expectedProductName}),
  });
}
async function proveWindowsElectron(input) {
  try { return await proveWindowsElectronInternal(input); }
  catch { throw Error('windows-electron-provenance'); }
}
async function commandLine() {
  need(process.argv.length === 2);
  let total = 0, chunks = [];
  const maximum = packet.electron.memberBytes + packet.branding.maximumCandidateBytes + packet.branding.iconBytes + MAX_HEADER + MAX_LOCK + 1024 ** 2 + 65536;
  for await (const chunk of process.stdin) { total += chunk.length; need(total <= maximum); chunks.push(chunk); }
  const bytes = Buffer.concat(chunks); chunks = [];
  need(bytes.length >= 4);
  const metaSize = bytes.readUInt32LE(0);
  need(metaSize > 0 && metaSize <= 1024 ** 2 && 4 + metaSize <= bytes.length);
  const metadata = JSON.parse(bytes.subarray(4, 4 + metaSize).toString('utf8'));
  closed(metadata, ['version', 'sourceCommit', 'candidateBytes', 'officialExeBytes', 'asarHeaderBytes', 'sourceLockBytes', 'builderPatchBytes', 'moduleSources', 'brandingIconBytes', ...(metadata.expectedProductName===undefined?[]:['expectedProductName'])]);
  need(metadata.version === 2 && Number.isSafeInteger(metadata.candidateBytes) && metadata.candidateBytes >= packet.electron.memberBytes && metadata.candidateBytes <= packet.branding.maximumCandidateBytes &&
    metadata.officialExeBytes === packet.electron.memberBytes && Number.isSafeInteger(metadata.asarHeaderBytes) &&
    metadata.asarHeaderBytes > 0 && metadata.asarHeaderBytes <= MAX_HEADER &&
    Number.isSafeInteger(metadata.sourceLockBytes) && metadata.sourceLockBytes > 0 && metadata.sourceLockBytes <= MAX_LOCK &&
    metadata.builderPatchBytes === packet.builderPatch.bytes && iconPins(metadata.expectedProductName).some(pin => pin.bytes === metadata.brandingIconBytes));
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
    asarHeader = take(metadata.asarHeaderBytes), sourceLock = take(metadata.sourceLockBytes), builderPatch = take(metadata.builderPatchBytes), brandingIcon = take(metadata.brandingIconBytes);
  need(at === bytes.length);
  const receipt = await proveWindowsElectron({ officialExe, candidate, asarHeader, sourceLock, builderPatch,
    moduleSources, brandingIcon, sourceCommit: metadata.sourceCommit, ...(metadata.expectedProductName===undefined?{}:{expectedProductName:metadata.expectedProductName}) });
  process.stdout.write(JSON.stringify(receipt) + '\n');
}
module.exports = { proveWindowsElectron };
if (require.main === module) {
  const timeout = setTimeout(() => process.exit(1), 180000); timeout.unref();
  commandLine().catch(() => { process.stderr.write('Windows Electron provenance unavailable\n'); process.exitCode = 1; });
}
