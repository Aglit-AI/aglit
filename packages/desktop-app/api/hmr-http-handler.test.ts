import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { installHotSwappableHttpHandler } from './hmr-http-handler';

test('serves the replacement graph on the same listener without retaining old handlers', async () => {
  let oldRequests = 0;
  const server = createServer((_request, response) => {
    oldRequests += 1;
    response.end('old history');
  });
  const replace = installHotSwappableHttpHandler(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const url = `http://127.0.0.1:${address.port}`;
    assert.equal(await (await fetch(url)).text(), 'old history');
    replace((_request, response) => {
      // The complete replacement handler still owns request authorization.
      response.statusCode = 401;
      response.end('unauthorized');
    });
    const denied = await fetch(url);
    assert.equal(denied.status, 401);
    assert.equal(await denied.text(), 'unauthorized');
    replace((_request, response) => response.end('current history'));
    assert.equal(await (await fetch(url)).text(), 'current history');
    assert.equal(oldRequests, 1);
    assert.equal(server.listenerCount('request'), 1);
    assert.deepEqual(server.address(), address);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('refuses to replace unowned request listeners', () => {
  const server = createServer();
  const first = () => undefined;
  const second = () => undefined;
  server.on('request', first);
  server.on('request', second);
  assert.throws(() => installHotSwappableHttpHandler(server), /owned HTTP application/);
  assert.deepEqual(server.listeners('request'), [first, second]);
});
