'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { once } = require('node:events');
const { createDeviceProxy } = require('./local-aglit-dev-device-proxy');

test('device ingress limits destinations and passes TLS bytes without termination', async () => {
  let upstreamConnections = 0;
  const upstream = net.createServer(socket => {
    upstreamConnections++;
    socket.pipe(socket);
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const proxy = createDeviceProxy({
    listenHost: '127.0.0.1',
    port: 18889,
    deviceAddress: '192.0.2.1',
    upstreamPort: upstream.address().port,
  });
  proxy.server.listen(0, '127.0.0.1');
  await once(proxy.server, 'listening');
  const port = proxy.server.address().port;
  const get = path =>
    new Promise((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port, path }, res => {
          let body = '';
          res.on('data', chunk => (body += chunk));
          res.on('end', () => resolve({ status: res.statusCode, body }));
        })
        .on('error', reject);
    });
  const connect = authority =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'CONNECT', path: authority });
      req.on('connect', (res, socket, head) => resolve({ res, socket, head }));
      req.on('error', reject);
      req.end();
    });
  try {
    const pac = await get('/aglit-local-dev.pac');
    assert.equal(pac.status, 200);
    assert.equal((await get('/aglit-local-dev.pac/')).status, 200);
    const route = new Function(`${pac.body}; return FindProxyForURL;`)();
    assert.equal(route('https://console.aglit.app/', 'console.aglit.app'), 'PROXY 127.0.0.1:18889');
    assert.equal(route('https://accounts.google.com/', 'accounts.google.com'), 'DIRECT');
    assert.equal((await get('/api/users/me')).status, 403);
    for (const authority of [
      'example.com:443',
      'accounts.google.com:443',
      'console.aglit.app:80',
      'console.aglit.app.evil:443',
      '127.0.0.1:8788',
    ]) {
      const { res, socket } = await connect(authority);
      assert.equal(res.statusCode, 403);
      socket.destroy();
    }
    assert.equal(upstreamConnections, 0);
    const { res, socket } = await connect('console.aglit.app:443');
    assert.equal(res.statusCode, 200);
    const payload = Buffer.from([0x16, 0x03, 0x01, 0x00, 0x04, 0x01, 0x02, 0x03, 0x04]);
    const received = once(socket, 'data');
    socket.write(payload);
    assert.deepEqual((await received)[0], payload);
    socket.destroy();
    assert.equal(upstreamConnections, 1);
  } finally {
    proxy.stop();
    upstream.close();
  }
});

test('USB OAuth opt-in tunnels only exact Google TLS destinations without terminating TLS', async () => {
  const destinations = [];
  const echo = net.createServer(socket => socket.pipe(socket));
  echo.listen(0, '127.0.0.1');
  await once(echo, 'listening');
  const proxy = createDeviceProxy({
    listenHost: '::1',
    deviceAddress: '::1',
    port: 18889,
    upstreamPort: 18788,
    googleOAuthDirect: true,
    connectUpstream: destination => {
      destinations.push(destination);
      return net.connect({ host: '127.0.0.1', port: echo.address().port });
    },
  });
  proxy.server.listen(0, '::1');
  await once(proxy.server, 'listening');
  const connect = authority => new Promise((resolve, reject) => {
    const request = http.request({
      host: '::1', port: proxy.server.address().port, method: 'CONNECT', path: authority,
    });
    request.once('connect', (response, socket) => resolve({ response, socket }));
    request.once('error', reject);
    request.end();
  });
  try {
    for (const authority of [
      'accounts.google.com:80', 'accounts.google.com.evil:443',
      'allen@aglit.ai:443', '127.0.0.1:443', 'example.com:443',
    ]) {
      const { response, socket } = await connect(authority);
      assert.equal(response.statusCode, 403);
      socket.destroy();
    }
    assert.equal(destinations.length, 0);
    for (const authority of ['console.aglit.app:443', 'accounts.google.com:443', 'oauth2.googleapis.com:443']) {
      const { response, socket } = await connect(authority);
      assert.equal(response.statusCode, 200);
      const tlsBytes = Buffer.from([0x16, 0x03, 0x03, 0, 2, 0x01, 0xff]);
      const received = once(socket, 'data');
      socket.write(tlsBytes);
      assert.deepEqual((await received)[0], tlsBytes);
      socket.destroy();
    }
    assert.deepEqual(destinations, [
      { host: '127.0.0.1', port: 18788 },
      { host: 'accounts.google.com', port: 443 },
      { host: 'oauth2.googleapis.com', port: 443 },
    ]);
  } finally {
    proxy.stop();
    echo.close();
  }
});

test('OAuth pass-through rejects non-USB or ambiguous configuration before opening connections', () => {
  const config = { listenHost: '127.0.0.1', deviceAddress: '127.0.0.1', port: 18889, upstreamPort: 18788 };
  assert.throws(() => createDeviceProxy({ ...config, googleOAuthDirect: true }), /IPv6 USB/);
  assert.throws(() => createDeviceProxy({ ...config, googleOAuthDirect: 'true' }), /IPv6 USB/);
});

test('IPv6 USB ingress rejects PAC settings that CFNetwork cannot parse', async () => {
  const observations = [];
  const proxy = createDeviceProxy({
    listenHost: '::1',
    deviceAddress: '::1',
    port: 18889,
    upstreamPort: 18788,
    observe: event => observations.push(event),
  });
  proxy.server.listen(0, '::1');
  await once(proxy.server, 'listening');
  try {
    const body = await new Promise((resolve, reject) => {
      http
        .get(
          { host: '::1', port: proxy.server.address().port, path: '/aglit-local-dev.pac/' },
          res => {
            let text = '';
            res.on('data', chunk => (text += chunk));
            res.on('end', () => resolve({ status: res.statusCode, text }));
          }
        )
        .on('error', reject);
    });
    assert.equal(body.status, 409);
    assert.match(body.text, /manual proxy settings/);
    assert.ok(!observations.some(event => event.event === 'pac'));
  } finally {
    proxy.stop();
  }
});

test('USB Metro opt-in forwards only the exact local origin and preserves requests', async () => {
  const received = [];
  const upstream = http.createServer((req, res) => {
    received.push({ method: req.method, url: req.url, host: req.headers.host });
    res.end('metro-bundle');
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const metroPort = upstream.address().port;
  const proxy = createDeviceProxy({ listenHost: '::1', deviceAddress: '::2', port: 18889, upstreamPort: 8788, metroPort });
  proxy.server.listen(0, '::1');
  await once(proxy.server, 'listening');
  const request = (path, method = 'GET') => new Promise((resolve, reject) => {
    const r = http.request({ host: '::1', port: proxy.server.address().port, path, method }, res => {
      let body = '';res.on('data', c => body += c); res.on('end', () => resolve({ status: res.statusCode, body }));
    });r.on('error', reject);r.end();
  });
  try {
    assert.deepEqual(await request(`http://[::1]:${metroPort}/index.bundle?platform=ios`), { status: 200, body: 'metro-bundle' });
    assert.equal((await request(`http://[::1]:${metroPort}/status`, 'HEAD')).status, 200);
    assert.equal((await request(`http://[::1]:${metroPort}/symbolicate`, 'POST')).status, 200);
    for (const url of [`http://127.0.0.1:${metroPort}/`, `http://[::2]:${metroPort}/`, `https://[::1]:${metroPort}/`, `http://user@[::1]:${metroPort}/`, 'http://example.com/']) assert.equal((await request(url)).status, 403);
    assert.equal((await request(`http://[::1]:${metroPort}/`, 'DELETE')).status, 403);
    assert.equal(received.length, 3);
    assert.deepEqual(received[0], { method: 'GET', url: '/index.bundle?platform=ios', host: `[::1]:${metroPort}` });
    assert.throws(() => createDeviceProxy({ listenHost: '127.0.0.1', deviceAddress: '127.0.0.2', port: 18889, upstreamPort: 8788, metroPort }), /IPv6 USB/);
  } finally { proxy.stop();upstream.close(); }
});
