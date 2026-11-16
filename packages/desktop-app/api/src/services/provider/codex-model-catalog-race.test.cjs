const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '../../../../../..');

function fixture() {
  const requests = [];
  const modules = new Map();
  const sandbox = {
    URL, Buffer, AbortController, setTimeout, clearTimeout,
    fetch: (url, options) => new Promise((resolve, reject) => {
      requests.push({ connection: options.headers['x-aglit-model-connection-id'], resolve, reject });
    }),
  };
  const context = vm.createContext(sandbox);
  function load(name) {
    if (modules.has(name)) return modules.get(name).exports;
    const module = { exports: {} };
    modules.set(name, module);
    const code = esbuild.transformSync(fs.readFileSync(path.join(__dirname, name + '.ts'), 'utf8'), {
      loader: 'ts', format: 'cjs',
    }).code;
    const run = vm.runInContext('(function(module,exports,require){' + code + '\n})', context);
    run(module, module.exports, dependency => {
      if (dependency === '@aglit-ai/types') return require(path.join(root, 'packages/types/dist/provider-types.js'));
      if (dependency === '@aglit-ai/runtime-api/provider/account-model') return require(path.join(root, 'packages/runtime-api/provider/account-model.cjs'));
      if (dependency === './customer-model-catalog') return load('customer-model-catalog');
      throw Error('Unexpected dependency: ' + dependency);
    });
    return module.exports;
  }
  const catalog = load('customer-model-catalog');
  const compat = load('codex-model-compat');
  const lifetime = new AbortController();
  const close = catalog.mountCustomerModelCatalog({
    environment: { AGLIT_LOCAL_MODEL_PROXY_BASE_URL: 'http://127.0.0.1:12345/v1', AGLIT_PROXY_DUMMY_TOKEN: 'fixture' },
    signal: lifetime.signal, assertOwner: async () => {},
  });
  async function start(connection) {
    const count = requests.length;
    const promise = catalog.readCustomerModelCatalog(connection);
    await new Promise(setImmediate);
    assert.equal(requests.length, count + 1);
    return { promise, request: requests.at(-1) };
  }
  const response = model => Response.json({ object: 'list', default_model: model,
    data: [{ id: model, owned_by: 'codex' }] });
  return { catalog, compat, requests, start, response, close };
}

test('a concurrent catalog refresh cannot reject another request already admitted on its own catalog', async () => {
  const f = fixture();
  try {
    const a = await f.start('account-a');
    a.request.resolve(f.response('gpt-6.1-sol'));
    const admitted = await a.promise;
    const b = await f.start('account-b');
    try {
      assert.equal(f.compat.normalizeCodexCompatibleModel('codex', 'gpt-6.1-sol', admitted), 'gpt-6.1-sol');
    } finally {
      b.request.resolve(f.response('gpt-6-sol'));
      await b.promise;
    }
    assert.equal(f.compat.normalizeCodexCompatibleModel('codex', 'default', admitted), 'gpt-6.1-sol');
    assert.throws(() => f.compat.normalizeCodexCompatibleModel('codex', 'gpt-6-sol', admitted),
      /Selected model is unavailable/);
  } finally { f.close(); }
});

test('a failed refresh does not erase another request catalog or grant its models', async () => {
  const f = fixture();
  try {
    const a = await f.start('account-a');
    a.request.resolve(f.response('gpt-6.1-sol'));
    const admitted = await a.promise;
    const b = await f.start('account-b');
    b.request.reject(Error('temporary broker failure'));
    await assert.rejects(b.promise, /catalog unavailable/);
    assert.equal(f.compat.normalizeCodexCompatibleModel('codex', 'gpt-6.1-sol', admitted), 'gpt-6.1-sol');
    assert.throws(() => f.compat.normalizeCodexCompatibleModel('codex', 'gpt-6-sol', admitted),
      /Selected model is unavailable/);
    assert.equal(f.compat.normalizeCodexCompatibleModel('codex', 'gpt-6.1-sol'), 'gpt-6.1-sol');
    assert.throws(() => f.compat.normalizeCodexCompatibleModel('codex', 'default'),
      /catalog unavailable/);
  } finally { f.close(); }
});

test('pinned Codex execution preserves its model without waiting for catalog discovery', async () => {
  const f = fixture();
  try {
    for (const model of ['gpt-6.1-sol', 'gpt-6.1-terra', 'account-specific-model']) {
      const selection = await f.catalog.resolveCustomerHarnessSelection({
        provider: 'codex', model, connectionId: 'original-account',
      });
      assert.equal(selection.provider, 'codex');
      assert.equal(selection.accountProvider, 'codex');
      assert.equal(selection.model, model);
      assert.equal(f.compat.normalizeCodexCompatibleModel('codex', model), model);
    }
    assert.equal(f.requests.length, 0);
  } finally { f.close(); }
});

test('reads for the same connection share one in-flight request and unmount invalidates it', async () => {
  const f = fixture();
  const a = await f.start('account-a');
  const duplicate = f.catalog.readCustomerModelCatalog('account-a');
  assert.equal(f.requests.length, 1);
  f.close();
  a.request.resolve(f.response('gpt-6.1-sol'));
  await assert.rejects(a.promise, /catalog unavailable/);
  await assert.rejects(duplicate, /catalog unavailable/);
  assert.equal(f.catalog.hasCustomerModelCatalog(), false);
});

test('Codex launch sanitizes model arguments against the invocation account', async () => {
  const f = fixture();
  try {
    const account = await f.start('account-a');
    account.request.resolve(f.response('account-specific-model'));
    const admitted = await account.promise;
    const { createCodexSystemAdapter } = require(path.join(root, 'packages/runtime-api/provider/codex-node-adapter.cjs'));
    const Adapter = createCodexSystemAdapter(f.compat);
    const adapter = new Adapter();
    const options = {
      normalizeCodexModel: model => f.compat.normalizeCodexCompatibleModel('codex', model, admitted),
    };

    assert.ok(adapter.sanitizeArgs(['--model', 'account-specific-model'], 'test', options)
      .cliArgs.includes('account-specific-model'));
    assert.ok(adapter.sanitizeArgs(['--model=default'], 'test', options)
      .cliArgs.includes('--model=account-specific-model'));
    assert.throws(() => adapter.sanitizeArgs(['--model=gpt-6.1-sol'], 'test', options),
      /Selected model is unavailable/);
  } finally { f.close(); }
});
