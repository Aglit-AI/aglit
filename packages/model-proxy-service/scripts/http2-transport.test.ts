import assert from 'node:assert/strict';
import http2 from 'node:http2';
import test from 'node:test';

import { createModelProxyHttp2Server } from '../src/server';

test('serves health over direct cleartext HTTP/2', async () => {
  const server = createModelProxyHttp2Server({
    host: '127.0.0.1',
    port: 0,
    backend: 'codex',
    allowUnsignedRequests: true,
    upstreamBaseUrl: null,
    upstreamAuthorization: null,
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const client = http2.connect(`http://127.0.0.1:${address.port}`);

  try {
    const request = client.request({ ':path': '/health' });
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.end();
    await new Promise<void>((resolve, reject) => {
      request.once('end', resolve);
      request.once('error', reject);
    });
    const health = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { ok?: boolean };
    assert.equal(health.ok, true);
  } finally {
    client.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
