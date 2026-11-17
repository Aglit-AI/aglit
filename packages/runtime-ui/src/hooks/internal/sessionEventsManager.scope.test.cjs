const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function fixture() {
  const compile = source => ts.transpileModule(source.replaceAll('import.meta', '({})'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compile(readFileSync(join(__dirname, 'sessionEventsManager.ts'), 'utf8')), {
    exports,
    require(name) {
      return name === './asyncSubscriptionClaims'
        ? { AsyncSubscriptionClaims: class {} }
        : {};
    },
  });
  const manager = exports.sessionEventsManager;
  manager.sessions.set('agle-chat', { employeeId: 'agle', scope: { deviceId: 'agle' } });
  manager.sessions.set('brian-chat', { employeeId: 'brian', scope: { deviceId: 'brian' } });
  manager.sessions.set('page-chat', { employeeId: 'brian' });
  manager.forceReconnect = async id => { reconnected.push(id); };
  const reconnected = [];
  const storePath = join(__dirname, '../../stores/sessionStreamingStore.ts');
  const source = ts.createSourceFile(storePath, readFileSync(storePath, 'utf8'), ts.ScriptTarget.Latest, true);
  const declarations = source.statements.filter(ts.isVariableStatement).filter(statement =>
    statement.declarationList.declarations.some(declaration =>
      ['buildRemoteScopeSignature', 'subscribeRemoteScopeChanges'].includes(declaration.name.getText(source))
    )
  );
  assert.equal(declarations.length, 2);
  let onChange;
  let state = { enabled: true, cacheEpoch: 0, authReady: true, deviceId: 'agle',
    activeContext: { authenticatedEmail: 'allen@aglit.ai' } };
  const context = {
    useRemoteScopeStore: {
      getState: () => state,
      subscribe: callback => { onChange = callback; },
    },
    useSessionStreamingStore: { getState: () => ({ clearAll() {} }) },
    sseSubscriptionManager: { forceReconnectForScopeChange() {} },
    sessionEventsManager: manager,
  };
  vm.runInNewContext(compile(declarations.map(declaration => declaration.getText(source)).join('\n') +
    '\nsubscribeRemoteScopeChanges();'), context);
  return {
    reconnected,
    block: id => manager.blockedHttpSessions.add(id),
    update(patch) {
      state = { ...state, ...patch };
      onChange(state);
    },
  };
}

test('selected-device navigation keeps open chat streams attached to their original devices', () => {
  const f = fixture();
  f.update({ deviceId: 'brian', authReady: false, activeContext: null });
  f.update({ authReady: true, activeContext: { authenticatedEmail: 'allen@aglit.ai' } });
  assert.deepEqual(f.reconnected, ['page-chat', 'page-chat']);
});

test('reauthentication recovers only blocked streams for the verified computer', () => {
  const f = fixture();
  f.block('agle-chat');
  f.block('brian-chat');
  f.update({ deviceId: 'brian', authReady: false });
  f.reconnected.length = 0;
  f.update({ authReady: true });
  assert.deepEqual(f.reconnected, ['brian-chat', 'page-chat']);
});

test('account invalidation still reconnects every stream', () => {
  const f = fixture();
  f.update({ cacheEpoch: 1, authReady: false });
  assert.deepEqual(f.reconnected, ['agle-chat', 'brian-chat', 'page-chat']);
});
