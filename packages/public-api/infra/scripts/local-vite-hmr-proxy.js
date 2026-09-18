'use strict';

const { WebSocket, WebSocketServer } = require('ws');

const PREFIX = '/remote-access';
const MODULE_PATH =
  /^\/(?:src\/|shared\/|node_modules\/|@(?:vite(?:\/|\b)|react-refresh\b|vite-plugin-checker-runtime\b|fs\/|id\/))/;

function namespaceModulePath(value) {
  return typeof value === 'string' && MODULE_PATH.test(value) ? PREFIX + value : value;
}

function mapViteHmrMessage(raw, toBrowser) {
  let message;
  try {
    message = JSON.parse(raw.toString());
  } catch {
    return raw;
  }
  if (!message || typeof message !== 'object') return raw;
  if (toBrowser && message.type === 'update' && Array.isArray(message.updates)) {
    message.updates = message.updates.map(update => ({
      ...update,
      path: namespaceModulePath(update.path),
      acceptedPath: namespaceModulePath(update.acceptedPath),
    }));
  } else if (toBrowser && message.type === 'prune' && Array.isArray(message.paths)) {
    message.paths = message.paths.map(namespaceModulePath);
  } else if (
    !toBrowser &&
    message.type === 'custom' &&
    message.event === 'vite:invalidate' &&
    typeof message.data?.path === 'string' &&
    message.data.path.startsWith(PREFIX + '/')
  ) {
    message.data = { ...message.data, path: message.data.path.slice(PREFIX.length) };
  }
  return JSON.stringify(message);
}

// Vite must authenticate the original token/origin before we accept the browser
// connection. Only this desktop HMR channel is translated; runtime sockets and
// the web shell's HMR channel keep their existing transport.
function proxyNamespacedViteHmr(req, socket, head, target, forwardedHost) {
  const headers = { ...req.headers };
  for (const key of [
    'host',
    'connection',
    'upgrade',
    'sec-websocket-key',
    'sec-websocket-version',
    'sec-websocket-extensions',
    'sec-websocket-protocol',
  ]) {
    delete headers[key];
  }
  headers['x-forwarded-host'] = forwardedHost;
  headers['x-original-host'] = req.headers.host;
  const protocols = String(req.headers['sec-websocket-protocol'] || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  const upstream = new WebSocket(`ws://${target.host}:${target.port}${req.url}`, protocols, {
    headers,
    handshakeTimeout: 10000,
  });
  const server = new WebSocketServer({ noServer: true, clientTracking: false });
  let browser;
  const pending = [];
  const stop = () => {
    upstream.terminate();
    browser?.terminate();
    socket.destroy();
  };
  socket.once('error', stop);
  socket.once('close', () => upstream.terminate());
  upstream.on('error', stop);
  upstream.on('unexpected-response', (_request, response) => {
    response.resume();
    socket.end(
      `HTTP/1.1 ${response.statusCode || 502} WebSocket rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
    );
    upstream.terminate();
  });
  upstream.on('message', (data, binary) => {
    const mapped = binary ? data : mapViteHmrMessage(data, true);
    if (browser?.readyState === WebSocket.OPEN) browser.send(mapped, { binary });
    else pending.push([mapped, binary]);
  });
  upstream.on('close', () => {
    if (browser) browser.close();
    else socket.destroy();
  });
  upstream.once('open', () => {
    if (socket.destroyed) return upstream.terminate();
    server.handleUpgrade(req, socket, head, client => {
      browser = client;
      browser.on('error', stop);
      browser.on('close', () => upstream.close());
      browser.on('message', (data, binary) => {
        if (upstream.readyState === WebSocket.OPEN) {
          upstream.send(binary ? data : mapViteHmrMessage(data, false), { binary });
        }
      });
      for (const [data, binary] of pending.splice(0)) browser.send(data, { binary });
    });
  });
}

module.exports = { mapViteHmrMessage, proxyNamespacedViteHmr };
