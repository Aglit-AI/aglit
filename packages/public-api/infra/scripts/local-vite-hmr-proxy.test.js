'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const test = require('node:test');
const { WebSocket, WebSocketServer } = require('ws');
const { mapViteHmrMessage, proxyNamespacedViteHmr } = require('./local-vite-hmr-proxy');

const map = (message, toBrowser = true) =>
  JSON.parse(mapViteHmrMessage(JSON.stringify(message), toBrowser));

test('matches rewritten module IDs for updates and pruning, including virtual modules', () => {
  assert.deepEqual(
    map({
      type: 'update',
      updates: [
        {
          type: 'js-update',
          path: '/src/App.tsx',
          acceptedPath: '/@id/virtual:example',
          timestamp: 123,
        },
      ],
    }),
    {
      type: 'update',
      updates: [
        {
          type: 'js-update',
          path: '/remote-access/src/App.tsx',
          acceptedPath: '/remote-access/@id/virtual:example',
          timestamp: 123,
        },
      ],
    }
  );
  assert.deepEqual(
    map({ type: 'prune', paths: ['/src/App.tsx', '/remote-access/src/already.ts', '/api/example'] })
      .paths,
    ['/remote-access/src/App.tsx', '/remote-access/src/already.ts', '/api/example']
  );
  assert.deepEqual(
    map(
      {
        type: 'custom',
        event: 'vite:invalidate',
        data: { path: '/remote-access/src/App.tsx', message: 'export changed' },
      },
      false
    ),
    {
      type: 'custom',
      event: 'vite:invalidate',
      data: { path: '/src/App.tsx', message: 'export changed' },
    }
  );
  const custom = { type: 'custom', event: 'other', data: { path: '/src/App.tsx' } };
  assert.deepEqual(map(custom), custom);
  assert.equal(mapViteHmrMessage('not JSON', true), 'not JSON');
  assert.equal(mapViteHmrMessage('null', false), 'null');
});

async function fixture(t) {
  const upstream = http.createServer();
  const wss = new WebSocketServer({ noServer: true });
  upstream.on('upgrade', (req, socket, head) => {
    if (
      req.url !== '/__vite_hmr_desktop?token=test-token' ||
      req.headers.origin !== 'https://console.aglit.app'
    ) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, client => wss.emit('connection', client));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const proxy = http.createServer();
  proxy.on('upgrade', (req, socket, head) =>
    proxyNamespacedViteHmr(
      req,
      socket,
      head,
      { host: '127.0.0.1', port: upstream.address().port },
      'console.aglit.app'
    )
  );
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  t.after(async () => {
    for (const client of wss.clients) client.terminate();
    await Promise.all([
      new Promise(resolve => proxy.close(resolve)),
      new Promise(resolve => upstream.close(resolve)),
    ]);
    wss.close();
  });
  return { wss, url: `ws://127.0.0.1:${proxy.address().port}/__vite_hmr_desktop` };
}

test(
  'real socket preserves authentication and translates both directions and binary frames',
  { timeout: 5000 },
  async t => {
    const { wss, url } = await fixture(t);
    const upstreamConnected = once(wss, 'connection');
    const browser = new WebSocket(`${url}?token=test-token`, 'vite-hmr', {
      origin: 'https://console.aglit.app',
    });
    t.after(() => browser.terminate());
    const opened = once(browser, 'open');
    const [upstream] = await upstreamConnected;
    const connected = once(browser, 'message');
    upstream.send(JSON.stringify({ type: 'connected' }));
    await opened;
    assert.equal(JSON.parse((await connected)[0]).type, 'connected');
    const update = once(browser, 'message');
    upstream.send(
      JSON.stringify({
        type: 'update',
        updates: [{ path: '/src/App.tsx', acceptedPath: '/src/App.tsx' }],
      })
    );
    assert.equal(
      JSON.parse((await update)[0]).updates[0].acceptedPath,
      '/remote-access/src/App.tsx'
    );
    const invalidation = once(upstream, 'message');
    browser.send(
      JSON.stringify({
        type: 'custom',
        event: 'vite:invalidate',
        data: { path: '/remote-access/src/App.tsx' },
      })
    );
    assert.equal(JSON.parse((await invalidation)[0]).data.path, '/src/App.tsx');
    const binary = once(browser, 'message');
    upstream.send(Buffer.from([0, 255, 1]));
    const [data, isBinary] = await binary;
    assert.equal(isBinary, true);
    assert.deepEqual(data, Buffer.from([0, 255, 1]));
    browser.close();
    await once(browser, 'close');
  }
);

test('rejects invalid token before accepting the browser socket', { timeout: 5000 }, async t => {
  const { url } = await fixture(t);
  const browser = new WebSocket(`${url}?token=wrong`, 'vite-hmr', {
    origin: 'https://console.aglit.app',
  });
  t.after(() => browser.terminate());
  let opened = false;
  browser.on('open', () => {
    opened = true;
  });
  const [error] = await once(browser, 'error');
  assert.match(error.message, /401/);
  assert.equal(opened, false);
});
