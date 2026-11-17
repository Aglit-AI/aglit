const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const source = readFileSync(`${__dirname}/useRemoteAppBootstrap.tsx`, 'utf8');
const tree = ts.createSourceFile('bootstrap.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let handler, committedEffect;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'handleLoginSuccess') handler = node.initializer.arguments[0];
  if (ts.isCallExpression(node) && node.expression.getText(tree) === 'useEffect' && node.arguments[0]?.getText(tree).includes('loginRecheckPending')) committedEffect = node.arguments[0];
  ts.forEachChild(node, visit);
}
visit(tree);
assert.ok(handler);
function compile(node, name) {
  return ts.transpileModule(`exports.${name} = ${node.getText(tree)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
}
function setup() {
  let attempts = 0;
  const updates = {};
  const context = {
    exports: {}, window: { location: { href: 'https://server.example.test/' } },
    setHasOAuthCallbackFailed() {}, invalidateRemoteUserDeviceListCache() {},
    useRemoteScopeStore: { getState: () => ({ bumpCacheEpoch() {} }) },
    rootPublicDevicesAuthMissingRef: { current: true },
    getRemoteHeaderDeviceIdFromPayload: () => null,
    remoteHeaderSelectedDeviceId: null, deviceId: null, remoteUserDeviceNameById: {},
    resolveRemoteWorkspaceLoginRedirect: () => null,
    setShowLoginDialog: value => { updates.dialog = value; },
    setShowTwoFactorPage: value => { updates.twoFactor = value; },
    setIsAuthenticated() {}, setRemoteRuntimeAuthReady() {}, setIsInitializing() {},
    setLoginRecheckPending: value => { updates.pending = value; },
    runAuthCheck: () => { attempts += 1; },
    runAuthCheckRef: { current: () => { attempts += 1; } },
    loginRecheckPending: true, showLoginDialog: true, showTwoFactorPage: false,
  };
  vm.runInNewContext(compile(handler, 'completeLogin'), context);
  return { context, updates, attempts: () => attempts };
}
test('login completion closes the dialog without invoking its stale authentication callback', () => {
  const { context, updates, attempts } = setup();
  context.exports.completeLogin();
  assert.equal(updates.dialog, false);
  assert.equal(attempts(), 0, 'authentication must wait for the closed-dialog render');
  assert.equal(updates.pending, true);
});
test('the committed login recheck waits for dialogs and uses the latest authentication callback once', () => {
  assert.ok(committedEffect, 'login completion has a committed-state recheck');
  const { context, updates, attempts } = setup();
  vm.runInNewContext(compile(committedEffect, 'afterCommit'), context);
  context.exports.afterCommit();
  assert.equal(attempts(), 0);
  context.showLoginDialog = false;
  context.showTwoFactorPage = true;
  context.exports.afterCommit();
  assert.equal(attempts(), 0, 'device verification is not bypassed');
  context.showTwoFactorPage = false;
  context.exports.afterCommit();
  assert.equal(attempts(), 1);
  assert.equal(updates.pending, false);
  context.loginRecheckPending = false;
  context.exports.afterCommit();
  assert.equal(attempts(), 1);
});
