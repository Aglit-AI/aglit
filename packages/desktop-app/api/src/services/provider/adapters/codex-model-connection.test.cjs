const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const moduleFixture = { exports: {} };
vm.runInNewContext(require('esbuild').transformSync(fs.readFileSync(path.join(__dirname, 'codex-model-connection.ts'), 'utf8'), {
  loader: 'ts', format: 'cjs',
}).code, { module: moduleFixture, exports: moduleFixture.exports });
const { resolveCodexModelConnection: select } = moduleFixture.exports;
const publicConnection = { AGLIT_PUBLIC_API_ACCESS_TOKEN: 'fixture-public', AGLIT_PUBLIC_MODEL_PROXY_BASE_URL: 'https://example.test/v1' };

test('selected local connection never falls back to configured public credentials', () => {
  for (const local of [{ AGLIT_PREFER_LOCAL_MODEL_PROXY: '1' },
    { AGLIT_PROXY_DUMMY_TOKEN: 'fixture-local' },
    { AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:1234/v1' }]) {
    assert.throws(() => select({ ...publicConnection, ...local }), /Selected Codex model connection is unavailable/);
  }
  const selected = select({ ...publicConnection, AGLIT_PROXY_DUMMY_TOKEN: 'fixture-local',
    AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:1234/v1' });
  assert.equal(selected.local, true);
  assert.equal(selected.token, 'fixture-local');
  assert.equal(selected.baseUrl, 'http://127.0.0.1:1234/v1');
});

test('missing endpoints never synthesize a public or loopback endpoint', () => {
  for (const env of [{}, { AGLIT_PUBLIC_API_ACCESS_TOKEN: 'fixture' },
    { AGLIT_PROXY_DUMMY_TOKEN: 'fixture' }]) assert.throws(() => select(env));
  assert.equal(select(publicConnection).baseUrl, publicConnection.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL);
});
