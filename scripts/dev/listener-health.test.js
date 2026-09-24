'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const {
  probeListener,
  noteWorkerProbe,
  decideOwnerRecycle,
  healthPathForSharedService,
  HEALTHY,
  WEDGED,
  DOWN,
} = require('./listener-health');

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

test('an answering listener is healthy even when the status is an error', async t => {
  const server = http.createServer((_req, res) => {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end('{"status":"error"}');
  });
  const port = await listen(server);
  t.after(() => server.close());
  const result = await probeListener({ port, path: '/health', timeoutMs: 1000 });
  assert.equal(result.state, HEALTHY);
  assert.equal(result.statusCode, 500);
});

test('a listener that accepts and never answers is wedged', async t => {
  const server = http.createServer(() => {});
  const port = await listen(server);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const result = await probeListener({ port, path: '/health', timeoutMs: 200 });
  assert.equal(result.state, WEDGED);
  assert.equal(result.statusCode, 0);
});

test('a closed port is down', async () => {
  const result = await probeListener({ port: 1, path: '/health', timeoutMs: 400 });
  assert.equal(result.state, DOWN);
});

test('a young or briefly stalled worker is kept, and a repeated stall is recycled', () => {
  const spawnedAt = 1_000;
  const young = noteWorkerProbe(
    { spawnedAt, consecutiveFailures: 5 },
    { state: WEDGED },
    spawnedAt + 1_000,
    { minAgeMs: 90_000, failuresRequired: 2 }
  );
  assert.equal(young.recycle, false);

  const first = noteWorkerProbe(
    { spawnedAt, consecutiveFailures: 0 },
    { state: WEDGED },
    spawnedAt + 90_000,
    { minAgeMs: 90_000, failuresRequired: 2 }
  );
  assert.equal(first.recycle, false);
  assert.equal(first.consecutiveFailures, 1);

  const second = noteWorkerProbe(
    { spawnedAt, consecutiveFailures: first.consecutiveFailures },
    { state: WEDGED },
    spawnedAt + 110_000,
    { minAgeMs: 90_000, failuresRequired: 2 }
  );
  assert.equal(second.recycle, true);

  const recovered = noteWorkerProbe(
    { spawnedAt, consecutiveFailures: 4 },
    { state: HEALTHY },
    spawnedAt + 200_000
  );
  assert.deepEqual(recovered, { consecutiveFailures: 0, recycle: false });

  const exited = noteWorkerProbe(
    { spawnedAt, consecutiveFailures: 4 },
    { state: DOWN },
    spawnedAt + 200_000
  );
  assert.equal(exited.recycle, false);
});

test('only an old, identified owner is recycled after repeated wedges', () => {
  const startedAt = '2026-09-24T21:00:00.000Z';
  const now = Date.parse(startedAt) + 180_000;
  assert.equal(
    decideOwnerRecycle({
      startedAt,
      now,
      wedgeStrikes: 3,
      pidAlive: true,
      commandOk: true,
    }),
    true
  );
  assert.equal(
    decideOwnerRecycle({
      startedAt,
      now: Date.parse(startedAt) + 10_000,
      wedgeStrikes: 3,
      pidAlive: true,
      commandOk: true,
    }),
    false
  );
  assert.equal(
    decideOwnerRecycle({
      startedAt,
      now,
      wedgeStrikes: 3,
      pidAlive: true,
      commandOk: false,
    }),
    false
  );
  assert.equal(
    decideOwnerRecycle({
      startedAt,
      now,
      wedgeStrikes: 1,
      pidAlive: false,
      commandOk: true,
    }),
    false
  );
});

test('concurrent agents share the public API health check and leave other ports alone', () => {
  assert.equal(healthPathForSharedService({ label: 'public-api', port: 8787 }), '/health');
  assert.equal(healthPathForSharedService({ label: 'desktop-vite', port: 5174 }), '');
  assert.equal(
    healthPathForSharedService({
      label: 'public-api',
      port: 8787,
      env: { AGLIT_DEV_SERVICE_HEALTH_PATH: '' },
    }),
    ''
  );
});
