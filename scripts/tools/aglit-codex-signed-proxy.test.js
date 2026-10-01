const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const http2 = require('node:http2');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const { spawn } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');
const { gzipSync } = require('node:zlib');
const forge = require('node-forge');
const { safeTransportCauseCode } = require('./aglit-codex-signed-proxy');

const responsesCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-codex-signed-proxy-test-'));
process.env.AGLIT_CODEX_SIGNED_PROXY_RESPONSES_CACHE_DIR = responsesCacheDir;
test.after(() => fs.rmSync(responsesCacheDir, { recursive: true, force: true }));

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const close = server => new Promise(resolve => server.close(resolve));

test('transport diagnostics expose only recognized cause codes', () => {
  assert.equal(safeTransportCauseCode({ cause: { code: 'ECONNRESET', message: 'secret' } }), 'ECONNRESET');
  assert.equal(safeTransportCauseCode({ cause: { code: 'CUSTOM_SECRET', message: 'secret' } }), null);
  assert.equal(safeTransportCauseCode(null), null);
});

test('preflight forwards signed requests and preserves upstream authentication failures', async () => {
  let status = 401;
  const received = [];
  const upstream = http.createServer((req, res) => {
    received.push({ path: req.url, signature: req.headers['x-aglit-request-signature'] });
    req.resume();
    if (status === 200) {
      const body = gzipSync(JSON.stringify({ ready: true }));
      res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': body.length });
      res.end(body);
      return;
    }
    res.writeHead(status, status === 204 ? { 'x-aglit-model-gateway-preflight': 'ready' } : {});
    res.end(status === 204 ? undefined : 'Authentication denied');
  });
  await listen(upstream);
  const proxyPort = await getFreePort();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyPath = path.join(responsesCacheDir, 'preflight-test-key.pem');
  fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      TMPDIR: responsesCacheDir,
      AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'managed-device',
      AGLIT_MANAGED_DEVICE_PRIVATE_KEY_PATH: keyPath,
      AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID: 'preflight-test-device',
      AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2: '0',
      AGLIT_CODEX_SIGNED_PROXY_HTTP2_CONNECT_HOST: '127.0.0.1',
      AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
      MODEL_WORKER_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise(resolve => proxy.once('exit', resolve));
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Proxy startup timed out')), 5000);
      proxy.once('error', error => { clearTimeout(timeout); reject(error); });
      proxy.once('exit', code => { clearTimeout(timeout); reject(new Error(`Proxy exited: ${code}`)); });
      proxy.stdout.on('data', data => {
        if (data.toString().includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
    });
    const health = await (await fetch(`http://127.0.0.1:${proxyPort}/health`)).json();
    assert.equal(health.authenticatedPreflightVersion, 1);
    assert.equal(health.loadedSourceSha256, createHash('sha256')
      .update(fs.readFileSync('scripts/tools/aglit-codex-signed-proxy.js')).digest('hex'));
    assert.equal(health.authMode, 'managed-device');
    assert.equal(health.deviceId, 'preflight-test-device');
    for (status of [401, 403, 204, 200]) {
      const response = await fetch(`http://127.0.0.1:${proxyPort}/v1/preflight`, {
        method: 'POST', body: '{}',
      });
      assert.equal(response.status, status);
      assert.equal(response.headers.get('x-aglit-model-gateway-preflight'), status === 204 ? 'ready' : null);
      if (status === 200) {
        assert.equal(response.headers.get('content-encoding'), 'gzip');
        assert.deepEqual(await response.json(), { ready: true });
      } else {
        await response.text();
      }
    }
    assert.equal(received.length, 4);
    assert.ok(received.every(request => request.path === '/v1/preflight' && request.signature));
  } finally {
    proxy.kill('SIGTERM');
    await exited;
    await close(upstream);
  }
});

test('managed HTTPS uses a fresh trusted connection to the signed origin by default', async () => {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = keys.publicKey;
  certificate.serialNumber = '01';
  certificate.validity.notBefore = new Date(Date.now() - 60_000);
  certificate.validity.notAfter = new Date(Date.now() + 60_000);
  certificate.setSubject([{ name: 'commonName', value: '127.0.0.1' }]);
  certificate.setIssuer(certificate.subject.attributes);
  certificate.setExtensions([
    { name: 'basicConstraints', cA: true },
    { name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] },
  ]);
  certificate.sign(keys.privateKey, forge.md.sha256.create());
  const certificatePem = forge.pki.certificateToPem(certificate);
  const certificatePath = path.join(responsesCacheDir, 'managed-https-cert.pem');
  fs.writeFileSync(certificatePath, certificatePem);
  const sockets = new Set();
  const requests = [];
  const upstream = https.createServer({
    cert: certificatePem,
    key: forge.pki.privateKeyToPem(keys.privateKey),
  }, (request, response) => {
    sockets.add(request.socket);
    requests.push({
      host: request.headers.host,
      signature: request.headers['x-aglit-request-signature'],
      servername: request.socket.servername,
    });
    request.resume();
    const body = gzipSync(JSON.stringify({ ready: true }));
    response.writeHead(200, { 'content-encoding': 'gzip', 'content-length': body.length });
    response.end(body);
  });
  await listen(upstream);
  const proxyPort = await getFreePort();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyPath = path.join(responsesCacheDir, 'managed-https-key.pem');
  fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'managed-device',
      AGLIT_MANAGED_DEVICE_PRIVATE_KEY_PATH: keyPath,
      AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID: 'managed-https-test-device',
      AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
      MODEL_WORKER_BASE_URL: `https://127.0.0.1:${upstream.address().port}`,
      NODE_EXTRA_CA_CERTS: certificatePath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise(resolve => proxy.once('exit', resolve));
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Proxy startup timed out')), 5_000);
      proxy.once('error', error => { clearTimeout(timeout); reject(error); });
      proxy.once('exit', code => { clearTimeout(timeout); reject(new Error(`Proxy exited: ${code}`)); });
      proxy.stdout.on('data', data => {
        if (data.toString().includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
    });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await fetch(`http://127.0.0.1:${proxyPort}/v1/models`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-encoding'), 'gzip');
      assert.deepEqual(await response.json(), { ready: true });
    }
    assert.equal(sockets.size, 2);
    assert.ok(requests.every(request =>
      request.host === `127.0.0.1:${upstream.address().port}` &&
      request.servername === '127.0.0.1' && request.signature
    ));
  } finally {
    proxy.kill('SIGTERM');
    await exited;
    await close(upstream);
  }
});

async function getFreePort() {
  const server = http.createServer();
  await listen(server);
  const address = server.address();
  await close(server);
  return address.port;
}

test('installer and signer share the inference idle timeout', () => {
  const installer = fs.readFileSync(
    path.join(process.cwd(), 'scripts/install/install-codex-proxy-wrapper.sh'),
    'utf8'
  );

  assert.match(installer, /AGLIT_CODEX_SIGNED_PROXY_UPSTREAM_IDLE_TIMEOUT_MS:-300000/);
  assert.match(
    fs.readFileSync(path.join(process.cwd(), 'scripts/tools/aglit-codex-signed-proxy.js'), 'utf8'),
    /DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS = 300_000/
  );
});

test('installer preserves the stable Tailnet route and HTTP/2 setting', () => {
  const installer = fs.readFileSync(
    path.join(process.cwd(), 'scripts/install/install-codex-proxy-wrapper.sh'),
    'utf8'
  );

  assert.match(installer, /AGLIT_CODEX_MODEL_WORKER_BASE_URL/);
  assert.match(installer, /https:\/\/mike\.tailnet\.ts\.net/);
  assert.match(installer, /AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2:-1/);
});

test('signed Codex proxy keeps its HTTP/2 session error listener attached for the session lifetime', () => {
  const proxySource = fs.readFileSync(
    path.join(process.cwd(), 'scripts/tools/aglit-codex-signed-proxy.js'),
    'utf8'
  );
  const poolStart = proxySource.indexOf('function createHttp2SessionPool');
  const poolEnd = proxySource.indexOf('\nfunction ', poolStart + 1);
  const poolSource = proxySource.slice(poolStart, poolEnd);

  assert.match(poolSource, /next\.on\('error', sessionError =>/);
  assert.doesNotMatch(poolSource, /next\.once\('error', fail\)/);
  assert.doesNotMatch(poolSource, /removeListener\('error'/);
});

test('signed Codex proxy preserves fast service tier and native custom namespaces', async () => {
  const received = [];
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      received.push({ url: req.url, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await listen(upstream);

  const proxyPort = await getFreePort();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyBase64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: privateKeyBase64,
      AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'worker',
      AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2: '0',
      AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
      MODEL_WORKER_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  proxy.stderr.on('data', chunk => {
    stderr += chunk.toString();
  });

  try {
    await new Promise((resolve, reject) => {
      let stdout = '';
      const timeout = setTimeout(() => {
        reject(new Error(`proxy startup timed out: ${stderr}`));
      }, 5_000);
      proxy.stdout.on('data', chunk => {
        stdout += chunk.toString();
        if (stdout.includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
      proxy.once('exit', code => {
        clearTimeout(timeout);
        reject(new Error(`proxy exited early with code ${code}: ${stderr}`));
      });
    });

    const nativeTools = [
      { type: 'custom', name: 'exec', format: { type: 'text' } },
      {
        type: 'namespace',
        name: 'functions',
        tools: [{ type: 'function', name: 'echo', parameters: { type: 'object', properties: {} } }],
      },
    ];
    const response = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-5.6-sol',
        input: 'ping',
        service_tier: 'fast',
        tools: nativeTools,
      }),
    });
    await response.text();

    assert.equal(received.length, 1);
    assert.equal(received[0].url, '/backend-api/codex/responses');
    assert.equal(JSON.parse(received[0].body).service_tier, 'fast');
    assert.deepEqual(JSON.parse(received[0].body).tools, nativeTools);
  } finally {
    proxy.kill('SIGTERM');
    await close(upstream);
  }
});

test('signed Codex proxy hoists additional_tools off resume input', async () => {
  const received = [];
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      received.push({ url: req.url, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await listen(upstream);

  const proxyPort = await getFreePort();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyBase64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: privateKeyBase64,
      AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'worker',
      AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2: '0',
      AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
      MODEL_WORKER_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  proxy.stderr.on('data', chunk => {
    stderr += chunk.toString();
  });

  try {
    await new Promise((resolve, reject) => {
      let stdout = '';
      const timeout = setTimeout(() => {
        reject(new Error(`proxy startup timed out: ${stderr}`));
      }, 5_000);
      proxy.stdout.on('data', chunk => {
        stdout += chunk.toString();
        if (stdout.includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
      proxy.once('exit', code => {
        clearTimeout(timeout);
        reject(new Error(`proxy exited early with code ${code}: ${stderr}`));
      });
    });

    const response = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-5.6-sol',
        input: [
          {
            type: 'additional_tools',
            role: 'developer',
            tools: [{ type: 'function', name: 'p1_system' }],
          },
          { type: 'message', role: 'user', content: 'continue' },
        ],
      }),
    });
    await response.text();

    assert.equal(received.length, 1);
    const payload = JSON.parse(received[0].body);
    assert.equal(payload.input[0].type, 'message');
    assert.equal(
      payload.input.some(item => item.type === 'additional_tools'),
      false
    );
    assert.equal(payload.tools[0].name, 'p1_system');
    assert.equal(payload.store, false);
  } finally {
    proxy.kill('SIGTERM');
    await close(upstream);
  }
});

test('signed Codex proxy sends response input deltas and retries full on a cache miss', async () => {
  const received = [];
  let firstStream;
  const upstream = http2.createServer();
  upstream.on('stream', (stream, headers) => {
    const chunks = [];
    stream.on('data', chunk => chunks.push(chunk));
    stream.on('end', () => {
      const body = Buffer.concat(chunks);
      received.push({ headers, body });
      if (received.length === 1) {
        firstStream = stream;
        stream.respond({ ':status': 200, 'content-type': 'application/json' });
        stream.write('{"started":true}');
        return;
      }
      if (headers['x-aglit-responses-transport'] === 'delta-v1') {
        stream.respond({
          ':status': 409,
          'content-type': 'application/json',
          'x-aglit-responses-cache-miss': '1',
        });
        stream.end(JSON.stringify({ error: 'cache_miss' }));
        return;
      }
      stream.respond({ ':status': 200, 'content-type': 'application/json' });
      stream.end(JSON.stringify({ ok: true }));
    });
  });
  await listen(upstream);

  const proxyPort = await getFreePort();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyBase64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: privateKeyBase64,
      AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'worker',
      AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2: '1',
      AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
      MODEL_WORKER_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  proxy.stderr.on('data', chunk => {
    stderr += chunk.toString();
  });

  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`proxy startup timed out: ${stderr}`)),
        5_000
      );
      proxy.stdout.on('data', chunk => {
        if (chunk.toString().includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
      proxy.once('exit', code => {
        clearTimeout(timeout);
        reject(new Error(`proxy exited early with code ${code}: ${stderr}`));
      });
    });

    const priorInput = Array.from({ length: 100 }, (_, index) => ({
      type: 'message',
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: [{ type: 'input_text', text: `${index}-${'context '.repeat(100)}` }],
    }));
    const common = {
      model: 'gpt-5.6-sol',
      prompt_cache_key: 'delta-transport-test',
      stream: true,
      store: false,
    };
    const first = await fetch(`http://127.0.0.1:${proxyPort}/backend-api/codex/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...common, input: priorInput }),
    });
    assert.equal(first.status, 200);
    const nextInput = [
      ...priorInput,
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'new turn' }] },
    ];
    const second = await fetch(`http://127.0.0.1:${proxyPort}/backend-api/codex/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...common, input: nextInput }),
    });
    assert.equal(second.status, 200);
    await second.text();
    firstStream.end();
    await first.text();

    assert.deepEqual(
      received.map(entry => entry.headers['x-aglit-responses-transport']),
      ['full-v1', 'delta-v1', 'full-v1']
    );
    const delta = JSON.parse(received[1].body.toString('utf8'));
    assert.equal(delta.input_prefix_items, priorInput.length);
    assert.deepEqual(delta.input_suffix, [nextInput.at(-1)]);
    assert.ok(received[1].body.length < received[2].body.length / 10);
    assert.equal(
      received[1].headers['x-aglit-body-sha256'],
      createHash('sha256').update(received[2].body).digest('hex')
    );
  } finally {
    proxy.kill('SIGTERM');
    await close(upstream);
  }
});

test('signed Codex proxy does not advance a delta base before Mike accepts it', async () => {
  const receivedTransports = [];
  const upstream = http2.createServer();
  upstream.on('stream', (stream, headers) => {
    stream.resume();
    stream.on('end', () => {
      receivedTransports.push(headers['x-aglit-responses-transport']);
      if (receivedTransports.length === 1) {
        stream.close(http2.constants.NGHTTP2_CANCEL);
        return;
      }
      stream.respond({ ':status': 200, 'content-type': 'application/json' });
      stream.end(JSON.stringify({ ok: true }));
    });
  });
  await listen(upstream);

  const proxyPort = await getFreePort();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyBase64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: privateKeyBase64,
      AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'worker',
      AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2: '1',
      AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
      MODEL_WORKER_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  proxy.stderr.on('data', chunk => {
    stderr += chunk.toString();
  });

  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`proxy startup timed out: ${stderr}`)),
        5_000
      );
      proxy.stdout.on('data', chunk => {
        if (chunk.toString().includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
      proxy.once('exit', code => {
        clearTimeout(timeout);
        reject(new Error(`proxy exited early with code ${code}: ${stderr}`));
      });
    });

    const common = {
      model: 'gpt-5.6-sol',
      prompt_cache_key: `unaccepted-delta-base-${Date.now()}`,
      stream: true,
      store: false,
    };
    const firstInput = [{ type: 'message', role: 'user', content: 'first' }];
    const first = await fetch(`http://127.0.0.1:${proxyPort}/backend-api/codex/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...common, input: firstInput }),
    });
    assert.equal(first.status, 502);
    await first.text();

    const second = await fetch(`http://127.0.0.1:${proxyPort}/backend-api/codex/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...common,
        input: [...firstInput, { type: 'message', role: 'user', content: 'second' }],
      }),
    });
    assert.equal(second.status, 200);
    await second.text();

    assert.deepEqual(receivedTransports, ['full-v1', 'full-v1']);
  } finally {
    proxy.kill('SIGTERM');
    await close(upstream);
  }
});

test('signed Codex proxy restores response delta bases after a proxy restart', async () => {
  const received = [];
  const upstream = http2.createServer();
  upstream.on('stream', (stream, headers) => {
    const chunks = [];
    stream.on('data', chunk => chunks.push(chunk));
    stream.on('end', () => {
      received.push({ headers, body: Buffer.concat(chunks) });
      stream.respond({ ':status': 200, 'content-type': 'application/json' });
      stream.end(JSON.stringify({ ok: true }));
    });
  });
  await listen(upstream);

  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyBase64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const proxies = [];
  const startProxy = async proxyPort => {
    const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: privateKeyBase64,
        AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'worker',
        AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2: '1',
        AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
        MODEL_WORKER_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proxies.push(proxy);
    let stderr = '';
    proxy.stderr.on('data', chunk => {
      stderr += chunk.toString();
    });
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`proxy startup timed out: ${stderr}`)),
        5_000
      );
      proxy.stdout.on('data', chunk => {
        if (chunk.toString().includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
      proxy.once('exit', code => {
        clearTimeout(timeout);
        reject(new Error(`proxy exited early with code ${code}: ${stderr}`));
      });
    });
    return proxy;
  };
  const stopProxy = proxy =>
    new Promise(resolve => {
      if (proxy.exitCode !== null || proxy.signalCode !== null) {
        resolve();
        return;
      }
      proxy.once('exit', resolve);
      proxy.kill('SIGTERM');
    });

  try {
    const priorInput = Array.from({ length: 50 }, (_, index) => ({
      type: 'message',
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: [{ type: 'input_text', text: `${index}-${'persisted context '.repeat(50)}` }],
    }));
    const common = {
      model: 'gpt-5.6-sol',
      prompt_cache_key: 'delta-persistence-test',
      stream: true,
      store: false,
    };

    const firstPort = await getFreePort();
    const firstProxy = await startProxy(firstPort);
    const first = await fetch(`http://127.0.0.1:${firstPort}/backend-api/codex/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...common, input: priorInput }),
    });
    assert.equal(first.status, 200);
    await first.text();
    await stopProxy(firstProxy);

    const secondPort = await getFreePort();
    await startProxy(secondPort);
    const second = await fetch(`http://127.0.0.1:${secondPort}/backend-api/codex/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...common, input: priorInput }),
    });
    assert.equal(second.status, 200);
    await second.text();

    const nextInput = [
      ...priorInput,
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'continue' }] },
    ];
    const third = await fetch(`http://127.0.0.1:${secondPort}/backend-api/codex/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...common, input: nextInput }),
    });
    assert.equal(third.status, 200);
    await third.text();

    assert.deepEqual(
      received.map(entry => entry.headers['x-aglit-responses-transport']),
      ['full-v1', 'delta-v1', 'delta-v1']
    );
    const retryDelta = JSON.parse(received[1].body.toString('utf8'));
    assert.equal(retryDelta.input_prefix_items, priorInput.length);
    assert.deepEqual(retryDelta.input_suffix, []);
    const appendedDelta = JSON.parse(received[2].body.toString('utf8'));
    assert.equal(appendedDelta.input_prefix_items, priorInput.length);
    assert.deepEqual(appendedDelta.input_suffix, [nextInput.at(-1)]);
    const persistedFiles = fs
      .readdirSync(responsesCacheDir)
      .filter(fileName => /^[a-f0-9]{64}\.json$/.test(fileName));
    assert.ok(persistedFiles.length > 0);
    assert.equal(
      fs.statSync(path.join(responsesCacheDir, persistedFiles.at(-1))).mode & 0o777,
      0o600
    );
  } finally {
    for (const proxy of proxies) proxy.kill('SIGTERM');
    await close(upstream);
  }
});

test('signed Codex proxy multiplexes concurrent requests over its configured HTTP/2 session pool', async () => {
  let sessionCount = 0;
  let activeStreams = 0;
  let peakStreams = 0;
  const upstream = http2.createServer();
  upstream.on('session', () => {
    sessionCount += 1;
  });
  upstream.on('stream', stream => {
    activeStreams += 1;
    peakStreams = Math.max(peakStreams, activeStreams);
    setTimeout(() => {
      stream.respond({
        ':status': 200,
        'content-encoding': 'gzip',
        'content-type': 'application/json',
      });
      stream.end(gzipSync(JSON.stringify({ ok: true })));
      activeStreams -= 1;
    }, 25);
  });
  await listen(upstream);

  const proxyPort = await getFreePort();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyBase64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: privateKeyBase64,
      AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'worker',
      AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2: '1',
      AGLIT_CODEX_SIGNED_PROXY_HTTP2_SESSION_COUNT: '1',
      AGLIT_CODEX_SIGNED_PROXY_MAX_CONCURRENT_STREAMS: '8',
      AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
      MODEL_WORKER_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  proxy.stderr.on('data', chunk => {
    stderr += chunk.toString();
  });

  try {
    await new Promise((resolve, reject) => {
      let stdout = '';
      const timeout = setTimeout(
        () => reject(new Error(`proxy startup timed out: ${stderr}`)),
        5_000
      );
      proxy.stdout.on('data', chunk => {
        stdout += chunk.toString();
        if (stdout.includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
      proxy.once('exit', code => {
        clearTimeout(timeout);
        reject(new Error(`proxy exited early with code ${code}: ${stderr}`));
      });
    });

    let responses;
    try {
      responses = await Promise.all(
        Array.from({ length: 20 }, () => fetch(`http://127.0.0.1:${proxyPort}/v1/models`))
      );
    } catch (error) {
      throw new Error(`concurrent request failed: ${error}; proxy stderr: ${stderr}`);
    }
    assert.deepEqual(
      responses.map(response => response.status),
      Array.from({ length: 20 }, () => 200)
    );
    assert.deepEqual(
      await Promise.all(responses.map(response => response.json())),
      Array.from({ length: 20 }, () => ({ ok: true }))
    );

    const health = await fetch(`http://127.0.0.1:${proxyPort}/health`).then(response =>
      response.json()
    );
    assert.equal(health.upstreamProtocol, 'h2');
    assert.equal(health.upstreamMaxConcurrentStreams, 8);
    assert.equal(health.upstreamConnectedSessionCount, 1);
    assert.equal(health.upstreamSessionCount, 1);
    assert.equal(sessionCount, 1);
    assert.ok(peakStreams > 1, `expected multiplexed streams, saw peak=${peakStreams}`);
  } finally {
    proxy.kill('SIGTERM');
    await close(upstream);
  }
});

test('signed Codex proxy isolates large full uploads from the shared HTTP/2 session', async () => {
  let sessionCount = 0;
  const receivedBodyBytes = [];
  const upstream = http2.createServer();
  upstream.on('session', () => {
    sessionCount += 1;
  });
  upstream.on('stream', stream => {
    let bodyBytes = 0;
    stream.on('data', chunk => {
      bodyBytes += chunk.length;
    });
    stream.on('end', () => {
      receivedBodyBytes.push(bodyBytes);
      stream.respond({ ':status': 200, 'content-type': 'application/json' });
      stream.end(JSON.stringify({ ok: true }));
    });
  });
  await listen(upstream);

  const proxyPort = await getFreePort();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyBase64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: privateKeyBase64,
      AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'worker',
      AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2: '1',
      AGLIT_CODEX_SIGNED_PROXY_HTTP2_ISOLATED_UPLOAD_BYTES: String(256 * 1024),
      AGLIT_CODEX_SIGNED_PROXY_HTTP2_SESSION_COUNT: '1',
      AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
      MODEL_WORKER_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  proxy.stderr.on('data', chunk => {
    stderr += chunk.toString();
  });

  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`proxy startup timed out: ${stderr}`)),
        5_000
      );
      proxy.stdout.on('data', chunk => {
        if (chunk.toString().includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
      proxy.once('exit', code => {
        clearTimeout(timeout);
        reject(new Error(`proxy exited early with code ${code}: ${stderr}`));
      });
    });

    const sharedResponse = await fetch(`http://127.0.0.1:${proxyPort}/v1/models`);
    assert.equal(sharedResponse.status, 200);
    await sharedResponse.text();

    const largeResponse = await fetch(`http://127.0.0.1:${proxyPort}/backend-api/codex/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-5.6-sol',
        prompt_cache_key: 'large-isolated-upload',
        input: [{ type: 'message', role: 'user', content: 'x'.repeat(300 * 1024) }],
        stream: true,
        store: false,
      }),
    });
    assert.equal(largeResponse.status, 200);
    await largeResponse.text();

    const health = await fetch(`http://127.0.0.1:${proxyPort}/health`).then(response =>
      response.json()
    );
    assert.equal(sessionCount, 2);
    assert.equal(health.upstreamSessionCount, 1);
    assert.equal(health.upstreamIsolatedUploadSessions, 0);
    assert.ok(receivedBodyBytes.some(byteLength => byteLength > 256 * 1024));
  } finally {
    proxy.kill('SIGTERM');
    await close(upstream);
  }
});

test('signed Codex proxy times out a stalled TLS handshake instead of wedging every request', async () => {
  const sockets = new Set();
  const upstream = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await listen(upstream);

  const proxyPort = await getFreePort();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyBase64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: privateKeyBase64,
      AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'worker',
      AGLIT_CODEX_SIGNED_PROXY_CONNECT_TIMEOUT_MS: '100',
      AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
      MODEL_WORKER_BASE_URL: `https://127.0.0.1:${upstream.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  proxy.stderr.on('data', chunk => {
    stderr += chunk.toString();
  });

  try {
    await new Promise((resolve, reject) => {
      let stdout = '';
      const timeout = setTimeout(
        () => reject(new Error(`proxy startup timed out: ${stderr}`)),
        5_000
      );
      proxy.stdout.on('data', chunk => {
        stdout += chunk.toString();
        if (stdout.includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
      proxy.once('exit', code => {
        clearTimeout(timeout);
        reject(new Error(`proxy exited early with code ${code}: ${stderr}`));
      });
    });

    const startedAt = performance.now();
    const response = await fetch(`http://127.0.0.1:${proxyPort}/v1/models`);
    const payload = await response.json();
    assert.equal(response.status, 502);
    assert.match(payload.message, /connection timed out/);
    assert.ok(performance.now() - startedAt < 2_000);

    const health = await fetch(`http://127.0.0.1:${proxyPort}/health`).then(result =>
      result.json()
    );
    assert.equal(health.upstreamSessionConnected, false);
    assert.match(health.upstreamLastError, /connection timed out/);
  } finally {
    proxy.kill('SIGTERM');
    for (const socket of sockets) socket.destroy();
    await close(upstream);
  }
});

test('managed-device HTTP/1.1 times out an idle upstream and accepts the next request', async () => {
  let respond = false;
  const upstream = http.createServer((request, response) => {
    request.resume();
    if (respond) {
      response.writeHead(204);
      response.end();
    }
  });
  await listen(upstream);

  const proxyPort = await getFreePort();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyPath = path.join(responsesCacheDir, 'idle-test-key.pem');
  fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'managed-device',
      AGLIT_MANAGED_DEVICE_PRIVATE_KEY_PATH: keyPath,
      AGLIT_CODEX_SIGNED_PROXY_DEVICE_ID: 'idle-test-device',
      AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
      AGLIT_CODEX_SIGNED_PROXY_UPSTREAM_IDLE_TIMEOUT_MS: '100',
      MODEL_WORKER_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise(resolve => proxy.once('exit', resolve));
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Proxy startup timed out')), 5_000);
      proxy.once('error', error => { clearTimeout(timeout); reject(error); });
      proxy.once('exit', code => { clearTimeout(timeout); reject(new Error(`Proxy exited: ${code}`)); });
      proxy.stdout.on('data', data => {
        if (data.toString().includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
    });

    const failed = await fetch(`http://127.0.0.1:${proxyPort}/v1/models`);
    assert.equal(failed.status, 502);
    assert.match((await failed.json()).message, /HTTP\/1\.1 upstream stream exceeded its idle timeout/);
    respond = true;
    const recovered = await fetch(`http://127.0.0.1:${proxyPort}/v1/models`);
    assert.equal(recovered.status, 204);
    const health = await fetch(`http://127.0.0.1:${proxyPort}/health`).then(result => result.json());
    assert.equal(health.upstreamActiveStreams, 0);
  } finally {
    proxy.kill('SIGTERM');
    await exited;
    await close(upstream);
  }
});

test('signed Codex proxy fails an idle HTTP/2 stream instead of leaving the client open', async () => {
  const upstream = http2.createServer();
  upstream.on('stream', () => {
    // Deliberately never send response headers or data.
  });
  await listen(upstream);

  const proxyPort = await getFreePort();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyBase64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: privateKeyBase64,
      AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'worker',
      AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2: '1',
      AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
      AGLIT_CODEX_SIGNED_PROXY_UPSTREAM_IDLE_TIMEOUT_MS: '100',
      MODEL_WORKER_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  proxy.stderr.on('data', chunk => {
    stderr += chunk.toString();
  });

  try {
    await new Promise((resolve, reject) => {
      let stdout = '';
      const timeout = setTimeout(
        () => reject(new Error(`proxy startup timed out: ${stderr}`)),
        5_000
      );
      proxy.stdout.on('data', chunk => {
        stdout += chunk.toString();
        if (stdout.includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
      proxy.once('exit', code => {
        clearTimeout(timeout);
        reject(new Error(`proxy exited early with code ${code}: ${stderr}`));
      });
    });

    const startedAt = performance.now();
    const response = await fetch(`http://127.0.0.1:${proxyPort}/v1/models`);
    const payload = await response.json();
    assert.equal(response.status, 502);
    assert.match(payload.message, /upstream stream was idle/);
    assert.ok(performance.now() - startedAt < 2_000);

    const health = await fetch(`http://127.0.0.1:${proxyPort}/health`).then(result =>
      result.json()
    );
    assert.equal(health.upstreamActiveStreams, 0);
    assert.equal(health.upstreamQueuedRequests, 0);
  } finally {
    proxy.kill('SIGTERM');
    await close(upstream);
  }
});

test('signed Codex proxy releases a request when its HTTP/2 session disconnects mid-stream', async () => {
  const upstream = http2.createServer();
  upstream.on('stream', stream => {
    stream.respond({ ':status': 200, 'content-type': 'text/event-stream' });
    stream.write('data: started\n\n');
    setTimeout(() => stream.session.destroy(), 25);
  });
  await listen(upstream);

  const proxyPort = await getFreePort();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyBase64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: privateKeyBase64,
      AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'worker',
      AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2: '1',
      AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
      MODEL_WORKER_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  proxy.stderr.on('data', chunk => {
    stderr += chunk.toString();
  });

  try {
    await new Promise((resolve, reject) => {
      let stdout = '';
      const timeout = setTimeout(
        () => reject(new Error(`proxy startup timed out: ${stderr}`)),
        5_000
      );
      proxy.stdout.on('data', chunk => {
        stdout += chunk.toString();
        if (stdout.includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
      proxy.once('exit', code => {
        clearTimeout(timeout);
        reject(new Error(`proxy exited early with code ${code}: ${stderr}`));
      });
    });

    const response = await fetch(`http://127.0.0.1:${proxyPort}/v1/models`);
    await assert.rejects(response.text());

    let health;
    const deadline = Date.now() + 2_000;
    do {
      health = await fetch(`http://127.0.0.1:${proxyPort}/health`).then(result => result.json());
      if (health.upstreamActiveStreams === 0) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (Date.now() < deadline);

    assert.equal(health.upstreamSessionConnected, false);
    assert.equal(health.upstreamActiveStreams, 0);
    assert.equal(health.upstreamQueuedRequests, 0);
  } finally {
    proxy.kill('SIGTERM');
    await close(upstream);
  }
});

test('signed Codex proxy retires a session reset before response headers without replaying', async () => {
  let sessionCount = 0;
  let streamCount = 0;
  const upstream = http2.createServer();
  upstream.on('session', () => {
    sessionCount += 1;
  });
  upstream.on('stream', stream => {
    streamCount += 1;
    if (streamCount === 1) {
      stream.close(http2.constants.NGHTTP2_CANCEL);
      return;
    }
    stream.respond({ ':status': 200, 'content-type': 'text/plain' });
    stream.end('fresh session');
  });
  await listen(upstream);

  const proxyPort = await getFreePort();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyBase64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: privateKeyBase64,
      AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'worker',
      AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2: '1',
      AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
      MODEL_WORKER_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  proxy.stderr.on('data', chunk => {
    stderr += chunk.toString();
  });

  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`proxy startup timed out: ${stderr}`)),
        5_000
      );
      proxy.stdout.on('data', chunk => {
        if (chunk.toString().includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
      proxy.once('exit', code => {
        clearTimeout(timeout);
        reject(new Error(`proxy exited early with code ${code}: ${stderr}`));
      });
    });

    const response = await fetch(`http://127.0.0.1:${proxyPort}/v1/models`);
    const payload = await response.json();
    assert.equal(response.status, 502);
    assert.match(payload.message, /closed before response headers/);
    assert.equal(streamCount, 1);

    const recoveredResponse = await fetch(`http://127.0.0.1:${proxyPort}/v1/models`);
    assert.equal(recoveredResponse.status, 200);
    assert.equal(await recoveredResponse.text(), 'fresh session');
    assert.equal(streamCount, 2);
    assert.equal(sessionCount, 2);
  } finally {
    proxy.kill('SIGTERM');
    await close(upstream);
  }
});

test('signed Codex proxy cancels an upstream HTTP/2 stream when the downstream client disconnects', async () => {
  let sessionCount = 0;
  let streamCount = 0;
  let resolveFirstStreamClosed;
  const firstStreamClosed = new Promise(resolve => {
    resolveFirstStreamClosed = resolve;
  });
  const upstream = http2.createServer();
  upstream.on('session', () => {
    sessionCount += 1;
  });
  upstream.on('stream', stream => {
    streamCount += 1;
    stream.respond({ ':status': 200, 'content-type': 'text/event-stream' });
    if (streamCount === 1) {
      stream.once('close', resolveFirstStreamClosed);
      stream.write('data: started\n\n');
      return;
    }
    stream.end('data: done\n\n');
  });
  await listen(upstream);

  const proxyPort = await getFreePort();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyBase64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: privateKeyBase64,
      AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'worker',
      AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2: '1',
      AGLIT_CODEX_SIGNED_PROXY_HTTP2_SESSION_COUNT: '1',
      AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
      MODEL_WORKER_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  proxy.stderr.on('data', chunk => {
    stderr += chunk.toString();
  });

  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`proxy startup timed out: ${stderr}`)),
        5_000
      );
      proxy.stdout.on('data', chunk => {
        if (chunk.toString().includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
      proxy.once('exit', code => {
        clearTimeout(timeout);
        reject(new Error(`proxy exited early with code ${code}: ${stderr}`));
      });
    });

    await new Promise((resolve, reject) => {
      let receivedData = false;
      const request = http.get(`http://127.0.0.1:${proxyPort}/v1/models`, response => {
        response.once('data', () => {
          receivedData = true;
          response.destroy();
          request.destroy();
          resolve();
        });
      });
      request.once('error', error => {
        if (!receivedData) reject(error);
      });
    });

    await Promise.race([
      firstStreamClosed,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('upstream stream was not cancelled')), 2_000)
      ),
    ]);

    let health;
    const deadline = Date.now() + 2_000;
    do {
      health = await fetch(`http://127.0.0.1:${proxyPort}/health`).then(result => result.json());
      if (health.upstreamActiveStreams === 0) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (Date.now() < deadline);

    assert.equal(health.upstreamActiveStreams, 0);
    assert.equal(health.upstreamQueuedRequests, 0);
    assert.equal(health.upstreamConnectedSessionCount, 1);

    const response = await fetch(`http://127.0.0.1:${proxyPort}/v1/models`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'data: done\n\n');
    assert.equal(sessionCount, 1);
  } finally {
    proxy.kill('SIGTERM');
    await close(upstream);
  }
});

test('signed Codex proxy keeps concurrent HTTP/2 streams alive when one downstream client disconnects', async () => {
  let sessionCount = 0;
  let resolveCancelledStreamStarted;
  let resolveCancelledStreamClosed;
  let resolveSurvivingStreamStarted;
  const cancelledStreamStarted = new Promise(resolve => {
    resolveCancelledStreamStarted = resolve;
  });
  const cancelledStreamClosed = new Promise(resolve => {
    resolveCancelledStreamClosed = resolve;
  });
  const survivingStreamStarted = new Promise(resolve => {
    resolveSurvivingStreamStarted = resolve;
  });
  const upstream = http2.createServer();
  upstream.on('session', () => {
    sessionCount += 1;
  });
  upstream.on('stream', (stream, headers) => {
    if (headers[':path'] === '/cancel-before-headers') {
      stream.once('close', resolveCancelledStreamClosed);
      resolveCancelledStreamStarted();
      return;
    }
    if (headers[':path'] === '/must-survive') {
      resolveSurvivingStreamStarted();
      setTimeout(() => {
        if (stream.closed || stream.destroyed) return;
        stream.respond({ ':status': 200, 'content-type': 'application/json' });
        stream.end(JSON.stringify({ ok: true }));
      }, 100);
    }
  });
  await listen(upstream);

  const proxyPort = await getFreePort();
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKeyBase64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const proxy = spawn(process.execPath, ['scripts/tools/aglit-codex-signed-proxy.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: privateKeyBase64,
      AGLIT_CODEX_SIGNED_PROXY_AUTH_MODE: 'worker',
      AGLIT_CODEX_SIGNED_PROXY_FORCE_HTTP2: '1',
      AGLIT_CODEX_SIGNED_PROXY_HTTP2_SESSION_COUNT: '1',
      AGLIT_CODEX_SIGNED_PROXY_PORT: String(proxyPort),
      MODEL_WORKER_BASE_URL: `http://127.0.0.1:${upstream.address().port}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  proxy.stderr.on('data', chunk => {
    stderr += chunk.toString();
  });

  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`proxy startup timed out: ${stderr}`)),
        5_000
      );
      proxy.stdout.on('data', chunk => {
        if (chunk.toString().includes(`http://127.0.0.1:${proxyPort}`)) {
          clearTimeout(timeout);
          resolve();
        }
      });
      proxy.once('exit', code => {
        clearTimeout(timeout);
        reject(new Error(`proxy exited early with code ${code}: ${stderr}`));
      });
    });

    const cancelledRequest = http.get(`http://127.0.0.1:${proxyPort}/cancel-before-headers`);
    cancelledRequest.on('error', () => {
      // Expected after the test deliberately disconnects this downstream client.
    });
    await cancelledStreamStarted;

    const survivingResponse = fetch(`http://127.0.0.1:${proxyPort}/must-survive`);
    await survivingStreamStarted;
    cancelledRequest.destroy();
    await Promise.race([
      cancelledStreamClosed,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('cancelled upstream stream stayed open')), 2_000)
      ),
    ]);

    const response = await survivingResponse;
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(sessionCount, 1);

    const health = await fetch(`http://127.0.0.1:${proxyPort}/health`).then(result =>
      result.json()
    );
    assert.equal(health.upstreamConnectedSessionCount, 1);
    assert.equal(health.upstreamActiveStreams, 0);
    assert.equal(health.upstreamQueuedRequests, 0);
  } finally {
    proxy.kill('SIGTERM');
    await close(upstream);
  }
});

test('native Codex catalog routing preserves its protocol and client version', () => {
  const directOrigin = 'https://models.aglit.ai/';
  const { rewriteResponsesRequestPathForUpstream: route } = require('./aglit-codex-signed-proxy');
  assert.equal(
    route('/backend-api/codex/models?client_version=0.155.1', 'GET', directOrigin),
    '/backend-api/codex/models?client_version=0.155.1'
  );
  assert.equal(route('/v1/responses', 'POST', directOrigin), '/backend-api/codex/responses');
  assert.equal(
    route('/backend-api/codex/models?client_version=0.155.1', 'GET', 'https://console.aglit.ai'),
    '/api/models/backend-api/codex/models?client_version=0.155.1'
  );
  assert.equal(route('/v1/models', 'GET', 'https://console.aglit.ai'), '/api/models/v1/models');
  assert.equal(
    route('/backend-api/codex/responses', 'POST', 'https://console.aglit.ai'),
    '/api/models/v1/responses'
  );
  assert.equal(
    route('/backend-api/codex/models?client_version=0.155.1', 'GET', 'http://localhost:49282'),
    '/backend-api/codex/models?client_version=0.155.1'
  );
});
