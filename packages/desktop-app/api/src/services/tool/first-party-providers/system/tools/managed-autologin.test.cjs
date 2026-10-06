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
test('generated transfer requires both exact origins and persisted user/workspace/device policy', () => {
  const data = { deviceId: 'device-a', accounts: { 'service@example.test': { autofill: {
    enabled: true, userEmails: ['alice@example.test'], workspaceIds: ['workspace-a'],
    origins: ['https://myaccount.google.com', 'https://mail.google.com'], expiresAt: '2099-01-01',
  } } } };
  const userScope = { userEmail: 'alice@example.test', workspaceId: 'workspace-a' };
  const check = (payload = data, device = 'device-a', scoped = userScope) =>
    engine.allowsGoogleAppPasswordTransfer(payload, device, scoped, 'service@example.test');
  assert.equal(check(), true); assert.equal(check(data, 'device-b'), false);
  assert.equal(check(data, 'device-a', { ...userScope, userEmail: 'bob@example.test' }), false);
  assert.equal(check(data, 'device-a', { ...userScope, workspaceId: 'workspace-b' }), false);
  for (const change of [{ enabled: false }, { expiresAt: '2000-01-01' },
    { origins: ['https://accounts.google.com'] }, { origins: ['https://myaccount.google.com', 'https://mail.google.com.evil.test'] }]) {
    const copy = JSON.parse(JSON.stringify(data)); Object.assign(copy.accounts['service@example.test'].autofill, change);
    assert.equal(check(copy), false);
  }
  data.accounts.duplicate = { ...data.accounts['service@example.test'], email: 'service@example.test' };
  assert.equal(check(), false);
});

test('actual generated transfer adapter rejects missing scope/ownership and rechecks queued authority', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-generated-transfer-'));
  const original = { ...process.env };
  let calls = 0, owned = true, queuedMutation;
  const session = { workspaceId: 'workspace-a', remoteAuth: { authMode: 'user', userEmail: 'alice@example.test' } };
  const data = { deviceId: 'device-a', accounts: { 'service@example.test': { autofill: {
    enabled: true, userEmails: ['alice@example.test'], workspaceIds: ['workspace-a'],
    origins: ['https://myaccount.google.com', 'https://mail.google.com'], expiresAt: '2099-01-01',
  } } } };
  class Storage { getFullFilePath() { return path.join(root, 'session.json'); } }
  class Bridge { async transferGoogleAppPassword(options, authorize) {
    calls++; if (queuedMutation) queuedMutation();
    return { success: await authorize(), filledPassword: await authorize(), value: 'must-not-return' };
  } }
  class Base { get name() { return 'p1_passwords'; } createErrorResult(text) { return { isError: true, content: [{ type: 'text', text }] }; } }
  const deps = { tsyringe: { container: { resolve: Type => Type === 'BrowserService' ? { hasOwnedExtensionTarget: async () => owned } : new Type() } },
    '@aglit-ai/types/device-registration': {}, '../../../../core/file-storage-manager': { FileStorageManager: Storage },
    '../../../../core/browser/chrome-extension-service': { ChromeExtensionService: Bridge },
    '../../../../workspace/workspace-service': {}, '../../../../devices/registered-device-service': {}, './workspace-scope': {},
    '../../../../../../../../public-api/src/worker/registered-device-catalog.json': {}, '../../../../../utils/path-manager': {},
    '../../base-tool': { BaseTool: Base }, './managed-autologin': engine };
  const save = () => { fs.writeFileSync(path.join(root, 'session.json'), JSON.stringify(session)); fs.writeFileSync(path.join(root, 'accounts.json'), JSON.stringify(data)); };
  try {
    save(); process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'device-a'; process.env.AGLIT_MANAGED_DEVICE_ACCOUNTS_FILE = path.join(root, 'accounts.json');
    const tool = new (load('passwords-tool', deps).PasswordsTool)();
    const args = { action: 'transfer_google_app_password', website: 'https://mail.google.com', username: 'service@example.test',
      sender_email: 'team@example.test', tab_id: 20, source_tab_id: 10 };
    const context = { agentId: 'agent', sessionId: 'session' };
    assert.equal((await tool.execute({ ...args, selector: '#secret' }, context)).isError, true);
    assert.equal((await tool.execute({ ...args, action: 'autofill' }, context)).isError, true);
    assert.equal((await tool.execute(args))._meta.result.success, false);
    assert.equal((await tool.execute({ ...args, source_tab_id: 20 }, context))._meta.result.success, false);
    owned = false; assert.equal((await tool.execute(args, context))._meta.result.success, false); assert.equal(calls, 0);
    owned = true;
    const success = await tool.execute(args, context);
    assert.equal(success._meta.result.success, true); assert.equal(success._meta.result.submitted, false);
    assert.equal(JSON.stringify(success).includes('must-not-return'), false);
    queuedMutation = () => { session.remoteAuth.userEmail = 'bob@example.test'; save(); };
    assert.equal((await tool.execute(args, context))._meta.result.success, false);
    assert.equal((await tool.execute(args, context))._meta.result.success, false); assert.equal(calls, 2);
  } finally { process.env = original; fs.rmSync(root, { recursive: true, force: true }); }
});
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
test('actual PasswordsTool accepts runtime-dispatched calls and returns scoped, cancellable, safe outcomes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-autologin-test-'));
  const original = { ...process.env };
  let io = 0, calls = 0;
  const session = { workspaceId: 'workspace-a', remoteAuth: { authMode: 'user', userEmail: 'alice@example.test' } };
  class Storage { getFullFilePath() { return path.join(root, 'session.json'); } }
  class Bridge { async autofillManagedLogin(options, authorize) { assert.equal(authorize(), true); calls++; assert.equal(options.password, 'synthetic-secret'); return { success: true, filledPassword: true, submitted: options.submit, password: 'must-not-return' }; } }
  class Base { get name() { return 'p1_passwords'; } createErrorResult(text) { return { isError: true, content: [{ type: 'text', text }] }; } }
  const deps = {
    tsyringe: { container: { resolve: Type => new Type() } },
    '@aglit-ai/types/device-registration': {},
    '../../../../core/file-storage-manager': { FileStorageManager: Storage },
    '../../../../core/browser/chrome-extension-service': { ChromeExtensionService: Bridge },
    '../../../../workspace/workspace-service': {}, '../../../../devices/registered-device-service': {},
    './workspace-scope': {}, '../../../../../../../../public-api/src/worker/registered-device-catalog.json': {},
    '../../../../../utils/path-manager': {}, '../../base-tool': { BaseTool: Base }, './managed-autologin': engine,
    fs: new Proxy(fs, { get: (target, name) => name === 'readFileSync' ? (...args) => { io++; return target.readFileSync(...args); } : target[name] }),
  };
  try {
    fs.writeFileSync(path.join(root, 'session.json'), JSON.stringify(session));
    fs.writeFileSync(path.join(root, 'accounts.json'), JSON.stringify(store()));
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'device-a'; process.env.AGLIT_MANAGED_DEVICE_ACCOUNTS_FILE = path.join(root, 'accounts.json');
    const { PasswordsTool } = load('passwords-tool', deps); const tool = new PasswordsTool();
    const args = { action: 'autofill', website: 'https://login.example.test', username: 'service@example.test', tab_id: 42 };
    const context = { id: 'execution', agentId: 'agent', sessionId: 'session' };
    assert.equal((await tool.execute({ ...args, tabId: 42 }, context)).isError, true); assert.equal(io, 0);
    for (const missingContext of [undefined, { id: 'execution' }, { ...context, agentId: undefined }, { ...context, sessionId: undefined }]) {
      assert.equal((await tool.execute(args, missingContext))._meta.result.reason, 'authenticated_credential_scope_required'); assert.equal(io, 0);
    }
    const aborted = new AbortController(); aborted.abort();
    assert.equal((await tool.execute(args, { ...context, abortSignal: aborted.signal }))._meta.result.reason, 'execution_cancelled'); assert.equal(io, 0); assert.equal(calls, 0);
    for (const approvedExecution of [undefined, false, true]) {
      const result = await tool.execute(args, { ...context, approvedExecution }); assert.equal(result._meta.result.success, true);
      assert.equal(JSON.stringify(result).includes('synthetic-secret'), false); assert.equal(JSON.stringify(result).includes('must-not-return'), false);
    }
    assert.equal(calls, 3);
    session.remoteAuth.userEmail = 'bob@example.test'; fs.writeFileSync(path.join(root, 'session.json'), JSON.stringify(session));
    const denied = await tool.execute(args, context);
    assert.equal(denied._meta.result.reason, 'credential_policy_denied'); assert.equal(calls, 3);
    assert.match(denied.content[0].text, /No usable saved credential/);
    assert.equal(denied.content[0].text.includes('credential_policy_denied'), false);
    assert.equal(denied.content[0].text.includes('synthetic-secret'), false);
    session.remoteAuth.userEmail = 'alice@example.test'; fs.writeFileSync(path.join(root, 'session.json'), JSON.stringify(session));
    assert.equal((await tool.execute({ ...args, action: 'login' }, context))._meta.result.reason, 'credential_policy_denied'); assert.equal(calls, 3);
    const data = store(); data.accounts['service@example.test'].autofill.allowSubmit = true; fs.writeFileSync(path.join(root, 'accounts.json'), JSON.stringify(data));
    assert.equal((await tool.execute({ ...args, action: 'login' }, context))._meta.result.submitted, true); assert.equal(calls, 4);
    process.env.AGLIT_E2E_GOOGLE_EMAIL = 'service@example.test'; process.env.AGLIT_E2E_GOOGLE_PASSWORD = 'legacy-synthetic';
    assert.equal((await tool.execute({ website: 'google', username: 'service@example.test' }))._meta.result.password, 'legacy-synthetic');
    const missing = await tool.execute({ website: 'google', username: 'missing@example.test' });
    assert.equal(missing._meta.result.reason, 'credential_not_configured');
    assert.match(missing.content[0].text, /No saved credential is configured/);
    assert.equal(missing.content[0].text.includes('credential_not_configured'), false);
  } finally { process.env = original; fs.rmSync(root, { recursive: true, force: true }); }
});
test('generated password contract rejects misspelled routing and missing login targets', () => {
  const yaml = require('yaml'); const Ajv = require('ajv');
  const root = path.resolve(__dirname, '../../../../../../../../..');
  const schema = yaml.parse(fs.readFileSync(path.join(root, 'packages/types/schema/tool-schemas/passwords/p1_passwords.yaml'), 'utf8')).p1_passwords;
  const validate = new Ajv({ strict: false }).compile(schema.inputSchema);
  const transfer = { action: 'transfer_google_app_password', website: 'https://mail.google.com', username: 'alice@example.test',
    tab_id: 20, source_tab_id: 10, sender_email: 'team@example.test' };
  assert.equal(validate(transfer), true);
  for (const change of [{ source_tab_id: undefined }, { sender_email: undefined }, { sender_email: 'invalid' },
    { website: 'https://mail.google.com.evil.test' }, { action: 'login' }, { source_tab_id: '10' }])
    assert.equal(validate({ ...transfer, ...change }), false);
  assert.equal(validate({ action: 'autofill', website: 'https://login.example.test', username: 'alice', tab_id: 42 }), true);
  for (const args of [{ action: 'login', website: 'https://login.example.test', username: 'alice' }, { action: 'login', website: 'https://login.example.test', username: 'alice', tabId: 42 }, { action: 'login', website: 'https://login.example.test', username: 'alice', tab_id: '42' }]) assert.equal(validate(args), false);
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
