const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');

function routing(catalog = null) {
  const module = { exports: {} };
  vm.runInNewContext(esbuild.transformSync(fs.readFileSync(path.join(__dirname, 'aglit-routing.ts'), 'utf8'), {
    loader: 'ts', format: 'cjs',
  }).code, { module, exports: module.exports, require(name) {
    if (name === '@aglit-ai/types') return {};
    if (name === './codex-model-compat') return {};
    if (name === './customer-model-catalog') return {
      hasCustomerModelCatalog: () => Boolean(catalog), customerModelCatalogSnapshot: () => catalog,
    };
    throw Error('Unexpected dependency: ' + name);
  } });
  return module.exports;
}

test('a concrete provider never inherits Aglit routing from device identity or a stale session', () => {
  const api = routing();
  assert.equal(api.resolveSelectedProviderRoute({ sessionProvider: 'codex' }).router, undefined);
  const selected = api.resolveSelectedProviderRoute({ requestedProvider: 'codex',
    sessionProvider: 'aglit', sessionRouter: 'aglit', sessionTransport: 'public-model-proxy' });
  assert.equal(selected.router, undefined);
  assert.equal(selected.transport, undefined);
  assert.equal(api.resolveSelectedProviderRoute({ sessionRouter: 'aglit',
    sessionTransport: 'public-model-proxy' }).transport, 'public-model-proxy');
});

test('an unavailable locked model or harness fails without switching to another candidate', () => {
  const locked = { provider: 'codex', model: 'selected', transport: 'public-model-proxy' };
  const alternatives = [{ provider: 'codex', model: 'other', transport: 'local' }];
  assert.equal(routing().resolveLockedAglitRouteCandidates(locked, alternatives, 0, []).length, 0);
  const api = routing({ models: [{ id: 'other' }] });
  assert.equal(api.resolveLockedAglitRouteCandidates(locked, alternatives, 0, ['codex']).length, 0);
  const candidates = routing({ models: [{ id: 'selected' }] })
    .resolveLockedAglitRouteCandidates(locked, alternatives, 0, ['codex']);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0], locked);
});
