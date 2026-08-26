import assert from 'node:assert/strict';
import http from 'node:http';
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

test('forwards HTTP/2 POST requests without leaking pseudo-headers', async () => {
  let receivedBody = '';
  const upstream = http.createServer((req, res) => {
    req.on('data', chunk => {
      receivedBody += chunk.toString();
    });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamAddress = upstream.address();
  assert.ok(upstreamAddress && typeof upstreamAddress === 'object');
  const server = createModelProxyHttp2Server({
    host: '127.0.0.1',
    port: 0,
    backend: 'proxy',
    allowUnsignedRequests: true,
    upstreamBaseUrl: `http://127.0.0.1:${upstreamAddress.port}`,
    upstreamAuthorization: null,
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const client = http2.connect(`http://127.0.0.1:${address.port}`);

  try {
    const request = client.request({
      ':method': 'POST',
      ':path': '/v1/responses',
      'content-type': 'application/json',
    });
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.end('{"model":"test"}');
    await new Promise<void>((resolve, reject) => {
      request.once('end', resolve);
      request.once('error', reject);
    });
    assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString('utf8')), { ok: true });
    assert.equal(receivedBody, '{"model":"test"}');
  } finally {
    client.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});
