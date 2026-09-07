const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { once } = require('node:events');
const { proxyHttpRequest, proxyUpgrade, trackConnections } = require('./iphone-bridge-reliability');
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

test(
  'disconnect and proxy shutdown release both sides of a live HMR upgrade',
  { timeout: 5000 },
  async t => {
    const upstreamSockets = new Set();
    const upstream = http.createServer();
    upstream.on('connection', socket => {
      upstreamSockets.add(socket);
      socket.on('close', () => upstreamSockets.delete(socket));
    });
    upstream.on('upgrade', (_req, socket) => {
      socket.resume();
      socket.on('end', () => socket.destroy());
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'
      );
    });
    await listen(upstream);
    const proxy = http.createServer((req, res) =>
      proxyHttpRequest(req, res, '127.0.0.1', upstream.address().port)
    );
    const disconnect = trackConnections(proxy);
    proxy.on('upgrade', (req, socket, head) =>
      proxyUpgrade(req, socket, head, '127.0.0.1', upstream.address().port)
    );
    await listen(proxy);
    t.after(() => {
      disconnect();
      for (const s of upstreamSockets) s.destroy();
      proxy.close();
      upstream.close();
    });
    for (const stop of [false, true]) {
      const client = net.connect(proxy.address().port, '127.0.0.1');
      t.after(() => client.destroy());
      await once(client, 'connect');
      client.write(
        'GET /hot HTTP/1.1\r\nHost: phone:8081\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'
      );
      assert.match(String((await once(client, 'data'))[0]), /101 Switching/);
      const upstreamClosed = once([...upstreamSockets][0], 'close');
      if (stop) {
        const stopped = new Promise(resolve => proxy.close(resolve));
        disconnect();
        await stopped;
      } else client.destroy();
      await upstreamClosed;
      assert.equal(upstreamSockets.size, 0);
    }
  }
);
