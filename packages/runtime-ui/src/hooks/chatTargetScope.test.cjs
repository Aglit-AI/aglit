const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function load(name, state, dependencies = {}) {
  const api = {};
  const effects = [];
  vm.runInNewContext(ts.transpileModule(readFileSync(join(__dirname, name), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports: api,
    require(path) {
      if (path === 'react') return { useEffect: (fn, deps) => effects.push({ fn, deps }), useState: () => [undefined, () => {}] };
      if (path.endsWith('/remoteScopeStore')) return { useRemoteScopeStore: select => select(state) };
      if (path.endsWith('/remoteBootstrapStore')) return { useRemoteBootstrapStore: select => select(state.bootstrap ?? { remoteAuthenticated: true, remoteAccountLabel: 'allen@aglit.ai' }) };
      if (path.endsWith('/webChatDockStore')) return { useWebChatDockStore: select => select({ accountScopeKey: state.dockAccount ?? null }) };
      if (path.endsWith('/private-native-runtime')) return { isMobileNativeRuntimeView: () => false };
      if (path.endsWith('/remote-runtime')) return { getRemoteRuntime: () => ({ enabled: true, authReady: state.authReady }), hasRemoteWorkspaceContext: () => true };
      return dependencies[path] ?? {};
    },
    window: { addEventListener() {}, removeEventListener() {} },
    setTimeout, clearTimeout,
  });
  return { api, effects };
}

test('chat settings retain their account identity while the selected employee reconnects', () => {
  const state = { deviceId: 'agle', cacheEpoch: 0, authReady: true, activeContext: { authenticatedEmail: 'allen@aglit.ai' } };
  const { api } = load('useTaskQueryIdentity.ts', state);
  const before = api.useTaskQueryIdentity('agle');
  Object.assign(state, { deviceId: 'brian', authReady: false, activeContext: null });
  const after = api.useTaskQueryIdentity('agle');
  assert.equal(after.key, before.key);
  assert.equal(after.ready, true);
  assert.equal(api.useTaskQueryIdentity().ready, false, 'page-scoped queries still wait for their own authentication');
  state.cacheEpoch++;
  assert.notEqual(api.useTaskQueryIdentity('agle').key, before.key, 'account revocation still fences settings reads');
});

test('voice discovery for an open chat stays bound to its own device', async () => {
  const state = { deviceId: 'brian', cacheEpoch: 0 };
  const requests = [];
  const { api, effects } = load('useCodexVoiceAvailability.ts', state, {
    '../components/setup/model-proxy-action': { modelProxyAction: async (...args) => { requests.push(args); return { catalog_result: {} }; } },
    '../utils/selectedCatalogVoiceAvailable': { selectedCatalogVoiceAvailable: () => true },
  });
  api.useCodexVoiceAvailability('openai', undefined, 'agle-employee', null, 'agle-device');
  const before = effects.at(-1).deps;
  const dispose = effects.at(-1).fn();
  await Promise.resolve();
  assert.equal(requests[0][1], 'agle-device');
  state.deviceId = 'mike';
  api.useCodexVoiceAvailability('openai', undefined, 'agle-employee', null, 'agle-device');
  assert.deepEqual(effects.at(-1).deps, before, 'selection cannot restart the open chat voice lookup');
  api.useCodexVoiceAvailability('openai', undefined, 'mike-employee', null);
  assert.equal(effects.at(-1).deps[3], 'mike', 'the new-chat composer follows its selected recipient');
  dispose();
});

test('an unavailable selected employee cannot replace an open chat account partition', () => {
  const state = {
    cacheEpoch: 0, authReady: true,
    activeContext: { authenticatedEmail: 'allen@aglit.ai' },
    dockAccount: 'email:allen@aglit.ai',
  };
  const { api } = load('useTaskQueryIdentity.ts', state);
  const before = api.useTaskQueryIdentity('agle');
  Object.assign(state, {
    authReady: false, activeContext: null,
    bootstrap: { remoteAuthenticated: false, remoteAccountLabel: null },
  });
  const after = api.useTaskQueryIdentity('agle');
  assert.equal(after.key, before.key);
  assert.equal(after.ready, true);
  assert.equal(api.useTaskQueryIdentity().ready, false);
  state.dockAccount = null;
  assert.equal(api.useTaskQueryIdentity('agle').ready, false, 'account logout still suspends the read');
});
