#!/usr/bin/env node

const http = require('http');
const fs = require('fs');
const path = require('path');

const packageRoot = __dirname;

function contentTypeFor(filePath) {
  switch (path.extname(filePath).toLowerCase()) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
      return 'application/javascript; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    default:
      return 'text/plain; charset=utf-8';
  }
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  response.end(JSON.stringify(payload, null, 2));
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url || '/', 'http://127.0.0.1');

  if (url.pathname === '/health') {
    sendJson(response, 200, { ok: true });
    return;
  }

  if (url.pathname === '/probe.json') {
    sendJson(response, 200, {
      ok: true,
      url: url.toString(),
      searchParams: Object.fromEntries(url.searchParams.entries()),
      observedAt: new Date().toISOString(),
    });
    return;
  }

  let filePath = null;
  switch (url.pathname) {
    case '/':
    case '/driver-page.html':
      filePath = path.join(packageRoot, 'driver-page.html');
      break;
    case '/driver-page.js':
      filePath = path.join(packageRoot, 'driver-page.js');
      break;
    case '/controlled-page.html':
      filePath = path.join(packageRoot, 'driver-page.html');
      break;
    default:
      sendJson(response, 404, { ok: false, error: `Unknown path: ${url.pathname}` });
      return;
  }

  try {
    const content = fs.readFileSync(filePath);
    response.writeHead(200, {
      'Content-Type': contentTypeFor(filePath),
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    });
    response.end(content);
  } catch (error) {
    sendJson(response, 500, { ok: false, error: error.message || String(error) });
  }
});

const requestedPort = Number.parseInt(process.env.PORT || '', 10);
const port = Number.isFinite(requestedPort) && requestedPort > 0 ? requestedPort : 0;

server.listen(port, '127.0.0.1', () => {
  const address = server.address();
  if (!address || typeof address === 'string') {
    console.error('Failed to resolve listening address');
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, port: address.port }));
});
