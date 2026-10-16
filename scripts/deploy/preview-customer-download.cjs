#!/usr/bin/env node
'use strict';
// Private loopback preview only. This never reads R2, promotes a release, or
// establishes acceptance of the live aglit.ai website.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { execFileSync } = require('node:child_process');
const { validate, packageCustomerMac } = require('./package-customer-mac.cjs');
const schema = require('./customer-installer-manifest.schema.json');
const optionNames = new Set(['release-dir', 'web-dir', 'source', 'app', 'port', 'platform']);

function parsePreviewOptions(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const name = argument.startsWith('--') ? argument.slice(2) : '';
    if (!optionNames.has(name) || Object.hasOwn(options, name))
      throw new Error('Unknown or duplicate preview option');
    const value = argv[++index];
    if (!value || value.startsWith('--')) throw new Error('Preview option value required');
    options[name] = value;
  }
  return options;
}

async function preview(options) {
  const platform = options.platform === undefined ? 'mac' : options.platform;
  if (!['mac', 'windows'].includes(platform)) throw new Error('Mac or Windows customer preview required');
  const windows = platform === 'windows';
  if (Object.keys(options).some(key => !optionNames.has(key)) ||
      !['release-dir', 'web-dir', 'source', ...(!windows ? ['app'] : [])]
        .every(key => typeof options[key] === 'string' && options[key]) ||
      !/^[a-f0-9]{40}$/.test(options.source) || (windows && options.app !== undefined))
    throw new Error('Exact release directory, built web directory, source and platform-specific options required');
  const port = options.port === undefined ? 49129 : Number(options.port);
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid loopback port');
  const release = fs.realpathSync(options['release-dir']);
  const web = fs.realpathSync(options['web-dir']);
  const checkedFile = (root, relative) => {
    const file = path.join(root, relative);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(file) !== file ||
        !file.startsWith(root + path.sep)) throw new Error('Preview file is not a regular confined file');
    return { file, stat };
  };
  const manifestName = windows ? 'customer-installer-windows.json' : 'customer-installer.json';
  const installerType = windows ? 'application/vnd.microsoft.portable-executable' : 'application/x-apple-diskimage';
  const manifestFile = checkedFile(release, manifestName);
  if (manifestFile.stat.size > 16384) throw new Error('Manifest exceeds preview limit');
  const manifestBytes = fs.readFileSync(manifestFile.file);
  const manifest = windows
    ? require('./customer-windows-signature.cjs').parseWindowsInstallerManifest(JSON.parse(manifestBytes.toString('utf8')))
    : validate(schema, JSON.parse(manifestBytes.toString('utf8')));
  if (manifest.sourceCommit !== options.source || manifest.fileName !==
      `Aglit.Customer-${manifest.version}-${windows ? 'windows-x64.exe' : 'mac-arm64.dmg'}`)
    throw new Error('Preview source or installer identity mismatch');
  const installer = checkedFile(release, manifest.fileName);
  if (installer.stat.size !== manifest.size) throw new Error('Preview installer size mismatch');
  if (windows) {
    if (installer.stat.nlink !== 1) throw new Error('Canonical Windows installer required');
    const fd = fs.openSync(installer.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const magic = Buffer.alloc(2);
      if (fs.readSync(fd, magic, 0, 2, 0) !== 2 || magic.toString('ascii') !== 'MZ')
        throw new Error('Actual Windows executable installer required');
    } finally { fs.closeSync(fd); }
  }
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(installer.file,
    { flags: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW })) hash.update(chunk);
  if (hash.digest('hex') !== manifest.sha256) throw new Error('Preview installer checksum mismatch');
  const afterHash = fs.lstatSync(installer.file);
  if (!afterHash.isFile() || afterHash.isSymbolicLink() || afterHash.dev !== installer.stat.dev ||
      afterHash.ino !== installer.stat.ino || afterHash.size !== installer.stat.size ||
      afterHash.mtimeMs !== installer.stat.mtimeMs || afterHash.nlink !== installer.stat.nlink)
    throw new Error('Preview installer changed during verification');
  if (!windows) {
    await packageCustomerMac({ app: options.app, source: options.source, version: manifest.version, 'verify-only': true });
    for (const file of [fs.realpathSync(options.app), installer.file]) {
      execFileSync('/usr/bin/codesign', ['--verify', '--strict', '-R',
        '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"', file], { stdio: 'ignore', timeout: 120000 });
    }
    execFileSync('/usr/bin/xcrun', ['stapler', 'validate', installer.file], { stdio: 'ignore', timeout: 120000 });
    execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', installer.file], { stdio: 'ignore', timeout: 120000 });
  }
  const index = checkedFile(web, 'index.html');
  const html = fs.readFileSync(index.file, 'utf8');
  const staticFiles = new Set(['index.html']);
  const safeStaticName = /^[A-Za-z0-9_.-]+\.(?:js|css|png|svg|ico|woff|woff2|webp|jpg|mp4)$/;
  for (const match of html.matchAll(/(?:src|href)=["']\/([^"']+)["']/g)) {
    if (safeStaticName.test(match[1])) staticFiles.add(match[1]);
  }
  const assetDirectory = path.join(web, 'assets');
  if (fs.existsSync(assetDirectory)) {
    if (fs.lstatSync(assetDirectory).isSymbolicLink() || fs.realpathSync(assetDirectory) !== assetDirectory)
      throw new Error('Confined built web assets required');
    const assets = fs.readdirSync(assetDirectory, { withFileTypes: true });
    if (assets.length > 4096) throw new Error('Preview assets exceed the bounded allowlist');
    for (const asset of assets) if (asset.isFile() && safeStaticName.test(asset.name)) staticFiles.add('assets/' + asset.name);
  }
  if (!html.includes('</body>')) throw new Error('Complete built Download page HTML required');
  const previewHtml = Buffer.from(html.replace('</body>',
    '<aside style="position:fixed;bottom:12px;left:12px;z-index:9999;padding:8px 12px;border:1px solid #d4d4d4;border-radius:8px;background:white;color:#171717;font:12px sans-serif">Private preview — verified candidate; not live aglit.ai</aside></body>'));
  const base = '/api/downloads/customer/' + platform;
  const assetBase = `${base}/versions/v${manifest.version}/assets/`;
  const metadata = { success: true, platform: windows ? 'win' : 'mac', tagName: `v${manifest.version}`, assets: [
    { name: manifest.fileName, size: manifest.size, contentType: installerType },
    { name: manifestName, size: manifestBytes.length, contentType: 'application/json' },
  ] };
  const origin = `http://127.0.0.1:${port}`;
  const server = http.createServer((req, res) => {
    const deny = status => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ error: status === 404 ? 'Not Found' : 'Bad Request' })); };
    if (req.method !== 'GET' || req.headers.host !== `127.0.0.1:${port}` ||
        (req.headers.origin && req.headers.origin !== origin)) return deny(400);
    let url;
    try { url = new URL(req.url, origin); } catch { return deny(400); }
    if (url.search || url.origin !== origin) return deny(400);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    const bytes = (data, type) => { res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length }); res.end(data); };
    if (url.pathname === base) return bytes(Buffer.from(JSON.stringify(metadata)), 'application/json');
    if (url.pathname === assetBase + manifestName) return bytes(manifestBytes, 'application/json');
    if (url.pathname === assetBase + manifest.fileName) {
      let fd;
      try {
        fd = fs.openSync(installer.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        const current = fs.fstatSync(fd);
        if (!current.isFile() || current.dev !== installer.stat.dev || current.ino !== installer.stat.ino ||
            current.size !== installer.stat.size || current.mtimeMs !== installer.stat.mtimeMs ||
            current.nlink !== installer.stat.nlink) {
          fs.closeSync(fd); return deny(404);
        }
      } catch { if (fd !== undefined) fs.closeSync(fd); return deny(404); }
      res.writeHead(200, { 'Content-Type': installerType, 'Content-Length': manifest.size,
        'Content-Disposition': `attachment; filename="${manifest.fileName}"` });
      const stream = fs.createReadStream(installer.file, { fd, autoClose: true });
      const digest = crypto.createHash('sha256'); let servedBytes = 0;
      const verified = new Transform({
        transform(chunk, _encoding, callback) {
          servedBytes += chunk.length;
          if (servedBytes > manifest.size) return callback(new Error('Preview installer changed'));
          digest.update(chunk); callback(null, chunk);
        },
        flush(callback) {
          callback(servedBytes === manifest.size && digest.digest('hex') === manifest.sha256
            ? undefined : new Error('Preview installer changed'));
        },
      });
      stream.on('error', () => res.destroy()); verified.on('error', () => res.destroy());
      res.on('close', () => { stream.destroy(); verified.destroy(); });
      stream.pipe(verified).pipe(res); return;
    }
    if (url.pathname.startsWith('/api/')) return deny(404);
    const relative = url.pathname === '/download' || url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!staticFiles.has(relative)) return deny(404);
    if (relative === 'index.html') return bytes(previewHtml, 'text/html');
    try {
      const file = checkedFile(web, relative);
      const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.mp4': 'video/mp4' };
      res.writeHead(200, { 'Content-Type': types[path.extname(relative)], 'Content-Length': file.stat.size });
      const stream = fs.createReadStream(file.file, { flags: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW });
      stream.on('error', () => res.destroy()); res.on('close', () => stream.destroy()); stream.pipe(res);
    } catch { deny(404); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  let deadline;
  const stop = () => { clearTimeout(deadline); server.closeAllConnections(); server.close(); };
  deadline = setTimeout(stop, 30 * 60 * 1000); deadline.unref();
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  console.log(JSON.stringify({ privatePreview: true, liveWebsiteAcceptance: false, url: origin + '/download',
    platform, sourceCommit: manifest.sourceCommit, version: manifest.version, expiresAfterMinutes: 30 }));
}
if (require.main === module) {
  Promise.resolve().then(() => preview(parsePreviewOptions(process.argv.slice(2)))).catch(() => {
    console.error('Private customer download preview could not start. Check the reviewed inputs.'); process.exitCode = 1;
  });
}
module.exports = { preview, parsePreviewOptions };
