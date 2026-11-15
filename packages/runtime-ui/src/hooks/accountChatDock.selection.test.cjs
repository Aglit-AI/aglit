const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const path = require('node:path');

const appPath = 'packages/runtime-ui/src/App.tsx';
const appSource = process.env.AGLIT_DOCK_BASELINE === '1'
  ? execFileSync('git', ['show', 'HEAD:' + appPath], { cwd: path.resolve(__dirname, '../../../..'), encoding: 'utf8' })
  : readFileSync(path.resolve(__dirname, '../App.tsx'), 'utf8');
const tree = ts.createSourceFile('App.tsx', appSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const remoteApp = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'RemoteScopedApp');
const declarations = remoteApp.body.statements.filter(ts.isVariableStatement)
  .filter(statement => statement.declarationList.declarations.some(decl => ['dockAccountScopeKey', 'retainedChatDock'].includes(decl.name.getText(tree))));
assert.equal(declarations.length, 2);
const code = ts.transpileModule(declarations.map(node => node.getText(tree)).join('\n') + '\nglobalThis.result = { dockAccountScopeKey, retainedChatDock };', {
  compilerOptions: { target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React },
}).outputText;
const account = 'allen@aglit.ai';
function render(remote) {
  const context = {
    remote,
    buildWebChatDockAccountScopeKey: email => email ? 'email:' + email : null,
    isSelectedDeviceUnavailableError: () => true,
    UniversalChatDock: 'account-dock',
    React: { createElement: (type, props) => ({ type, props }) },
  };
  vm.runInNewContext(code, context);
  return context.result;
}
for (const state of [
  { status: 'booting', remoteAuthenticated: false },
  { status: 'error', remoteAuthenticated: true, error: 'Selected device unavailable' },
  { status: 'needs_2fa', remoteAuthenticated: false },
]) {
  test(`open chats retain their public account while selected employee is ${state.status}`, () => {
    const result = render({ ...state, accountScopeEmail: account, remoteAccountLabel: null, authorizedDockScopes: [] });
    assert.equal(result.dockAccountScopeKey, 'email:' + account);
    assert.equal(result.retainedChatDock?.type, 'account-dock');
    assert.equal(result.retainedChatDock?.props.accountScopeKey, 'email:' + account);
  });
}
test('a logged-out account cannot restore chats from a retained employee label', () => {
  const result = render({ status: 'authenticated', remoteAuthenticated: true, accountScopeEmail: null, remoteAccountLabel: account });
  assert.equal(result.dockAccountScopeKey, null);
  assert.equal(result.retainedChatDock, null);
});

const helper = readFileSync(path.resolve(__dirname, '../utils/remoteAuthenticatedAccount.ts'), 'utf8');
const helperCode = ts.transpileModule(helper, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText;
async function verifyPublicAccount(status, current = true) {
  let revoked = 0;
  const exports = {};
  const context = {
    exports, URL, AbortController, setTimeout, clearTimeout, window: {},
    fetch: async () => ({ ok: status === 200, status, json: async () => ({ user: { email: account } }) }),
    require: name => name.includes('service-endpoints') ? { getPublicAppOrigin: () => 'https://staging.aglit.ai' } : {
      getRemotePublicApiAuthHeaders: () => ({}), getRemoteUserEmail: () => account, setRemoteUserEmail() {},
    },
  };
  vm.runInNewContext(helperCode, context);
  const email = await exports.fetchRemoteAuthenticatedAccountEmail({ isCurrent: () => current, onUnauthenticated: () => revoked++ });
  return { email, revoked };
}
test('confirmed public account denial revokes the global chat scope', async () => {
  for (const status of [401, 403]) assert.deepEqual(await verifyPublicAccount(status), { email: null, revoked: 1 });
});
test('transient and stale public responses cannot revoke another account scope', async () => {
  assert.deepEqual(await verifyPublicAccount(503), { email: null, revoked: 0 });
  assert.deepEqual(await verifyPublicAccount(401, false), { email: null, revoked: 0 });
  assert.deepEqual(await verifyPublicAccount(200), { email: account, revoked: 0 });
});

const dockSource = readFileSync(path.resolve(__dirname, '../components/chat/multi-chat/UniversalChatDock.tsx'), 'utf8');
const dockTree = ts.createSourceFile('dock.tsx', dockSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let visibleChats;
function findVisible(node) {
  if (ts.isVariableStatement(node) && node.declarationList.declarations.some(decl => decl.name.getText(dockTree) === 'visibleDockChats')) visibleChats = node;
  ts.forEachChild(node, findVisible);
}
findVisible(dockTree);
test('a Recents selected-employee filter does not hide already-open account chats', () => {
  const chats = [{ deviceId: 'agle', sessionId: 'open-agle' }, { deviceId: 'mike', sessionId: 'open-mike' }];
  const context = {
    dockChats: chats, authorizedScopes: [], authorizedChatKeys: ['open-agle', 'open-mike'], excludedIdentity: null,
    filters: { employee: 'selected' }, routeDeviceId: 'brian',
    useMemo: fn => fn(), filterUniversalDockChats: () => chats,
    filterDockChatsForEmployee: (values, scope) => values.filter(chat => chat.deviceId === scope.deviceId),
  };
  vm.runInNewContext(ts.transpileModule(visibleChats.getText(dockTree) + '\nglobalThis.visible = visibleDockChats;', {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText, context);
  assert.deepEqual(context.visible, chats);
});

const bootstrapSource = readFileSync(path.resolve(__dirname, 'useRemoteAppBootstrap.tsx'), 'utf8');
const bootstrapTree = ts.createSourceFile('bootstrap.tsx', bootstrapSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let accountSetter, selectedDenial;
function findBootstrapBoundaries(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(bootstrapTree) === 'setAccountScopeEmail') accountSetter = node.initializer;
  if (ts.isIfStatement(node) && node.expression.getText(bootstrapTree) === 'status === 401' && node.thenStatement.getText(bootstrapTree).includes('setHasAuthorizedDeviceShell')) selectedDenial = node.thenStatement;
  ts.forEachChild(node, findBootstrapBoundaries);
}
findBootstrapBoundaries(bootstrapTree);
test('rechecking the same account retains grants; switching account and logout clear them', () => {
  const context = {
    dockAccountEmailRef: { current: null }, grants: [], email: null,
    useCallback: fn => fn,
  };
  context.setAuthorizedDockScopes = scopes => { context.grants = scopes; };
  context.setAccountScopeEmailState = email => { context.email = email; };
  vm.runInNewContext(ts.transpileModule('const admit = ' + accountSetter.getText(bootstrapTree) + '; globalThis.admit = admit;', {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText, context);
  context.admit(account);
  const grants = [{ deviceId: 'agle' }];
  context.grants = grants;
  context.admit(account);
  assert.equal(context.grants, grants);
  context.admit('another@example.com');
  assert.equal(context.grants.length, 0);
  context.grants = grants;
  context.admit(null);
  assert.equal(context.grants.length, 0);
  assert.equal(context.email, null);
});
test('a selected employee 401 cannot revoke another employee dock grant', async () => {
  const grants = [{ deviceId: 'agle' }];
  const context = {
    grants, rootPublicDevicesAuthMissingRef: {}, lastAuthenticatedScopeRef: {},
    isCurrentAuthCheck: () => true,
    fetchRemoteAuthenticatedAccountEmail: async () => account,
    setAccountScopeEmail: () => {},
    canPromptForRemoteLogin: true, effectiveDeviceId: 'brian', requiresTwoFactor: false, requiresEmail: false,
  };
  for (const name of ['setHasAuthorizedDeviceShell','setAuthorizedRemoteScope','clearStaleRemoteSessionState','setAuthenticatedAccountLabel','setAuthenticatedAccountUsesUserOauth','setError','setShowLoginDialog','setShowTwoFactorPage','setIsAuthenticated','setRemoteRuntimeAuthReady','setIsInitializing']) context[name] = () => {};
  context.setAuthorizedDockScopes = scopes => { context.grants = scopes; };
  vm.runInNewContext(ts.transpileModule('globalThis.denial = (async function() ' + selectedDenial.getText(bootstrapTree) + ')()', {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText, context);
  await context.denial;
  assert.equal(context.grants, grants);
});
