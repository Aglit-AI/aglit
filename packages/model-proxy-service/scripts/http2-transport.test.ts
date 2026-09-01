import assert from 'node:assert/strict';
import http from 'node:http';
import http2 from 'node:http2';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

import {
  createModelProxyHttp2Server,
  MODEL_PROXY_HTTP2_MAX_SESSION_MEMORY_MB,
} from '../src/server';

test('does not impose Node HTTP/2 default session-memory ceiling on model streams', () => {
  const allowedBytes = MODEL_PROXY_HTTP2_MAX_SESSION_MEMORY_MB * 1_000_000;
  assert.ok(allowedBytes <= Number.MAX_SAFE_INTEGER);
  assert.ok(Number.MAX_SAFE_INTEGER - allowedBytes < 1_000_000);
});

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

test('cancels the upstream response when an HTTP/2 client disconnects', async () => {
  let resolveUpstreamClosed!: () => void;
  const upstreamClosed = new Promise<void>(resolve => {
    resolveUpstreamClosed = resolve;
  });
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.once('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"type":"response.created"}\n\n');
      res.once('close', resolveUpstreamClosed);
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
    const firstChunk = new Promise<void>((resolve, reject) => {
      request.once('data', () => resolve());
      request.once('error', reject);
    });
    request.end('{"model":"test"}');
    await firstChunk;
    request.close(http2.constants.NGHTTP2_CANCEL);
    await Promise.race([
      upstreamClosed,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('upstream response was not cancelled')), 2_000)
      ),
    ]);
  } finally {
    client.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});

test('returns a structured 502 when the upstream body fails before its first byte', async () => {
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.once('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      setTimeout(() => res.destroy(new Error('simulated upstream disconnect')), 25);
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
    let status = 0;
    const chunks: Buffer[] = [];
    request.once('response', headers => {
      status = Number(headers[':status']);
    });
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.end('{"model":"test"}');
    await new Promise<void>((resolve, reject) => {
      request.once('end', resolve);
      request.once('error', reject);
    });
    assert.equal(status, 502);
    assert.match(Buffer.concat(chunks).toString('utf8'), /disconnected before delivering data/);

    const healthRequest = client.request({ ':path': '/health' });
    const healthChunks: Buffer[] = [];
    healthRequest.on('data', chunk => healthChunks.push(Buffer.from(chunk)));
    healthRequest.end();
    await new Promise<void>((resolve, reject) => {
      healthRequest.once('end', resolve);
      healthRequest.once('error', reject);
    });
    assert.equal(JSON.parse(Buffer.concat(healthChunks).toString('utf8')).ok, true);
  } finally {
    client.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});

test('drops stale compressed content lengths when forwarding decompressed SSE over HTTP/2', async () => {
  const responseBody = 'data: {"type":"response.completed"}\n\n';
  const compressedBody = gzipSync(responseBody);
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.once('end', () => {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'content-encoding': 'gzip',
        'content-length': String(compressedBody.length),
      });
      res.end(compressedBody);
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
    let status = 0;
    let contentLength: string | undefined;
    const chunks: Buffer[] = [];
    request.once('response', headers => {
      status = Number(headers[':status']);
      contentLength = headers['content-length'] as string | undefined;
    });
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.end('{"model":"test"}');
    await new Promise<void>((resolve, reject) => {
      request.once('end', resolve);
      request.once('error', reject);
    });
    assert.equal(status, 200);
    assert.equal(contentLength, undefined);
    assert.equal(Buffer.concat(chunks).toString('utf8'), responseBody);
  } finally {
    client.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
});
