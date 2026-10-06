const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
function load(name, dependencies = {}) {
  const source = fs.readFileSync(path.join(__dirname, name + '.ts'), 'utf8');
  const exports = {};
  const context = { exports, process, URL, Buffer, console, require: id => dependencies[id] ?? require(id) };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context);
  return exports;
}
const engine = load('managed-autologin');
const policy = { enabled: true, userEmails: ['alice@example.test'], workspaceIds: ['workspace-a'], origins: ['https://login.example.test'], allowSubmit: false, expiresAt: '2099-01-01T00:00:00Z' };
const store = () => ({ deviceId: 'device-a', accounts: { 'service@example.test': { autofill: { ...policy }, providers: { 'https://login.example.test': { password: 'synthetic-secret' } } } } });
const scope = { userEmail: 'alice@example.test', workspaceId: 'workspace-a' };
function select(payload = store(), userScope = scope, submit = false, deviceId = 'device-a', origin = 'https://login.example.test') {
  return engine.selectAutologinCredential(payload, deviceId, userScope, 'service@example.test', origin, submit);
}
test('selects only an exact scoped origin credential', () => { assert.equal(select().password, 'synthetic-secret'); assert.equal(select(undefined, scope, false, 'other-device'), null); });
test('denies user/workspace switching, substring domains, denied/expired policy and submission without consent', () => {
  assert.equal(select(undefined, { ...scope, userEmail: 'bob@example.test' }), null);
  assert.equal(select(undefined, { ...scope, workspaceId: 'workspace-b' }), null);
  assert.equal(select(undefined, scope, true), null);
  assert.equal(select(undefined, scope, false, 'device-a', 'https://login.example.test.evil.test'), null);
  for (const change of [{ enabled: false }, { expiresAt: '2000-01-01' }, { expiresAt: 'invalid' }, { origins: ['*.example.test'] }]) {
    const data = store(); Object.assign(data.accounts['service@example.test'].autofill, change); assert.equal(select(data), null);
  }
});
test('duplicate and legacy unscoped credentials are denied', () => {
  const data = store(); data.accounts.second = { ...data.accounts['service@example.test'], email: 'service@example.test' }; assert.equal(select(data), null);
  delete data.accounts.second; delete data.accounts['service@example.test'].autofill; assert.equal(select(data), null);
});
test('authenticated saved session required; task metadata and API-key identities do not grant credentials', () => {
  assert.equal(engine.autologinScope({ workspaceId: 'workspace-a', requestedByEmail: 'alice@example.test' }), null);
  assert.equal(engine.autologinScope({ workspaceId: 'workspace-a', remoteAuth: { authMode: 'api_key', userEmail: 'alice@example.test' } }), null);
  assert.equal(engine.autologinScope({ workspaceId: 'workspace-a', remoteAuth: { authMode: 'email', userEmail: 'Alice@example.test' } }).userEmail, scope.userEmail);
});
test('only exact HTTPS origin inputs are accepted', () => {
  assert.equal(engine.exactHttpsOrigin('https://login.example.test'), 'https://login.example.test');
  for (const value of ['http://login.example.test', 'https://user:password@login.example.test', 'https://login.example.test/path', 'https://login.example.test?query', 'https://login.example.test.', 'google']) assert.equal(engine.exactHttpsOrigin(value), null);
});
test('real two-tab bridge rechecks authority in a stable queue and strips native response data', async () => {
  const servicePath = path.resolve(__dirname, '../../../../core/browser/chrome-extension-service.ts');
  const ast = ts.createSourceFile(servicePath, fs.readFileSync(servicePath, 'utf8'), ts.ScriptTarget.Latest, true);
  const methods = [];
  function visit(node) { if (ts.isMethodDeclaration(node) && ['transferGoogleAppPassword', 'isSafeNativeMessageRetry'].includes(node.name.getText(ast))) methods.push(node.getText(ast)); ts.forEachChild(node, visit); }
  visit(ast);
  const exports = {};
  vm.runInNewContext(ts.transpileModule('exports.Bridge = class {' + methods.join('\n') + '};', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { exports });
  const bridge = new exports.Bridge(), order = [];
  let sent = 0, allowed = true;
  bridge.ensureAvailable = async () => true;
  bridge.runSerializedTabOperation = async (tab, _action, work) => { order.push(tab); return work(); };
  bridge.sendNativeMessage = async payload => {
    sent++; assert.equal(Object.keys(payload).includes('value'), false);
    return { ok: true, filledPassword: true, submitted: true, value: 'must-not-return' };
  };
  const options = { sourceTabId: 20, tabId: 10, username: 'service@example.test', senderEmail: 'team@example.test' };
  const result = await bridge.transferGoogleAppPassword(options, async () => allowed);
  assert.equal(result.success, true); assert.deepEqual(order, [10, 20]); assert.equal(sent, 1);
  assert.equal(JSON.stringify(result).includes('must-not-return'), false); assert.equal(result.submitted, undefined);
  bridge.runSerializedTabOperation = async (_tab, _action, work) => { allowed = false; return work(); };
  assert.equal((await bridge.transferGoogleAppPassword(options, async () => allowed)).success, false); assert.equal(sent, 1);
  assert.equal(bridge.isSafeNativeMessageRetry({ type: 'googleAppPasswordTransfer' }), false);
});

test('real bridge method rechecks authority in the tab queue and never replays credentials', async () => {
  const servicePath = path.resolve(__dirname, '../../../../core/browser/chrome-extension-service.ts');
  const ast = ts.createSourceFile(servicePath, fs.readFileSync(servicePath, 'utf8'), ts.ScriptTarget.Latest, true);
  const methods = [];
  function visit(node) { if (ts.isMethodDeclaration(node) && ['autofillManagedLogin', 'isSafeNativeMessageRetry'].includes(node.name.getText(ast))) methods.push(node.getText(ast)); ts.forEachChild(node, visit); }
  visit(ast);
  const code = 'exports.Bridge = class { ' + methods.join('\n') + ' };';
  const exports = {}; vm.runInNewContext(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, { exports });
  const bridge = new exports.Bridge(); let sent = 0, allowed = true;
  bridge.ensureAvailable = async () => true;
  bridge.runSerializedTabOperation = async (_tab, _action, work) => { allowed = false; return work(); };
  bridge.sendNativeMessage = async () => { sent++; return { ok: true, password: 'secret', submitted: true }; };
  const options = { tabId: 42, origin: 'https://login.example.test', username: 'alice', password: 'synthetic-secret', submit: true };
  assert.equal((await bridge.autofillManagedLogin(options, () => allowed)).success, false); assert.equal(sent, 0);
  allowed = true; bridge.runSerializedTabOperation = async (_tab, _action, work) => work();
  assert.equal((await bridge.autofillManagedLogin(options, () => allowed)).success, true); assert.equal(sent, 1);
  assert.equal(bridge.isSafeNativeMessageRetry({ type: 'credentialAutofill' }), false);
});
