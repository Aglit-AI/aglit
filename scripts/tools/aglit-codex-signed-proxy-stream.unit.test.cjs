const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { generateKeyPairSync, createHash, verify } = require('node:crypto');
const { createStreamTrace, handleRequest, createConcurrencyGate } = require('./aglit-codex-signed-proxy.js');

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const dispatchId = '12345678-1234-4234-8234-123456789abc';
const nativeSessionId = '87654321-4321-4321-8321-cba987654321';
const fixtureBody = '{"model":"fixture","input":"SECRET_PAYLOAD","store":false}';

async function fixture(t, scenario, traceWriter) {
  const logs = [];
  let signatureValid = false;
  let nonce;
  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    nonce = req.headers['x-aglit-request-nonce'];
    const canonical = [`method=${req.method}`, `path=${req.headers['x-aglit-signed-path']}`,
      `timestamp=${req.headers['x-aglit-request-timestamp']}`, `nonce=${nonce}`,
      'deviceId=fixture-device', `bodySha256=${createHash('sha256').update(body).digest('hex')}`].join('\n');
    signatureValid = verify('RSA-SHA256', Buffer.from(canonical), publicKey,
      Buffer.from(req.headers['x-aglit-request-signature'], 'base64url'));
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-aglit-dispatch-id': dispatchId,
      'cf-ray': 'a469f59b4bf715fb-SJC', 'x-secret': 'SECRET_HEADER' });
    res.write('data: SECRET_RESPONSE\n\n');
    if (scenario === 'complete') res.end('data: [DONE]\n\n');
    if (scenario === 'upstream-close') setTimeout(() => res.destroy(), 10);
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const gate = createConcurrencyGate(2, 2);
  const config = { authMode: 'managed-device', deviceId: 'fixture-device', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    targetBaseUrl: `http://127.0.0.1:${upstream.address().port}`, upstreamIdleTimeoutMs: scenario === 'idle' ? 35 : 1000 };
  const proxy = http.createServer((req, res) => {
    handleRequest(req, res, config, { gate, traceWriter: traceWriter || (line => logs.push(JSON.parse(line))) })
      .catch(error => res.destroy(error));
  });
  proxy.listen(0, '127.0.0.1'); await once(proxy, 'listening');
  t.after(async () => {
    proxy.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise(resolve => proxy.close(resolve)), new Promise(resolve => upstream.close(resolve))]);
  });
  const received = await new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: proxy.address().port,
      path: '/backend-api/codex/responses', method: 'POST', headers: {
        session_id: nativeSessionId, authorization: 'Bearer SECRET_AUTH', 'x-secret': 'SECRET_HEADER',
      } }, res => {
      const chunks = [];
      res.on('data', chunk => {
        chunks.push(chunk);
        if (scenario === 'client-close') res.destroy();
      });
      const finish = () => resolve(Buffer.concat(chunks).toString());
      res.on('end', finish); res.on('close', finish); res.on('error', () => {});
    });
    req.on('error', reject); req.end(fixtureBody);
  });
  // Wait for the original handler's finally/admission release, bounded to 1s.
  for (let i = 0; i < 100 && gate.stats().active; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(gate.stats().active, 0);
  assert.equal(signatureValid, true, 'existing managed-device signature must verify');
  return { logs, received, nonce };
}

for (const [scenario, outcome] of [['complete', 'completed'], ['upstream-close', 'upstream_stream_error'],
  ['client-close', 'client_response_closed'], ['idle', 'upstream_idle_timeout']]) {
  test(`HTTP1 ${scenario} has one correlated terminal outcome`, { timeout: 3000 }, async t => {
    const { logs, received, nonce } = await fixture(t, scenario);
    const started = logs.filter(x => x.event === 'signed_proxy_request_started');
    const ended = logs.filter(x => x.event === 'signed_proxy_stream_ended');
    assert.equal(started.length, 1); assert.equal(ended.length, 1);
    assert.equal(ended[0].outcome, outcome);
    assert.equal(ended[0].requestNonce, nonce);
    assert.equal(ended[0].traceId, started[0].traceId);
    assert.equal(ended[0].nativeSessionId, nativeSessionId);
    assert.equal(ended[0].dispatchId, dispatchId);
    assert.equal(ended[0].cfRay, 'a469f59b4bf715fb-SJC');
    assert.equal(ended[0].requestBodyBytes, Buffer.byteLength(fixtureBody));
    assert.equal(ended[0].responseEncoding, 'identity');
    assert.ok(ended[0].responseBodyBytes > 0);
    assert.ok(!JSON.stringify(logs).includes('SECRET_'), 'no payloads, credentials, or arbitrary headers logged');
    if (scenario === 'complete') assert.equal(received, 'data: SECRET_RESPONSE\n\ndata: [DONE]\n\n');
  });
}

test('diagnostic writer failure cannot fail a healthy signed response', { timeout: 3000 }, async t => {
  const { received } = await fixture(t, 'complete', () => { throw new Error('logger unavailable'); });
  assert.ok(received.endsWith('data: [DONE]\n\n'));
});

test('HTTP2 trace preserves per-attempt nonce and only one terminal outcome, excluding arbitrary error text', () => {
  const events = [];
  const trace = createStreamTrace({ method: 'POST', url: '/v1/responses?SECRET_QUERY', headers: {
    session_id: 'SECRET_AUTH', 'x-codex-turn-id': nativeSessionId,
  } }, 'h2', line => events.push(JSON.parse(line)));
  trace.request({ 'x-aglit-request-nonce': nativeSessionId }, 120);
  trace.request({ 'x-aglit-request-nonce': dispatchId }, 500);
  trace.response(200, name => ({ 'content-encoding': 'SECRET_ENCODING', 'content-length': '999',
    'cf-ray': 'SECRET_RAY', 'x-aglit-dispatch-id': 'SECRET_DISPATCH' })[name]);
  trace.chunk(8);
  trace.finish(Object.assign(new Error('SECRET_MESSAGE'), { cause: { code: 'ECONNRESET' } }));
  trace.finish();
  assert.equal(events.length, 3);
  assert.equal(events[0].traceId, events[2].traceId);
  assert.equal(events[2].requestNonce, dispatchId);
  assert.equal(events[2].errorCode, 'ECONNRESET');
  assert.equal(events[2].responseEncoding, 'other');
  assert.equal(events[2].responseContentLength, 999);
  assert.equal(events[2].responseBodyBytes, 8);
  assert.equal(events[2].nativeTurnId, nativeSessionId);
  assert.equal(events[2].nativeSessionId, null);
  assert.ok(!JSON.stringify(events).includes('SECRET_'));
});