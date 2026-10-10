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
  return { reads, files, env, request, metadata };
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
  f.files.set('desktop/customer-releases/mac/latest.json', f.metadata('customer.dmg'));
  const customer = (await (await f.request('customer-releases/mac')).json()) as any;
  assert.equal(customer.assetName, 'customer.dmg');
  assert.equal(
    customer.downloadUrl,
    '/api/users/me/desktop/customer-releases/mac/assets/customer.dmg'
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
    'desktop/customer-releases/mac/latest-mac.yml',
    'version: 1.2.3\npath: customer.zip\n'
  );
  f.files.set('desktop/customer-releases/mac/latest.json', f.metadata('customer.zip'));
  const manifest = await (await f.request('customer-releases/mac/latest-mac.yml')).text();
  assert.match(manifest, /\/desktop\/customer-releases\/mac\/assets\/customer.zip/);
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
