const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { transformSync } = require('esbuild');
const { createDesktopClient } = require('@aglit-ai/sdk');

const source = fs.readFileSync(path.join(__dirname, 'candidate-desktop-client.ts'), 'utf8');
const compiled = transformSync(source, { loader: 'ts', format: 'cjs' }).code;
function loadWithLegacySdk() {
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module, exports: module.exports,
    require: name => name === '@aglit-ai/sdk' ? {
      createDesktopClient,
      // The old ambient local client ignores a private config and targets the baseline.
      createLocalClient: () => { throw new Error('Legacy ambient local client must not be used'); },
    } : require(name),
  });
  return module.exports.createCandidateDesktopClient;
}
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const close = server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });

test('candidate HTTP admission ignores legacy ambient SDK routing and authenticates only to candidate', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-http-'));
  let baselineCalls = 0;
  const requests = [];
  const baseline = http.createServer((_req, res) => { baselineCalls++; res.end('{}'); });
  const candidate = http.createServer((req, res) => {
    requests.push({ path: req.url, method: req.method, authorized: req.headers['x-aglit-sdk-authorization'] === 'private-fixture' });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.method === 'POST' ? { success: true } : {
      connected: true, liveExtensionId: 'managed-id', extensionVersion: '1.2.50',
    }));
  });
  const oldUrl = process.env.AGLIT_SDK_HTTP_BASE_URL;
  const oldPort = process.env.AGLIT_RUNTIME_SUPERVISOR_PORT;
  try {
    await listen(baseline);
    await listen(candidate);
    process.env.AGLIT_SDK_HTTP_BASE_URL = `http://127.0.0.1:${baseline.address().port}`;
    process.env.AGLIT_RUNTIME_SUPERVISOR_PORT = String(baseline.address().port);
    const port = candidate.address().port;
    const config = path.join(directory, 'sdk.json');
    fs.writeFileSync(config, JSON.stringify({ token: 'private-fixture', httpBaseUrl: `http://127.0.0.1:${port}`, httpFallbackDisabled: true }), { mode: 0o600 });
    const client = loadWithLegacySdk()(config, port);
    assert.equal((await client.POST('/system/chrome-extension-ensure')).data.success, true);
    assert.equal((await client.GET('/system/chrome-extension-status')).data.liveExtensionId, 'managed-id');
    assert.equal(baselineCalls, 0);
    assert.deepEqual(requests, [
      { path: '/system/chrome-extension-ensure', method: 'POST', authorized: true },
      { path: '/system/chrome-extension-status', method: 'GET', authorized: true },
    ]);
    await close(candidate);
    await assert.rejects(client.GET('/system/chrome-extension-status'));
    assert.equal(baselineCalls, 0, 'failed candidate HTTP must never fall back to baseline');
  } finally {
    if (oldUrl === undefined) delete process.env.AGLIT_SDK_HTTP_BASE_URL; else process.env.AGLIT_SDK_HTTP_BASE_URL = oldUrl;
    if (oldPort === undefined) delete process.env.AGLIT_RUNTIME_SUPERVISOR_PORT; else process.env.AGLIT_RUNTIME_SUPERVISOR_PORT = oldPort;
    if (candidate.listening) await close(candidate);
    if (baseline.listening) await close(baseline);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('candidate client rejects missing credential, wrong scope, and permissive config', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-http-invalid-'));
  try {
    const config = path.join(directory, 'sdk.json');
    const valid = { token: 'private-fixture', httpBaseUrl: 'http://127.0.0.1:49217', httpFallbackDisabled: true };
    for (const patch of [{ token: '' }, { httpBaseUrl: 'http://127.0.0.1:49118' }, { httpFallbackDisabled: false }]) {
      fs.writeFileSync(config, JSON.stringify({ ...valid, ...patch }));
      assert.throws(() => loadWithLegacySdk()(config, 49217), /private pinned/);
    }
    assert.throws(() => loadWithLegacySdk()(config, 0), /Invalid candidate/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
