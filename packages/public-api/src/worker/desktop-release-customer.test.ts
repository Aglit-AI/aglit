import assert from 'node:assert/strict';
import test from 'node:test';
import { Hono } from 'hono';
import { createDesktopReleaseWorker } from './desktop-release-worker';

function fixture() {
  const reads: string[] = [];
  const files = new Map<string, string>();
  const app = new Hono();
  app.route(
    '/api/users',
    createDesktopReleaseWorker({
      requireAuth: async (c, next) => {
        if (c.req.header('authorization') !== 'Bearer test-owner')
          return c.json({ error: 'Unauthorized' }, 401);
        await next();
      },
    })
  );
  const env = {
    PUBLIC_API_DESKTOP_RELEASE_ALLOW_GITHUB_FALLBACK: '0',
    AGLIT_ARTIFACTS: {
      get: async (key: string) => {
        reads.push(key);
        const text = files.get(key);
        if (text === undefined) return null;
        return {
          size: text.length,
          body: new Response(text).body,
          text: async () => text,
          httpMetadata: { contentType: 'application/octet-stream' },
        };
      },
    },
  };
  const request = (path: string, auth = true, method = 'GET') =>
    app.request(
      '/api/users/me/desktop/' + path,
      {
        method,
        headers: auth ? { authorization: 'Bearer test-owner' } : {},
      },
      env
    );
  const metadata = (name: string) =>
    JSON.stringify({
      tagName: 'v1.2.3',
      assetName: name,
      assets: [{ name, size: 3, contentType: 'application/x-apple-diskimage' }],
    });
  const installer = {
    kind: 'aglit-customer-installer', version: '1.2.3', platform: 'mac', arch: 'arm64',
    sourceCommit: 'a'.repeat(40), fileName: 'Aglit.Customer-1.2.3-mac-arm64.dmg',
    sha256: 'b'.repeat(64), size: 3, signed: true, notarized: true,
  };
  const customerMetadata = () => {
    const release = JSON.parse(metadata(installer.fileName));
    const stem = 'Aglit.Customer-1.2.3-mac-arm64';
    release.assets.push(
      { name: stem + '.zip', size: 3, contentType: 'application/zip' },
      { name: stem + '.zip.blockmap', size: 3, contentType: 'application/octet-stream' },
      { name: 'latest-mac.yml', size: 3, contentType: 'text/yaml' },
      { name: 'customer-installer.json', size: 300, contentType: 'application/json' },
      { name: 'SHA256SUMS', size: 3, contentType: 'text/plain' }
    );
    release.managedUpdateAsset = release.assets[1];
    release.manifestName = 'customer-installer.json';
    return release;
  };
  const publishCustomer = () => {
    files.set('desktop/customer-releases/mac/latest.json', JSON.stringify(customerMetadata()));
    files.set('desktop/customer-releases/mac/versions/v1.2.3/assets/customer-installer.json', JSON.stringify(installer));
  };
  return { reads, files, env, request, metadata, installer, customerMetadata, publishCustomer };
}

test('customer release endpoints deny unauthenticated callers before storage', async () => {
  const f = fixture();
  for (const suffix of ['mac', 'mac/assets/customer.dmg', 'mac/latest-mac.yml']) {
    assert.equal((await f.request('customer-releases/' + suffix, false)).status, 401);
  }
  assert.deepEqual(f.reads, []);
});

test('customer metadata stays isolated from fleet configuration and emits customer URLs', async () => {
  const f = fixture();
  f.files.set('desktop/releases/mac/latest.json', f.metadata('fleet.dmg'));
  f.publishCustomer();
  const customer = (await (await f.request('customer-releases/mac')).json()) as any;
  assert.equal(customer.assetName, f.installer.fileName);
  assert.equal(
    customer.downloadUrl,
    '/api/users/me/desktop/customer-releases/mac/assets/' + f.installer.fileName
  );
  assert.equal(customer.assets[0].url, customer.downloadUrl);
  assert.match(customer.manifestUrl, /desktop\/customer-releases\/mac\//);
  const fleet = (await (await f.request('releases/mac')).json()) as any;
  assert.equal(fleet.assetName, 'fleet.dmg');
  assert.equal(fleet.downloadUrl, '/api/users/me/desktop/releases/mac/assets/fleet.dmg');
});

test('missing customer assets never read fleet keys or fall back to GitHub', async () => {
  const f = fixture();
  Object.assign(f.env, {
    PUBLIC_API_DESKTOP_RELEASE_STORAGE: 'github',
    PUBLIC_API_DESKTOP_RELEASE_ALLOW_GITHUB_FALLBACK: '1',
    PUBLIC_API_DESKTOP_RELEASE_R2_PREFIX_MAC: 'fleet/custom-prefix',
  });
  f.files.set('fleet/custom-prefix/assets/fleet.dmg', 'old');
  assert.equal((await f.request('customer-releases/mac/assets/fleet.dmg')).status, 404);
  assert.equal((await f.request('customer-releases/mac')).status, 404);
  assert.ok(f.reads.length > 0);
  assert.ok(f.reads.every((key) => key.startsWith('desktop/customer-releases/mac/')));
});

test('customer asset bytes and updater references use the separate channel', async () => {
  const f = fixture();
  f.files.set('desktop/customer-releases/mac/assets/customer.dmg', 'new');
  f.files.set('desktop/releases/mac/assets/customer.dmg', 'old');
  assert.equal(await (await f.request('customer-releases/mac/assets/customer.dmg')).text(), 'new');
  f.files.set(
    'desktop/customer-releases/mac/versions/v1.2.3/assets/latest-mac.yml',
    'version: 1.2.3\npath: Aglit.Customer-1.2.3-mac-arm64.zip\n'
  );
  f.publishCustomer();
  f.files.set('desktop/customer-releases/mac/latest-mac.yml', 'wrong latest');
  const manifest = await (await f.request('customer-releases/mac/latest-mac.yml')).text();
  assert.match(manifest, /\/desktop\/customer-releases\/mac\/versions\/v1\.2\.3\/assets\/Aglit\.Customer-1\.2\.3-mac-arm64\.zip/);
  assert.doesNotMatch(manifest, /\/desktop\/releases\//);
  assert.equal((await f.request('customer-releases/mac/latest-mac.yml', true, 'HEAD')).status, 200);
});


test('customer multipart manifest cannot request fleet or another asset part', async () => {
  for (const foreignKey of ['desktop/releases/mac/assets/fleet.parts/000000', 'desktop/customer-releases/mac/assets/another.dmg.parts/000000', 'desktop/customer-releases/mac/assets/customer.dmg.parts/../secret']) {
    const f = fixture();
    f.files.set('desktop/customer-releases/mac/assets/customer.dmg.parts/manifest.json', JSON.stringify({ partCount: 1, partKeys: [foreignKey] }));
    assert.equal((await f.request('customer-releases/mac/assets/customer.dmg')).status, 404);
    assert.ok(!f.reads.includes(foreignKey));
  }
});


test('valid customer multipart bytes stream from their own asset directory', async () => {
  const f = fixture();
  const prefix = 'desktop/customer-releases/mac/assets/customer.dmg.parts/';
  f.files.set(prefix + 'manifest.json', JSON.stringify({ partCount: 2, partKeys: [prefix + '000000', prefix + '000001'] }));
  f.files.set(prefix + '000000', 'ab');
  f.files.set(prefix + '000001', 'cd');
  const response = await f.request('customer-releases/mac/assets/customer.dmg');
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'abcd');
});


test('versioned customer assets stay frozen while latest assets change', async () => {
  const f = fixture();
  f.files.set('desktop/customer-releases/mac/assets/customer-installer.json', 'new-latest');
  f.files.set('desktop/customer-releases/mac/versions/v1.2.3/assets/customer-installer.json', 'frozen');
  assert.equal(await (await f.request('customer-releases/mac/versions/v1.2.3/assets/customer-installer.json')).text(), 'frozen');
  assert.equal((await f.request('customer-releases/mac/versions/v1.2.4/assets/customer-installer.json')).status, 404);
  assert.equal((await f.request('customer-releases/mac/versions/v1.2.3/assets/customer-installer.json', false)).status, 401);
});

test('invalid customer version is denied before artifact reads', async () => {
  const f = fixture();
  assert.equal((await f.request('customer-releases/mac/versions/latest/assets/customer-installer.json')).status, 400);
  assert.deepEqual(f.reads, []);
});


test('customer metadata rejects generic fleet metadata without a canonical installer', async () => {
  const f = fixture();
  f.files.set('desktop/customer-releases/mac/latest.json', f.metadata('fleet.dmg'));
  assert.equal((await f.request('customer-releases/mac')).status, 404);
});

test('customer metadata requires a schema-valid immutable manifest matching release metadata', async () => {
  const key = 'desktop/customer-releases/mac/versions/v1.2.3/assets/customer-installer.json';
  const mutations = [
    (f: ReturnType<typeof fixture>) => f.files.delete(key),
    (f: ReturnType<typeof fixture>) => f.files.set(key, '{invalid'),
    (f: ReturnType<typeof fixture>) => f.files.set(key, JSON.stringify({ ...f.installer, signed: false })),
    (f: ReturnType<typeof fixture>) => f.files.set(key, JSON.stringify({ ...f.installer, notarized: false })),
    (f: ReturnType<typeof fixture>) => f.files.set(key, JSON.stringify({ ...f.installer, unexpected: true })),
    (f: ReturnType<typeof fixture>) => f.files.set(key, JSON.stringify({ ...f.installer, sourceCommit: 'invalid' })),
    (f: ReturnType<typeof fixture>) => f.files.set(key, JSON.stringify({ ...f.installer, sha256: 'invalid' })),
    (f: ReturnType<typeof fixture>) => f.files.set(key, JSON.stringify({ ...f.installer, size: 0 })),
    (f: ReturnType<typeof fixture>) => f.files.set(key, JSON.stringify({ ...f.installer, version: '2.3.4' })),
    (f: ReturnType<typeof fixture>) => f.files.set(key, JSON.stringify({ ...f.installer, fileName: 'Aglit.Customer-2.3.4-mac-arm64.dmg' })),
    ...['size', 'contentType', 'duplicate', 'manifest'].map(field => (f: ReturnType<typeof fixture>) => {
      const release = f.customerMetadata();
      if (field === 'size') release.assets[0].size = 4;
      if (field === 'contentType') release.assets[0].contentType = 'application/octet-stream';
      if (field === 'duplicate') release.assets.push(release.assets[0]);
      if (field === 'manifest') release.assets = release.assets.filter((asset: { name: string }) => asset.name !== 'customer-installer.json');
      f.files.set('desktop/customer-releases/mac/latest.json', JSON.stringify(release));
    }),
  ];
  for (const mutate of mutations) {
    const f = fixture(); f.publishCustomer(); mutate(f);
    // A mutable latest copy must never rescue an absent or invalid frozen manifest.
    f.files.set('desktop/customer-releases/mac/assets/customer-installer.json', JSON.stringify(f.installer));
    assert.equal((await f.request('customer-releases/mac')).status, 404);
  }
});


test('customer updater never falls back to mutable root YAML', async () => {
  const f = fixture(); f.publishCustomer();
  f.files.set('desktop/customer-releases/mac/latest-mac.yml', 'version: 9.9.9\npath: wrong.zip\n');
  assert.equal((await f.request('customer-releases/mac/latest-mac.yml')).status, 404);
  assert.ok(!f.reads.includes('desktop/customer-releases/mac/latest-mac.yml'));
});
