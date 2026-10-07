const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  FILES,
  EXTENSION_ID,
  StoreClient,
  compareVersions,
  preparePackage,
  loadCredentials,
  release,
} = require('./chrome-extension-release.cjs');

const revision = (version, state = 'PUBLISHED') => ({
  state,
  distributionChannels: [{ crxVersion: version, deployPercentage: 100 }],
});
const status = extra => ({
  itemId: EXTENSION_ID,
  publishedItemRevisionStatus: revision('1.2.34'),
  ...extra,
});
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-store-release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function clientWithResponses(responses) {
  const calls = [];
  const client = new StoreClient(
    { CHROME_ACCESS_TOKEN: 'private-token' },
    {
      sleep: async () => {},
      fetchImpl: async (url, init) => {
        calls.push({ url, ...init });
        assert.ok(responses.length, `Unexpected request: ${url}`);
        const next = responses.shift();
        return {
          ok: (next.http || 200) < 400,
          status: next.http || 200,
          json: async () => next.body,
        };
      },
    }
  );
  return { client, calls };
}

test('package has a root manifest and excludes documentation, secrets, tests, and native host', t => {
  const root = temp(t);
  const source = path.join(root, 'packages/chrome-extension');
  fs.mkdirSync(source, { recursive: true });
  for (const file of FILES) {
    fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
    fs.writeFileSync(path.join(source, file), 'fixture');
  }
  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, '../../packages/chrome-extension/manifest.json'))
  );
  fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify(manifest));
  for (const file of ['secret.env', 'chrome-native-host.js', 'background.test.cjs', 'README.md']) {
    fs.writeFileSync(path.join(source, file), 'never ship');
  }
  const bundle = preparePackage(root);
  const zip = new (require('adm-zip'))(bundle.zipPath);
  assert.deepEqual(
    zip
      .getEntries()
      .map(entry => entry.entryName)
      .sort(),
    [...FILES].sort()
  );
  assert.equal(JSON.parse(zip.readAsText('manifest.json')).version, manifest.version);
  assert.equal(JSON.parse(zip.readAsText('manifest.json')).key, undefined);
  assert.equal(JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'))).key, manifest.key);
  assert.match(bundle.sha256, /^[a-f0-9]{64}$/);
  manifest.background.service_worker = 'unlisted.js';
  fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify(manifest));
  assert.throws(() => preparePackage(root), /missing from release allowlist/);
});

test('packaged service worker resolves every local module dependency', t => {
  const root = temp(t);
  const source = path.join(root, 'packages/chrome-extension');
  const realSource = path.join(__dirname, '../../packages/chrome-extension');
  for (const file of FILES) {
    const destination = path.join(source, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(realSource, file), destination);
  }
  const bundle = preparePackage(root);
  const zip = new (require('adm-zip'))(bundle.zipPath);
  const worker = zip.readAsText('background.js');
  for (const dependency of worker.matchAll(/import\s+['"]\.\/([^'"]+)['"]/g)) {
    assert.ok(zip.getEntry(dependency[1]), `Unresolved worker module ${dependency[1]}`);
  }
});

test('version ordering follows Chrome numeric components and rejects invalid versions', () => {
  assert.equal(compareVersions('1.2.66', '1.2.9'), 1);
  assert.equal(compareVersions('1.2', '1.2.0.0'), 0);
  assert.equal(compareVersions('1.2.34', '1.2.66'), -1);
  for (const version of ['1.02', '0.0.0', '1.65536', '1.2.3.4.5', '1.2-beta']) {
    assert.throws(() => compareVersions(version, '1'), /Invalid/);
  }
});

test('credentials file is parsed without executing shell; environment overrides file', t => {
  const root = temp(t);
  fs.writeFileSync(
    path.join(root, '.chrome-webstore-credentials'),
    'export CHROME_CLIENT_ID="file-client"\nexport CHROME_REFRESH_TOKEN="$(never-execute)"\n'
  );
  const credentials = loadCredentials(root, { CHROME_CLIENT_ID: 'env-client' });
  assert.equal(credentials.CHROME_CLIENT_ID, 'env-client');
  assert.equal(credentials.CHROME_REFRESH_TOKEN, '$(never-execute)');
  fs.writeFileSync(
    path.join(root, '.env.local'),
    'CHROME_SERVICE_ACCOUNT_JSON_BASE64=private-fixture\nUNRELATED_SECRET=never-loaded\nCHROME_CLIENT_ID=env-file-client\n'
  );
  const local = loadCredentials(root, {});
  assert.equal(local.CHROME_SERVICE_ACCOUNT_JSON_BASE64, 'private-fixture');
  assert.equal(local.CHROME_CLIENT_ID, 'file-client');
  assert.equal(local.UNRELATED_SECRET, undefined);
  assert.throws(() => loadCredentials(root, { CHROME_EXTENSION_ID: 'wrong' }), /differs/);
});

test('service account obtains a scoped token using a verifiable RSA assertion', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const account = {
    type: 'service_account',
    client_email: 'allen@aglit.ai',
    private_key_id: 'key-id',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    token_uri: 'https://oauth2.googleapis.com/token',
  };
  const credential = Buffer.from(JSON.stringify(account)).toString('base64');
  let calls = 0;
  const client = new StoreClient(
    { CHROME_SERVICE_ACCOUNT_JSON_BASE64: credential },
    {
      fetchImpl: async (url, init) => {
        calls++;
        assert.equal(url, account.token_uri);
        assert.equal(init.body.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
        const [header, payload, signature] = init.body.get('assertion').split('.');
        assert.equal(
          crypto.verify(
            'RSA-SHA256',
            Buffer.from(`${header}.${payload}`),
            publicKey,
            Buffer.from(signature, 'base64url')
          ),
          true
        );
        assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), {
          alg: 'RS256',
          typ: 'JWT',
          kid: 'key-id',
        });
        const claims = JSON.parse(Buffer.from(payload, 'base64url'));
        assert.equal(claims.iss, account.client_email);
        assert.equal(claims.aud, account.token_uri);
        assert.equal(claims.scope, 'https://www.googleapis.com/auth/chromewebstore');
        assert.equal(claims.sub, undefined);
        assert.equal(claims.exp - claims.iat, 3600);
        assert.ok(Math.abs(claims.iat - Math.floor(Date.now() / 1000)) < 5);
        return { ok: true, status: 200, json: async () => ({ access_token: 'service-token' }) };
      },
    }
  );
  await client.authenticate();
  await client.authenticate();
  assert.equal(client.token, 'service-token');
  assert.equal(calls, 1);
  for (const bad of [
    { ...account, token_uri: 'https://untrusted.example/token' },
    { ...account, private_key: 'private-key-material' },
  ]) {
    const invalid = new StoreClient(
      { CHROME_SERVICE_ACCOUNT_JSON_BASE64: Buffer.from(JSON.stringify(bad)).toString('base64') },
      { fetchImpl: async () => assert.fail('Invalid credentials must never be transmitted') }
    );
    await assert.rejects(
      invalid.authenticate(),
      error => error.message === 'Invalid Chrome Web Store service-account credentials.'
    );
  }
});

test('OAuth refresh uses encoded form fields and never includes token in errors', async () => {
  let request;
  const client = new StoreClient(
    { CHROME_CLIENT_ID: 'id', CHROME_CLIENT_SECRET: 'a&b', CHROME_REFRESH_TOKEN: 'refresh' },
    {
      fetchImpl: async (_url, init) => {
        request = init;
        return { ok: true, status: 200, json: async () => ({ access_token: 'token' }) };
      },
    }
  );
  await client.authenticate();
  assert.equal(request.body.get('client_secret'), 'a&b');
  assert.equal(client.token, 'token');
  const { client: bad } = clientWithResponses([
    { http: 403, body: { error: { status: 'PERMISSION_DENIED', message: 'private-token' } } },
  ]);
  await assert.rejects(
    bad.status(),
    error =>
      /403.*PERMISSION_DENIED/.test(error.message) && !error.message.includes('private-token')
  );
});

test('release waits for async upload then submits and verifies exact pending version', async t => {
  const zipPath = path.join(temp(t), 'release.zip');
  fs.writeFileSync(zipPath, 'zip-bytes');
  const { client, calls } = clientWithResponses([
    { body: status() },
    { body: { itemId: EXTENSION_ID, uploadState: 'IN_PROGRESS' } },
    { body: status({ lastAsyncUploadState: 'IN_PROGRESS' }) },
    { body: status({ lastAsyncUploadState: 'SUCCEEDED' }) },
    { body: { state: 'PENDING_REVIEW' } },
    { body: status({ submittedItemRevisionStatus: revision('1.2.66', 'PENDING_REVIEW') }) },
  ]);
  const result = await release(client, { version: '1.2.66', zipPath });
  assert.equal(result.result, 'submitted-for-review');
  const publish = calls.find(call => call.url.endsWith(':publish'));
  assert.deepEqual(JSON.parse(publish.body), { publishType: 'DEFAULT_PUBLISH', skipReview: false });
  const upload = calls.find(call => call.url.endsWith(':upload'));
  assert.equal(upload.method, 'POST');
  assert.match(upload.url, /\/upload\/v2\/publishers\//);
  assert.equal(upload.body.toString(), 'zip-bytes');
});

test('upload failure prevents submission', async t => {
  const zipPath = path.join(temp(t), 'release.zip');
  fs.writeFileSync(zipPath, 'zip');
  const { client, calls } = clientWithResponses([
    { body: status() },
    { body: { uploadState: 'FAILED' } },
  ]);
  await assert.rejects(release(client, { version: '1.2.66', zipPath }), /No submission/);
  assert.equal(
    calls.some(call => call.url.endsWith(':publish')),
    false
  );
});

test('already submitted or published release is idempotent with no upload', async () => {
  for (const extra of [
    { submittedItemRevisionStatus: revision('1.2.66', 'PENDING_REVIEW') },
    { publishedItemRevisionStatus: revision('1.2.66') },
  ]) {
    const { client, calls } = clientWithResponses([{ body: status(extra) }]);
    const result = await release(client, { version: '1.2.66' });
    assert.match(result.result, /^already-/);
    assert.equal(calls.length, 1);
  }
});

test('pending other revision and older manifest block before upload', async () => {
  for (const extra of [
    { submittedItemRevisionStatus: revision('1.2.65', 'PENDING_REVIEW') },
    { publishedItemRevisionStatus: revision('1.2.67') },
  ]) {
    const { client, calls } = clientWithResponses([{ body: status(extra) }]);
    await assert.rejects(release(client, { version: '1.2.66' }), /pending|must be newer/);
    assert.equal(calls.length, 1);
  }
});

test('upload-only never submits', async t => {
  const zipPath = path.join(temp(t), 'release.zip');
  fs.writeFileSync(zipPath, 'zip');
  const { client, calls } = clientWithResponses([
    { body: status() },
    { body: { uploadState: 'SUCCEEDED', crxVersion: '1.2.66' } },
    { body: status() },
  ]);
  const result = await release(client, { version: '1.2.66', zipPath }, { uploadOnly: true });
  assert.equal(result.result, 'uploaded');
  assert.equal(
    calls.some(call => call.url.endsWith(':publish')),
    false
  );
});
