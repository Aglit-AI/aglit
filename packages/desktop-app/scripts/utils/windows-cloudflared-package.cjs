'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), https = require('node:https');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../../../..');
const VERSION = '2026.10.4', BYTES = 55344848;
const SHA256 = '411b16d40c8d872243efeb52c550053d00af0a8a97fbb32e730fb8aba429eaa8';
const URL = 'https://github.com/cloudflare/cloudflared/releases/download/2026.10.4/cloudflared-windows-amd64.exe';
// Independently reproduced official older input; arbitrary existing bytes stay untouched.
const OLD = [
  { bytes: 68513948, sha256: 'b5d598b00cc3a28cabc5812d9f762819334614bae452db4e7f23eefe7b081556' },
  { bytes: 55329336, sha256: '12c7c887f8aaab779aef1dfa9b60673530a5adb88ecc55dd6df8f56e0b70f199' },
];
const CURRENT = { bytes: BYTES, sha256: SHA256 };
const PACKET_SHA256 = '4560015b8d851a7f1444e55cff84e0708aa455caf984d4005e47851ad7f2ffd0';
const need = value => { if (!value) throw Error('Pinned Windows cloudflared package preparation required'); };
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const stamp = s => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs, s.mode, s.nlink];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function directory(file) {
  const s = fs.lstatSync(file);
  need(s.isDirectory() && !s.isSymbolicLink() && fs.realpathSync(file).toLowerCase() === path.resolve(file).toLowerCase());
  return file;
}
function inside(root, file) {
  const relative = path.relative(root, file);
  need(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
  return file;
}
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
function small(file, maximum) {
  return held(file, maximum, (fd, s) => {
    const body = Buffer.alloc(s.size + 1); let count = 0, n;
    while (count < body.length && (n = fs.readSync(fd, body, count, body.length - count, count))) count += n;
    need(count === s.size); return body.subarray(0, count);
  }).value;
}
function policy() {
  const body = small(path.join(ROOT, 'scripts/deploy/public-windows-runtime-provenance.json'), 1024 * 1024);
  need(hash(body) === PACKET_SHA256);
  const packet = JSON.parse(body), sources = packet.sources.filter(row => row.id === 'cloudflared-windows-' + VERSION);
  const files = packet.files.filter(row => row.member === 'resources/app.asar.unpacked/node_modules/cloudflared/bin/cloudflared.exe');
  need(sources.length === 1 && files.length === 1 && sources[0].url === URL && sources[0].bytes === BYTES && sources[0].sha256 === SHA256 && files[0].source === sources[0].id && files[0].sourceMember === 'cloudflared-windows-amd64.exe' && files[0].bytes === BYTES && files[0].sha256 === SHA256);
  need(!process.env.CLOUDFLARED_VERSION || process.env.CLOUDFLARED_VERSION === VERSION);
  need(!process.env.CLOUDFLARED_BIN);
}
function binary(file, record = CURRENT, output) {
  return held(file, record.bytes, (fd, s) => {
    need(s.size === record.bytes);
    const dos = Buffer.alloc(64); need(fs.readSync(fd, dos, 0, 64, 0) === 64 && dos.toString('ascii', 0, 2) === 'MZ');
    const offset = dos.readUInt32LE(60), pe = Buffer.alloc(26);
    need(offset >= 64 && offset <= Math.min(1024 * 1024, s.size - pe.length) && fs.readSync(fd, pe, 0, pe.length, offset) === pe.length && pe.readUInt32LE(0) === 0x4550 && pe.readUInt16LE(4) === 0x8664 && pe.readUInt16LE(24) === 0x20b);
    const digest = crypto.createHash('sha256'), buffer = Buffer.alloc(128 * 1024); let at = 0, n;
    while ((n = fs.readSync(fd, buffer, 0, buffer.length, at))) {
      at += n; need(at <= s.size); digest.update(buffer.subarray(0, n));
      if (output !== undefined) { let done = 0; while (done < n) { const count = fs.writeSync(output, buffer, done, n - done); need(count > 0); done += count; } }
    }
    need(at === s.size && digest.digest('hex') === record.sha256);
  });
}
function entry(nodeModules, bound) {
  directory(nodeModules);
  const pkg = inside(bound, fs.realpathSync(path.join(nodeModules, 'cloudflared')));
  directory(pkg);
  const manifest = JSON.parse(small(path.join(pkg, 'package.json'), 65536));
  need(manifest.name === 'cloudflared' && manifest.version === '0.7.3');
  const bin = path.join(pkg, 'bin');
  if (fs.existsSync(bin)) { directory(bin); need(fs.readdirSync(bin).every(name => name === 'cloudflared.exe')); }
  return { bin, file: path.join(bin, 'cloudflared.exe') };
}
function previous(file) {
  try {
    const s = fs.lstatSync(file);
    if (s.size === BYTES) { binary(file); return { current: true }; }
    const record = OLD.find(row => row.bytes === s.size);
    need(record); return { current: false, original: binary(file, record).stamp, originalRecord: record };
  } catch (error) { if (error.code === 'ENOENT') return { current: false, original: null }; throw error; }
}
function originalScratch(root, localOutputDirectory) {
  if (localOutputDirectory !== undefined) {
    // Local development packaging downloads the same pinned public binary,
    // without inventing a public release or an original-release reservation.
    need(!process.env.AGLIT_GITHUB_RELEASE && typeof localOutputDirectory === 'string');
    const cache = directory(path.join(root, 'packages/desktop-app/.cache'));
    const output = path.resolve(localOutputDirectory);
    need(path.dirname(output) === cache);
    if (!fs.existsSync(output)) fs.mkdirSync(output);
    directory(output);
    execFileSync('git', ['check-ignore', '--quiet', '--', path.relative(root, output)], { cwd: root, stdio: 'ignore' });
    return directory(fs.mkdtempSync(path.join(output, 'cloudflared-inputs-')));
  }
  // Only the normal, already-admitted original build can allocate preparation output.
  need(process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app');
  const reference = JSON.parse(process.env.AGLIT_PACKAGE_BUILD_RESERVATION || 'null');
  const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const reserved = require('../../../../scripts/deploy/package-build-receipt.cjs').assertBuildReservation(reference, 'desktop-app', 'win', root, source, process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID);
  const workspace = reserved.outputs.workspace;
  need(workspace === path.join(root, 'release', 'github-build-' + reserved.outputSuffix) && reserved.outputs.outputDirectory === path.join(workspace, 'artifacts') && process.env.AGLIT_RELEASE_DIR === reserved.outputs.outputDirectory);
  directory(workspace);
  execFileSync('git', ['check-ignore', '--quiet', '--', path.relative(root, workspace)], { cwd: root, stdio: 'ignore' });
  return directory(fs.mkdtempSync(path.join(workspace, 'cloudflared-inputs-')));
}
function download(file) {
  const deadline = Date.now() + 120000;
  const output = fs.openSync(file, 'wx', 0o600);
  return new Promise((resolve, reject) => {
    let total = 0, settled = false;
    const requests = new Set(), responses = new Set();
    const close = owned => { try { owned.destroy(); } catch { /* Close the remaining owned transports too. */ } };
    const finish = error => {
      if (settled) return; settled = true; clearTimeout(timer);
      for (const response of responses) close(response);
      for (const request of requests) close(request);
      responses.clear(); requests.clear();
      try { if (!error) fs.fsyncSync(output); } catch { error = Error('Pinned cloudflared download incomplete'); } finally { fs.closeSync(output); }
      error ? reject(Error('Pinned cloudflared download incomplete')) : resolve();
    };
    const timer = setTimeout(() => finish(Error('deadline')), 120000);
    function get(url, redirects) {
      const parsed = new global.URL(url);
      need(parsed.protocol === 'https:' && !parsed.username && !parsed.password && redirects <= 5 && Date.now() < deadline && ['github.com', 'release-assets.githubusercontent.com'].includes(parsed.hostname));
      const request = https.get(parsed, { headers: { 'user-agent': 'aglit-desktop-packager' } }, response => {
        if (settled || !requests.has(request)) { close(response); return; }
        responses.add(response);
        response.on('error', () => { if (responses.has(response)) finish(Error('transport')); });
        response.on('aborted', () => { if (responses.has(response)) finish(Error('transport')); });
        if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
          const location = response.headers.location;
          responses.delete(response); requests.delete(request); close(response); close(request);
          try { get(new global.URL(location, parsed).href, redirects + 1); } catch { finish(Error('redirect')); } return;
        }
        if (response.statusCode !== 200 || response.headers['content-length'] !== undefined && response.headers['content-length'] !== String(BYTES)) { finish(Error('response')); return; }
        response.on('data', chunk => {
          if (settled) return;
          try { total += chunk.length; need(total <= BYTES); let at = 0; while (at < chunk.length) { const n = fs.writeSync(output, chunk, at, chunk.length - at); need(n > 0); at += n; } } catch { response.destroy(); finish(Error('length')); }
        });
        response.on('end', () => finish(total === BYTES ? null : Error('length')));
      });
      requests.add(request);
      request.setTimeout(30000, () => { if (requests.has(request)) finish(Error('timeout')); });
      request.on('error', () => { if (requests.has(request)) finish(Error('transport')); });
    }
    try { get(URL, 0); } catch { finish(Error('transport')); }
  });
}
function copy(source, target, record = CURRENT) {
  const fd = fs.openSync(target, 'wx', 0o755);
  try { binary(source, record, fd); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  binary(target, record);
}
function place(row, pinned, scratch, index) {
  if (row.current) { binary(row.file); return; }
  const incoming = path.join(scratch, 'incoming-' + index + '.exe'); copy(pinned, incoming);
  const now = previous(row.file); need(!now.current && same(now.original, row.original));
  if (!fs.existsSync(row.bin)) fs.mkdirSync(row.bin);
  directory(row.bin);
  need(fs.statSync(scratch).dev === fs.statSync(row.bin).dev);
  fs.renameSync(incoming, row.file); binary(row.file);
}
async function prepareWindowsCloudflared(options) {
  need(process.platform === 'win32' && process.arch === 'x64' && options && Object.getPrototypeOf(options) === Object.prototype && ['packageNodeModules,projectRoot','localOutputDirectory,packageNodeModules,projectRoot'].includes(Object.keys(options).sort().join(',')) && typeof options.projectRoot === 'string' && typeof options.packageNodeModules === 'string');
  if (options.localOutputDirectory !== undefined) need(!process.env.AGLIT_GITHUB_RELEASE && typeof options.localOutputDirectory === 'string');
  const root = fs.realpathSync(options.projectRoot);
  need(root === fs.realpathSync(ROOT) && path.resolve(options.packageNodeModules) === path.join(root, 'packages/desktop-app/node_modules'));
  policy();
  const roots = [path.join(root, 'node_modules')];
  if (fs.existsSync(path.join(options.packageNodeModules, 'cloudflared'))) roots.push(options.packageNodeModules);
  const rows = [...new Map(roots.map(nm => { const row = entry(nm, root); return [row.file, { ...row, ...previous(row.file) }]; })).values()];
  if (rows.every(row => row.current)) return;
  const scratch = originalScratch(root, options.localOutputDirectory), pinned = path.join(scratch, 'cloudflared-' + VERSION + '.exe');
  for (const row of rows) need(fs.statSync(scratch).dev === fs.statSync(fs.existsSync(row.bin) ? directory(row.bin) : directory(path.dirname(row.bin))).dev);
  // Preserve each admitted older input outside every packaged dependency tree.
  for (const [index, row] of rows.entries()) if (row.original) copy(row.file, path.join(scratch, 'previous-' + index + '.exe'), row.originalRecord);
  await download(pinned); binary(pinned);
  for (const [index, row] of rows.entries()) place(row, pinned, scratch, index);
}
function assertWindowsCloudflared(nodeModules) {
  need(process.platform === 'win32' && process.arch === 'x64'); policy();
  const root = fs.realpathSync(nodeModules), row = entry(root, root); binary(row.file);
}
module.exports = { prepareWindowsCloudflared, assertWindowsCloudflared };
