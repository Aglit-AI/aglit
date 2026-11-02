const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../../../../../..');
const esbuild = require('esbuild');

test('Aglit selects the explicit account model through Codex instead of agent defaults', async () => {
  const fixture = { exports: {} };
  let owner = true;
  const sandbox = {
    module: fixture, exports: fixture.exports, URL, Buffer, AbortController, setTimeout, clearTimeout,
    fetch: async () => Response.json({ object: 'list', default_model: 'gpt-6.1-sol', data: [
      { id: 'gpt-6.1-sol', owned_by: 'codex' },
      { id: 'gpt-4.1', owned_by: 'copilot' },
      { id: 'grok-build', owned_by: 'grok' },
    ] }),
    require(name) {
      if (name === '@aglit-ai/types') return require(path.join(root, 'packages/types/dist/provider-types.js'));
      if (name === '@aglit-ai/runtime-api/provider/account-model') return require(path.join(root, 'packages/runtime-api/provider/account-model.cjs'));
      throw Error('Unexpected dependency');
    },
  };
  vm.runInNewContext(esbuild.transformSync(fs.readFileSync(path.join(__dirname, 'customer-model-catalog.ts'), 'utf8'), {
    loader: 'ts', format: 'cjs',
  }).code, sandbox);
  const api = fixture.exports, lifetime = new AbortController();
  const close = api.mountCustomerModelCatalog({
    environment: { AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:12345/v1', AGLIT_PROXY_DUMMY_TOKEN: 'fixture' },
    signal: lifetime.signal, assertOwner: async () => { if (!owner) throw Error('Owner changed'); },
  });
  try {
    assert.equal(JSON.stringify(await api.resolveCustomerHarnessSelection({ provider: 'aglit', model: 'gpt-4.1' })), JSON.stringify({ provider: 'codex', model: 'gpt-4.1' }));
    assert.equal((await api.resolveCustomerHarnessSelection({ provider: 'aglit', model: 'grok-build' })).model, 'grok-build');
    for (const model of [undefined, 'smart-auto', 'auto']) {
      assert.equal((await api.resolveCustomerHarnessSelection({ provider: 'aglit', model })).model, 'gpt-6.1-sol');
    }
    await assert.rejects(api.resolveCustomerHarnessSelection({ provider: 'aglit', model: 'missing-model' }));
    await assert.rejects(api.resolveCustomerHarnessSelection({ provider: 'claude', model: 'gpt-4.1' }));
    owner = false;
    await assert.rejects(api.resolveCustomerHarnessSelection({ provider: 'aglit', model: 'gpt-4.1' }));
  } finally { close(); lifetime.abort(); }
});
