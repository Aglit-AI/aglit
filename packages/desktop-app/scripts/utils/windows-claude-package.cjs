'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { createRequire } = require('node:module');

const WRAPPER = '@anthropic-ai/claude-code', NATIVE = WRAPPER + '-win32-x64';
const PACKET = path.resolve(__dirname, '../../../../scripts/deploy/public-anthropic-windows-provenance.json');
const PACKET_SHA256 = '8d93f66178fa46887616798c86045fc4a3a18fd07604851959a8c3d23e9cf1e9';
const STUB_BYTES = 500, STUB_SHA256 = '6d7abae055d3b598281300a6c835086dec81bf3048f8a2294c5d3e50c8830d7b';
const need = value => { if (!value) throw Error('Pinned Windows Claude package preparation required'); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stamp = s => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs, s.mode, s.nlink];
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const contained = (root, file) => { const relative = path.relative(root, file); return relative && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative); };
const inside = (root, file) => { need(contained(root, file)); return file; };
function held(file, maximum, action) {
  const before = fs.lstatSync(file);
  need(before.isFile() && !before.isSymbolicLink() && before.nlink >= 1 && before.size > 0 && before.size <= maximum && fs.realpathSync(file).toLowerCase() === path.resolve(file).toLowerCase());
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(fd); need(same(stamp(opened), stamp(before)));
    const value = action(fd, opened);
    need(same(stamp(fs.fstatSync(fd)), stamp(opened)) && same(stamp(fs.lstatSync(file)), stamp(before)));
    return { value, stamp: stamp(before) };
  } finally { fs.closeSync(fd); }
}
function readBytes(fd, size) {
  const body = Buffer.alloc(size + 1); let total = 0, count;
  while (total < body.length && (count = fs.readSync(fd, body, total, body.length - total, total))) total += count;
  need(total === size); return body.subarray(0, total);
}
function bytes(file, maximum) { return held(file, maximum, (fd, stat) => readBytes(fd, stat.size)).value; }
function policy() {
  const body = bytes(PACKET, 16384); need(hash(body) === PACKET_SHA256);
  const p = JSON.parse(body), wrapper = p.sources.find(row => row.package === WRAPPER), native = p.sources.find(row => row.package === NATIVE);
  need(p.kind === 'aglit-public-anthropic-windows-provenance-v1' && p.platform === 'win' && wrapper && native && wrapper.version === native.version && p.wrapper.package === WRAPPER && p.wrapper.optionalDependency === NATIVE && p.wrapper.bin === 'bin/claude.exe' && p.file.sourcePackage === NATIVE && p.file.format === 'exact');
  return { wrapper, native, file: p.file };
}
function binary(file, p, output) {
  return held(file, p.file.originalBytes, (fd, stat) => {
    need(stat.size === p.file.originalBytes);
    const dos = Buffer.alloc(64); need(fs.readSync(fd, dos, 0, dos.length, 0) === dos.length && dos.toString('ascii', 0, 2) === 'MZ');
    const offset = dos.readUInt32LE(60), pe = Buffer.alloc(26);
    need(offset >= 64 && offset <= Math.min(1024 * 1024, stat.size - pe.length) && fs.readSync(fd, pe, 0, pe.length, offset) === pe.length && pe.readUInt32LE(0) === 0x4550 && pe.readUInt16LE(4) === 0x8664 && pe.readUInt16LE(24) === 0x20b);
    const digest = crypto.createHash('sha256'), buffer = Buffer.alloc(128 * 1024); let at = 0, count;
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, at))) {
      at += count; need(at <= stat.size); digest.update(buffer.subarray(0, count));
      if (output !== undefined) { let written = 0; while (written < count) { const size = fs.writeSync(output, buffer, written, count - written); need(size > 0); written += size; } }
    }
    need(at === stat.size && digest.digest('hex') === p.file.originalSha256);
  });
}
function packages(nodeModulesRoot, boundRoot, p, sourceMetadata) {
  const wrapper = inside(boundRoot, fs.realpathSync(path.join(nodeModulesRoot, WRAPPER)));
  const manifestPath = path.join(wrapper, 'package.json'), manifestBytes = bytes(manifestPath, 65536), manifest = JSON.parse(manifestBytes);
  need(manifest.name === WRAPPER && manifest.version === p.wrapper.version && manifest.bin?.claude === 'bin/claude.exe' && manifest.optionalDependencies?.[NATIVE] === p.native.version);
  if (sourceMetadata) need(hash(manifestBytes) === p.wrapper.packageJsonSha256);
  // A later beforePack copy can add the local sibling after early preparation.
  // Do not reuse require.resolve's cached fallback to the producer root.
  const candidate = createRequire(manifestPath).resolve.paths(NATIVE)
    .map(directory => path.join(directory, NATIVE, 'package.json'))
    .filter(file => contained(boundRoot, file)).find(file => fs.existsSync(file));
  need(candidate);
  const nativeManifestPath = inside(boundRoot, fs.realpathSync(candidate));
  const nativeBytes = bytes(nativeManifestPath, 65536), native = JSON.parse(nativeBytes);
  need(native.name === NATIVE && native.version === p.native.version);
  if (sourceMetadata) need(hash(nativeBytes) === p.native.packageJsonSha256);
  const bin = inside(wrapper, fs.realpathSync(path.join(wrapper, 'bin')));
  need(same(fs.readdirSync(bin).sort(), ['claude.exe'])); // Preserve/hold unknown or interrupted preparation.
  return { wrapper, entry: path.join(bin, 'claude.exe'), native: path.join(path.dirname(nativeManifestPath), 'claude.exe') };
}
function placeKnownPlaceholder(row, p) {
  // Verify the complete installed optional binary before allocating or replacing anything.
  binary(row.native, p);
  const size = fs.lstatSync(row.entry).size;
  if (size === p.file.originalBytes) { binary(row.entry, p); return; }
  need(size === STUB_BYTES);
  const original = held(row.entry, STUB_BYTES, (fd, stat) => { need(stat.size === STUB_BYTES && hash(readBytes(fd, stat.size)) === STUB_SHA256); });
  const temporary = path.join(path.dirname(row.entry), '.aglit-claude-' + crypto.randomUUID() + '.exe');
  const fd = fs.openSync(temporary, 'wx', 0o755);
  try { binary(row.native, p, fd); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  // A failed/uncertain private build input stays in place for inspection; never write
  // through a package-store hardlink, remove an unknown file, or patch an artifact.
  binary(temporary, p);
  const current = held(row.entry, STUB_BYTES, (input, stat) => { need(stat.size === STUB_BYTES && hash(readBytes(input, stat.size)) === STUB_SHA256); });
  need(same(current.stamp, original.stamp));
  fs.renameSync(temporary, row.entry);
  binary(row.entry, p);
}
function prepareWindowsClaude({ projectRoot, packageNodeModules }) {
  need(process.platform === 'win32' && process.arch === 'x64');
  const root = fs.realpathSync(projectRoot), p = policy();
  const roots = [path.join(root, 'node_modules')];
  if (packageNodeModules && fs.existsSync(path.join(packageNodeModules, WRAPPER))) roots.push(inside(root, path.resolve(packageNodeModules)));
  const seen = new Set();
  for (const nodeModulesRoot of roots) {
    const row = packages(nodeModulesRoot, root, p, true);
    if (seen.has(row.wrapper)) continue;
    seen.add(row.wrapper); placeKnownPlaceholder(row, p);
  }
}
function assertWindowsClaudePair(nodeModulesRoot) {
  need(process.platform === 'win32' && process.arch === 'x64');
  const root = fs.realpathSync(nodeModulesRoot), p = policy(), row = packages(root, root, p, false);
  binary(row.native, p); binary(row.entry, p);
}
function assertPackagedWindowsClaude(resources) {
  need(process.platform === 'win32' && process.arch === 'x64');
  const p = policy(), unpacked = fs.realpathSync(path.join(resources, 'app.asar.unpacked'));
  const wrapper = path.join(unpacked, 'node_modules', WRAPPER, 'bin', 'claude.exe');
  binary(inside(unpacked, wrapper), p);
  const duplicate = 'node_modules/' + NATIVE + '/claude.exe';
  need(!fs.lstatSync(path.join(unpacked, duplicate), { throwIfNoEntry: false }));
  const entries = require('@electron/asar').listPackage(path.join(resources, 'app.asar'));
  need(!entries.some(entry => ('/' + entry.replace(/\\/g, '/').toLowerCase()).endsWith('/' + duplicate)));
}
module.exports = { prepareWindowsClaude, assertWindowsClaudePair, assertPackagedWindowsClaude };
