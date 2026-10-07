const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const ts = require('typescript');

// Execute the production callbacks, including their ordering of ref updates.
const source = fs.readFileSync(path.join(__dirname, '../App.tsx'), 'utf8');
const ast = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function callback(name) {
  let result;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) {
      result = node.initializer.arguments[0].getText(ast);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(result, `production callback ${name} exists`);
  return ts.transpileModule(`(${result})`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
}
function switchEmployee(session) {
  const ref = current => ({ current });
  const cleared = [], repairs = [], reloads = [];
  let selected = 'A';
  const context = vm.createContext({
    activeRemoteDeviceIdRef: ref('A'),
    remoteSessionIdRef: ref('session-A'), remoteSessionTokenRef: ref('token-A'),
    derivedAesKeyRef: ref('aes-A'),
    encryptionKeysRef: ref({ privateKeyBase64: 'client-key', serverPublicKeyBase64: 'server-A' }),
    remoteSessionByDeviceRef: ref(session ? { B: session } : {}),
    scopedChatTargetRef: ref({ deviceId: 'A', agentId: 'agent-A' }),
    useMobileRemoteSelectionStore: { getState: () => ({ selectedDeviceId: selected }) },
    isMobileEmployeeRouteTargetChange: (route, old) => route.deviceId !== old.deviceId,
    resolveMobileEmployeeRouteAgentId: route => route.agentId,
    normalizeDurableMobileChatSessionId: id => id || null,
    setScopedChatTarget() {}, persistScopedMobileChatTarget() {}, setNotificationChatTarget() {},
    setRemoteSelection: ({ deviceId }) => { selected = deviceId; },
    setActiveRemoteDeviceId() {}, setRemoteSessionCookieResetKey() {},
    setWebViewReloadKey: () => reloads.push(true), chatWebViewRef: ref(null),
    injectMobileWebViewBridgeRepair: () => repairs.push(true),
    deriveAESKey: (_privateKey, serverKey) => `aes:${serverKey}`,
    SecureStore: { setItemAsync: async () => {}, deleteItemAsync: async key => { cleared.push(key); } },
    ACTIVE_REMOTE_DEVICE_STORAGE_KEY: 'device', ENCRYPTION_KEYS_STORAGE_KEY: 'keys',
    REMOTE_SESSION_ID_STORAGE_KEY: 'session', REMOTE_SESSION_TOKEN_STORAGE_KEY: 'token',
    console,
  });
  context.applyRemoteSessionForDevice = vm.runInContext(callback('applyRemoteSessionForDevice'), context);
  const routeChanged = vm.runInContext(callback('handleMobileRemoteRouteChanged'), context);
  routeChanged({ deviceId: 'B', agentId: 'agent-B', view: 'chat', mode: 'text' });
  return { context, cleared, repairs, reloads, selected };
}

test('uncached employee switch clears previous session and encryption binding without reloading or replaying the old bridge', () => {
  const { context, cleared, repairs, reloads, selected } = switchEmployee(null);
  assert.equal(selected, 'B');
  assert.equal(context.activeRemoteDeviceIdRef.current, 'B');
  assert.equal(context.remoteSessionIdRef.current, null);
  assert.equal(context.remoteSessionTokenRef.current, null);
  assert.equal(context.derivedAesKeyRef.current, null);
  assert.equal(context.encryptionKeysRef.current.privateKeyBase64, 'client-key');
  assert.equal(context.encryptionKeysRef.current.serverPublicKeyBase64, undefined);
  assert.deepEqual(cleared.sort(), ['session', 'token']);
  assert.equal(repairs.length + reloads.length, 0);
});
test('cached employee switch binds only the selected employee credentials and keeps the current WebView', () => {
  const { context, repairs, reloads } = switchEmployee({ sessionId: 'session-B', sessionToken: 'token-B', serverPublicKey: 'server-B' });
  assert.equal(context.remoteSessionIdRef.current, 'session-B');
  assert.equal(context.remoteSessionTokenRef.current, 'token-B');
  assert.equal(context.derivedAesKeyRef.current, 'aes:server-B');
  assert.equal(repairs.length + reloads.length, 0);
});
