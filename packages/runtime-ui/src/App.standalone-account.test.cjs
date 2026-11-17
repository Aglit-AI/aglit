const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

// Exercise the production rendering boundary with account/device bootstrap states.
const source = readFileSync(`${__dirname}/App.tsx`, 'utf8');
const tree = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const component = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'RemoteScopedApp');
assert.ok(component);
const code = ts.transpileModule(component.getText(tree) + '\nexports.RemoteScopedApp = RemoteScopedApp;', {
  compilerOptions: { target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS },
}).outputText;

function render(standalone, changes = {}) {
  const remote = {
    status: 'error', accountScopeEmail: 'person@example.test', hasResolvedDeviceContext: false,
    shouldShowMobileAppHint: false, showLoginDialog: false,
    error: 'No remote devices are available for this account.', retryLabel: 'Try again',
    onRetry() {}, onLoginSuccess() {}, ...changes,
  };
  const context = {
    React, exports: {}, window: { location: { hostname: 'server.example.test' } },
    useTypedTranslation: () => ({ t: value => value }),
    useRemoteAppBootstrap: () => remote,
    buildWebChatDockAccountScopeKey: email => email,
    isElectronDesktopContext: () => false,
    isStandaloneServer: () => standalone,
    isBrowserHostedAppHostname: () => false,
    isHostedEnvironmentAppHostname: () => false,
    useWebChatAttentionNotifications() {}, useUserNotificationAttention() {},
    useWorkingParticipantChats() {}, useLayoutEffect() {}, useEffect() {},
    UniversalChatDock: () => null,
    AppShell: () => React.createElement('div', null, 'DEVICE_SHELL'),
    StartupPhaseStatus: ({ label }) => React.createElement('div', null, label),
    CompanyEmailLoginDialog: () => React.createElement('div', null, 'PROVIDER_LOGIN'),
  };
  vm.runInNewContext(code, context);
  return renderToStaticMarkup(React.createElement(context.exports.RemoteScopedApp));
}

test('new standalone account sees the real no-device state instead of connecting to a placeholder', () => {
  const html = render(true);
  assert.match(html, /No remote devices are available/);
  assert.match(html, /Try again/);
  assert.doesNotMatch(html, /DEVICE_SHELL/);
});
test('standalone account waits for device inventory before mounting a device shell', () => {
  const html = render(true, { status: 'booting', error: null });
  assert.match(html, /Restoring account/);
  assert.doesNotMatch(html, /DEVICE_SHELL/);
});
test('resolved standalone device retains its account shell while offline', () => {
  assert.match(render(true, { hasResolvedDeviceContext: true, error: 'Device offline' }), /DEVICE_SHELL/);
});
test('hosted account navigation remains independent of selected device bootstrap', () => {
  assert.match(render(false), /DEVICE_SHELL/);
});
test('signed-out standalone account keeps the configured-provider login surface', () => {
  const html = render(true, { accountScopeEmail: null, status: 'needs_email', showLoginDialog: true, error: null });
  assert.match(html, /PROVIDER_LOGIN/);
  assert.doesNotMatch(html, /DEVICE_SHELL/);
});

const appEntry = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'App');
assert.ok(appEntry);
const entryCode = ts.transpileModule(appEntry.getText(tree), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS },
}).outputText;
function renderGenericEntry(standalone) {
  const context = {
    React, exports: {}, URLSearchParams,
    window: { location: { hostname: 'server.example.test', pathname: '/', search: '', href: 'https://server.example.test/' } },
    navigator: { userAgent: 'Chrome', platform: 'MacIntel', maxTouchPoints: 0 },
    useLayoutEffect() {}, useEffect() {}, observeResponsiveLayout() {},
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    mobileNativeRuntimeBridge: () => null, isPrivateNativeRuntimeView: () => false,
    isElectronDesktopContext: () => false, isBrowserHostedAppHostname: () => false,
    isHostedEnvironmentAppHostname: () => false, parseTeamInvitationUrl: () => null,
    isRemoteScopedRouteLocation: () => false, isStandaloneServer: () => standalone,
    RemoteScopedApp: () => React.createElement('div', null, 'ACCOUNT_BOOTSTRAP'),
    RemoteAccountSettings: () => null,
    AppShell: () => React.createElement('div', null, 'LOCAL_DESKTOP_SHELL'),
  };
  vm.runInNewContext(entryCode, context);
  return renderToStaticMarkup(React.createElement(context.exports.default));
}
test('standalone generic root mounts account bootstrap without an Aglit hostname or device URL', () => {
  const html = renderGenericEntry(true);
  assert.match(html, /ACCOUNT_BOOTSTRAP/);
  assert.doesNotMatch(html, /LOCAL_DESKTOP_SHELL/);
});
test('the standalone entry override does not change other generic app entries', () => {
  assert.match(renderGenericEntry(false), /LOCAL_DESKTOP_SHELL/);
});
