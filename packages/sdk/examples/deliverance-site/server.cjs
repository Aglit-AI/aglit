const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const HOST = '127.0.0.1';
const PORT = 3447;
const authority = `${HOST}:${PORT}`;
const assets = new Map([
  ['/', { name: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { name: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/game.js', { name: 'dist/game.js', type: 'text/javascript; charset=utf-8' }],
].map(([route, asset]) => {
  const file = path.join(__dirname, asset.name);
  if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) {
    throw new Error('Prepare the Deliverance browser client before starting its server.');
  }
  const data = fs.readFileSync(file);
  if (!data.length) throw new Error('Deliverance site assets must not be empty.');
  return [route, { type: asset.type, data }];
}));

const server = http.createServer((request, response) => {
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
  if (request.socket.remoteAddress !== HOST || request.headers.host !== authority ||
      (request.headers.origin && request.headers.origin !== `http://${authority}`)) {
    response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Access denied');
    return;
  }
  if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Method not allowed');
    return;
  }
  const asset = assets.get(request.url);
  if (!asset) {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Not found');
    return;
  }
  response.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': asset.data.length });
  response.end(request.method === 'HEAD' ? undefined : asset.data);
});
server.headersTimeout = 5_000;
server.requestTimeout = 10_000;
server.maxHeadersCount = 32;
server.listen(PORT, HOST, () => console.log(`Deliverance site listening on loopback ${authority}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
