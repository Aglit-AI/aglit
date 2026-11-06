#!/usr/bin/env node
// Development-only: serve the shared console renderer inside Linux. API requests retain
// normal production authentication through the same fixed proxy as Vite dev.
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const root = fs.realpathSync(process.argv[2] || '/home/mobile/aglit-web/dist-app');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const allowedHosts = new Set(['127.0.0.1:18976', 'localhost:18976', '127.0.0.1:8000', 'localhost:8000']);
for (let slot = 1; slot < 32; slot++) {
  allowedHosts.add(`127.0.0.1:${18976 + slot}`);
  allowedHosts.add(`localhost:${18976 + slot}`);
}
http.createServer((req, res) => {
  if (!allowedHosts.has(req.headers.host)) { res.writeHead(403).end(); return; }
  if (req.url.startsWith('/__aglit-prod/') || req.url === '/__aglit-prod') {
    const headers = { ...req.headers, host: 'console.aglit.ai', 'x-aglit-local-prod-proxy': '1' };
    delete headers.connection; delete headers['proxy-authorization'];
    const upstream = https.request({ hostname: 'console.aglit.ai', port: 443, method: req.method, path: req.url.slice('/__aglit-prod'.length) || '/', headers }, reply => {
      const responseHeaders = { ...reply.headers };
      // Match Vite's local production proxy cookieDomainRewrite. Preserve all
      // Secure, HttpOnly and SameSite flags; never synthesize an auth session.
      if (responseHeaders['set-cookie']) responseHeaders['set-cookie'] = responseHeaders['set-cookie'].map(value => value.replace(/;\s*Domain=[^;]+/ig, ''));
      res.writeHead(reply.statusCode, responseHeaders); reply.pipe(res);
    });
    upstream.setTimeout(60000, () => upstream.destroy(new Error('Upstream timed out')));
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('Aglit API unavailable'); });
    req.on('aborted', () => upstream.destroy()); req.pipe(upstream); return;
  }
  if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405).end(); return; }
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
  catch { res.writeHead(400).end(); return; }
  let file = path.resolve(root, '.' + pathname);
  if (!file.startsWith(root + path.sep) && file !== root) { res.writeHead(403).end(); return; }
  try {
    if (!fs.statSync(file).isFile()) throw new Error('Not a file');
    file = fs.realpathSync(file);
    if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  } catch { file = path.join(root, 'index.html'); }
  const stream = fs.createReadStream(file);
  stream.on('error', () => { if (!res.headersSent) res.writeHead(404); res.end(); });
  stream.on('open', () => {
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    if (req.method === 'HEAD') { stream.destroy(); res.end(); } else stream.pipe(res);
  });
}).listen(8000, '0.0.0.0', () => console.log('Aglit frontend listening on guest port 8000'));
