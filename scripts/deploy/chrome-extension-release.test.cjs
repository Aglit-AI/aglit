const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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
  assert.throws(() => loadCredentials(root, { CHROME_EXTENSION_ID: 'wrong' }), /differs/);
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
