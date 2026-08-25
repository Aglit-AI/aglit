const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const close = server => new Promise(resolve => server.close(resolve));

async function getFreePort() {
  const server = http.createServer();
  await listen(server);
  const address = server.address();
  await close(server);
  return address.port;
}

test('installer defaults the signed proxy to the certificate-backed Mike endpoint', () => {
  const installer = fs.readFileSync(
    path.join(process.cwd(), 'scripts/install/install-codex-proxy-wrapper.sh'),
    'utf8'
  );

  assert.match(
    installer,
    /AGLIT_CODEX_MODEL_WORKER_BASE_URL:-https:\/\/mike\.tailnet\.ts\.net/
  );
  assert.doesNotMatch(installer, /http:\/\/mike\.tailnet\.ts\.net:49280/);
});

test('signed Codex proxy preserves fast service tier when forwarding responses requests', async () => {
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
      body: JSON.stringify({ model: 'gpt-5.6-sol', input: 'ping', service_tier: 'fast' }),
    });
    await response.text();

    assert.equal(received.length, 1);
    assert.equal(received[0].url, '/backend-api/codex/responses');
    assert.equal(JSON.parse(received[0].body).service_tier, 'fast');
  } finally {
    proxy.kill('SIGTERM');
    await close(upstream);
  }
});
