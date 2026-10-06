'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { once } = require('node:events');
const { EventEmitter } = require('node:events');
const { bindHttpProxyLifecycle, bindUpgradeProxyLifecycle } = require('./local-proxy-lifecycle');

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
function deadline(promise) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Socket cleanup did not complete')), 2000);
    }),
  ]).finally(() => clearTimeout(timer));
}

test('disconnecting an HTTP streaming client closes its paused upstream', async t => {
  let resolveClosed;
  const closed = new Promise(resolve => {
    resolveClosed = resolve;
  });
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: first\n\n');
    const interval = setInterval(() => res.write('data: live\n\n'), 10);
    res.once('close', () => {
      clearInterval(interval);
      resolveClosed();
    });
  });
  const upstreamPort = await listen(upstream);
  const proxy = http.createServer((req, res) => {
    const outgoing = http.request({ host: '127.0.0.1', port: upstreamPort }, incoming =>
      incoming.pipe(res)
    );
    outgoing.on('error', () => res.destroy());
    bindHttpProxyLifecycle(req, res, outgoing);
    req.pipe(outgoing);
  });
  const port = await listen(proxy);
  t.after(() => {
    proxy.closeAllConnections();
    upstream.closeAllConnections();
    proxy.close();
    upstream.close();
  });
  const client = http.get({ host: '127.0.0.1', port });
  const [response] = await once(client, 'response');
  await once(response, 'data');
  response.destroy();
  await deadline(closed);
  assert.equal(response.destroyed, true);
});

test('normal HTTP response completion still delivers the complete body', async t => {
  const upstream = http.createServer((req, res) => res.end('complete response'));
  const upstreamPort = await listen(upstream);
  const proxy = http.createServer((req, res) => {
    const outgoing = http.request({ host: '127.0.0.1', port: upstreamPort }, incoming =>
      incoming.pipe(res)
    );
    outgoing.on('error', () => res.destroy());
    bindHttpProxyLifecycle(req, res, outgoing);
    req.pipe(outgoing);
  });
  const port = await listen(proxy);
  t.after(() => {
    proxy.closeAllConnections();
    upstream.closeAllConnections();
    proxy.close();
    upstream.close();
  });
  const [response] = await once(http.get({ host: '127.0.0.1', port }), 'response');
  let body = '';
  for await (const chunk of response) body += chunk;
  assert.equal(body, 'complete response');
});

test('finishing a buffered response preserves a socket already reused by another request', async t => {
  let secondResponse;
  let resolveSecond;
  const secondAccepted = new Promise(resolve => { resolveSecond = resolve; });
  const upstream = http.createServer((req, res) => {
    if (req.url === '/first') res.end('first');
    else { secondResponse = res; resolveSecond(); }
  });
  const port = await listen(upstream);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => {
    agent.destroy();
    upstream.closeAllConnections();
    upstream.close();
  });
  const downstream = new EventEmitter();
  downstream.destroyed = false;
  const first = http.get({ host: '127.0.0.1', port, path: '/first', agent });
  bindHttpProxyLifecycle(new EventEmitter(), downstream, first, { timeoutMs: 0 });
  const [incoming] = await once(first, 'response');
  for await (const chunk of incoming) { /* buffer as the module rewriter does */ }
  const second = http.get({ host: '127.0.0.1', port, path: '/second', agent });
  const result = once(second, 'response');
  result.catch(() => {});
  await deadline(secondAccepted);
  assert.equal(second.reusedSocket, true);
  downstream.emit('close');
  secondResponse.end('second');
  const [response] = await deadline(result);
  let body = '';
  for await (const chunk of response) body += chunk;
  assert.equal(body, 'second');
});

test('an upstream that accepts and never answers ends with 504', async t => {
  const upstream = http.createServer(() => {});
  const upstreamPort = await listen(upstream);
  const proxy = http.createServer((req, res) => {
    const outgoing = http.request({ host: '127.0.0.1', port: upstreamPort }, incoming =>
      incoming.pipe(res)
    );
    outgoing.on('error', () => {
      if (!res.headersSent) res.destroy();
    });
    bindHttpProxyLifecycle(req, res, outgoing, { timeoutMs: 200 });
    req.pipe(outgoing);
  });
  const port = await listen(proxy);
  t.after(() => {
    proxy.closeAllConnections();
    upstream.closeAllConnections();
    proxy.close();
    upstream.close();
  });
  const [response] = await once(http.get({ host: '127.0.0.1', port }), 'response');
  let body = '';
  for await (const chunk of response) body += chunk;
  assert.equal(response.statusCode, 504);
  assert.match(body, /timed out/);
});

test('aborting before upstream headers closes the pending upstream request', async t => {
  let resolveAccepted;
  let resolveClosed;
  const accepted = new Promise(resolve => {
    resolveAccepted = resolve;
  });
  const closed = new Promise(resolve => {
    resolveClosed = resolve;
  });
  const upstream = http.createServer((req, res) => {
    res.once('close', resolveClosed);
    resolveAccepted();
  });
  const upstreamPort = await listen(upstream);
  const proxy = http.createServer((req, res) => {
    const outgoing = http.request({ host: '127.0.0.1', port: upstreamPort }, incoming =>
      incoming.pipe(res)
    );
    outgoing.on('error', () => res.destroy());
    bindHttpProxyLifecycle(req, res, outgoing);
    req.pipe(outgoing);
  });
  const port = await listen(proxy);
  const client = http.get({ host: '127.0.0.1', port });
  client.on('error', () => {});
  t.after(() => {
    client.destroy();
    proxy.closeAllConnections();
    upstream.closeAllConnections();
    proxy.close();
    upstream.close();
  });
  await deadline(accepted);
  client.destroy();
  await deadline(closed);
});

test('closing an upgraded client closes the upstream even while it is paused', async t => {
  let peer;
  let resolveAccepted;
  const accepted = new Promise(resolve => {
    resolveAccepted = resolve;
  });
  const upstream = net.createServer(socket => {
    peer = socket;
    resolveAccepted();
  });
  const upstreamPort = await listen(upstream);
  const proxy = net.createServer(client => {
    const outgoing = net.connect(upstreamPort, '127.0.0.1', () =>
      client.pipe(outgoing).pipe(client)
    );
    bindUpgradeProxyLifecycle(client, outgoing);
  });
  const port = await listen(proxy);
  const client = net.connect(port, '127.0.0.1');
  t.after(() => {
    client.destroy();
    peer?.destroy();
    proxy.close();
    upstream.close();
  });
  await accepted;
  const peerClosed = once(peer, 'close');
  client.destroy();
  await deadline(peerClosed);
  assert.equal(peer.destroyed, true);
});

test('closing an upgraded upstream closes its downstream client', async t => {
  let peer;
  let resolveAccepted;
  const accepted = new Promise(resolve => {
    resolveAccepted = resolve;
  });
  const upstream = net.createServer(socket => {
    peer = socket;
    resolveAccepted();
  });
  const upstreamPort = await listen(upstream);
  const proxy = net.createServer(client => {
    const outgoing = net.connect(upstreamPort, '127.0.0.1', () =>
      client.pipe(outgoing).pipe(client)
    );
    bindUpgradeProxyLifecycle(client, outgoing);
  });
  const port = await listen(proxy);
  const client = net.connect(port, '127.0.0.1');
  t.after(() => {
    client.destroy();
    peer?.destroy();
    proxy.close();
    upstream.close();
  });
  await deadline(accepted);
  const clientClosed = once(client, 'close');
  peer.destroy();
  await deadline(clientClosed);
  assert.equal(client.destroyed, true);
});
