#!/usr/bin/env node
'use strict';
// Private loopback preview only. This never reads R2, promotes a release, or
// establishes acceptance of the live aglit.ai website.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { validate, parseOptions, packageCustomerMac } = require('./package-customer-mac.cjs');
const schema = require('./customer-installer-manifest.schema.json');

async function preview(options) {
  const allowed = ['release-dir', 'web-dir', 'source', 'app', 'port'];
  if (Object.keys(options).some(key => !allowed.includes(key)) ||
      !['release-dir', 'web-dir', 'source', 'app'].every(key => typeof options[key] === 'string' && options[key]) ||
      !/^[a-f0-9]{40}$/.test(options.source)) throw new Error('Exact release directory, built web directory and source required');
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
  const manifestFile = checkedFile(release, 'customer-installer.json');
  if (manifestFile.stat.size > 16384) throw new Error('Manifest exceeds preview limit');
  const manifestBytes = fs.readFileSync(manifestFile.file);
  const manifest = validate(schema, JSON.parse(manifestBytes.toString('utf8')));
  if (manifest.sourceCommit !== options.source || manifest.fileName !== `Aglit.Customer-${manifest.version}-mac-arm64.dmg`)
    throw new Error('Preview source or installer identity mismatch');
  const dmg = checkedFile(release, manifest.fileName);
  if (dmg.stat.size !== manifest.size) throw new Error('Preview installer size mismatch');
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(dmg.file)) hash.update(chunk);
  if (hash.digest('hex') !== manifest.sha256) throw new Error('Preview installer checksum mismatch');
  await packageCustomerMac({ app: options.app, source: options.source, version: manifest.version, 'verify-only': true });
  for (const file of [fs.realpathSync(options.app), dmg.file]) {
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', '-R',
      '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"', file], { stdio: 'ignore', timeout: 120000 });
  }
  execFileSync('/usr/bin/xcrun', ['stapler', 'validate', dmg.file], { stdio: 'ignore', timeout: 120000 });
  execFileSync('/usr/sbin/spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', dmg.file], { stdio: 'ignore', timeout: 120000 });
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
  const base = '/api/downloads/customer/mac';
  const assetBase = `${base}/versions/v${manifest.version}/assets/`;
  const metadata = { success: true, platform: 'mac', tagName: `v${manifest.version}`, assets: [
    { name: manifest.fileName, size: manifest.size, contentType: 'application/x-apple-diskimage' },
    { name: 'customer-installer.json', size: manifestBytes.length, contentType: 'application/json' },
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
    if (url.pathname === assetBase + 'customer-installer.json') return bytes(manifestBytes, 'application/json');
    if (url.pathname === assetBase + manifest.fileName) {
      const current = fs.lstatSync(dmg.file);
      if (!current.isFile() || current.isSymbolicLink() || current.ino !== dmg.stat.ino ||
          current.size !== dmg.stat.size || current.mtimeMs !== dmg.stat.mtimeMs) return deny(404);
      res.writeHead(200, { 'Content-Type': 'application/x-apple-diskimage', 'Content-Length': manifest.size,
        'Content-Disposition': `attachment; filename="${manifest.fileName}"` });
      const stream = fs.createReadStream(dmg.file, { flags: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW });
      stream.on('error', () => res.destroy()); res.on('close', () => stream.destroy()); stream.pipe(res); return;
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
    sourceCommit: manifest.sourceCommit, version: manifest.version, expiresAfterMinutes: 30 }));
}
if (require.main === module) preview(parseOptions(process.argv.slice(2))).catch(() => {
  console.error('Private customer download preview could not start. Check the reviewed inputs.'); process.exitCode = 1;
});
module.exports = { preview };
