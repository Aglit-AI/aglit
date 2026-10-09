const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const ts = require('typescript');
const path = require('node:path');

function report({ selector = true, mainDebug = null, diagnostics = null, route = null, repairDevices = null, sessions = null, initial = {}, fireLoad = false } = {}) {
  const module = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, 'useMobileWebViewBridgeScript.ts'), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
    module, exports: module.exports,
    require: name => name === 'react-native'
      ? { Platform: { OS: 'ios' }, AppState: { currentState: 'active' } }
      : name === 'react' ? { useMemo: fn => fn() }
      : name === '@aglit-ai/types' ? { MOBILE_REMOTE_ROUTE_CHANGED_MESSAGE_TYPE: 'route', REMOTE_ROUTE_CHANGED_EVENT: 'route' }
      : { inferSigningAlgorithm: () => null },
  });
  const posted = [], timers = [], listeners = {};
  const cookies = [];
  const document = {
    readyState: 'complete', title: 'Aglit', visibilityState: 'visible',
    documentElement: { style: { setProperty() {} } }, body: { style: {}, innerText: 'Select employee' },
    addEventListener() {}, querySelectorAll: () => [],
    querySelector: query => query === 'button[aria-label="Select employee"]' && selector ? {} : null,
  };
  Object.defineProperty(document, 'cookie', { set: value => cookies.push(value), get: () => '' });
  const schedule = (fn, delay) => { timers.push({ fn, delay }); return timers.length; };
  const window = {
    location: { href: 'https://app.aglit.ai/', hostname: 'app.aglit.ai', origin: 'https://app.aglit.ai/' },
    addEventListener(name, listener) { listeners[name] = listener; }, dispatchEvent() {},
    ReactNativeWebView: { postMessage: value => posted.push(JSON.parse(value)) },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: schedule, setInterval: () => 1, clearTimeout() {},
    __AGLIT_MAIN_DEBUG__: mainDebug,
    __AGLIT_REMOTE_DESKTOP_WEBRTC_DEBUG__: diagnostics,
  };
  const script = module.exports.buildMobileWebViewBridgeScript({ surfaceMode: 'chat', parseCompositeAgentId: agentId => ({ agentId }), ...initial });
  const context = {
    window, document, console: { warn() {}, log() {}, error() {} },
    setTimeout: schedule, setInterval: () => 1, clearTimeout() {}, clearInterval() {},
    MutationObserver: class { observe() {} },
    CustomEvent: function () {}, URL, URLSearchParams, performance: { now: () => 0 },
  };
  vm.runInNewContext(script, context);
  if (sessions) {
    for (const session of sessions) {
      vm.runInNewContext(module.exports.buildMobileWebViewBridgeScript({
        surfaceMode: 'chat', parseCompositeAgentId: agentId => ({ agentId }), ...session,
      }), context);
    }
    if (fireLoad) {
      timers.length = 0;
      listeners.load();
      timers.splice(0).forEach(timer => timer.fn());
    }
    return { window, cookies };
  }
  if (repairDevices) {
    for (const remoteDeviceId of repairDevices) {
      vm.runInNewContext(module.exports.buildMobileWebViewBridgeScript({
        surfaceMode: 'chat', remoteDeviceId,
        parseCompositeAgentId: agentId => ({ agentId }),
      }), context);
    }
    window.__AGLIT_REMOTE_DEVICE_ID__ = 'stale';
    window.__aglitMobileBridgeApply();
    return window.__AGLIT_REMOTE_DEVICE_ID__;
  }
  timers.filter(timer => timer.delay === 250).forEach(timer => timer.fn());
  if (route) {
    listeners.route({ detail: { route } });
    return posted.filter(message => message.type === 'route');
  }
  return posted.filter(message => message.type === 'webViewDocumentState');
}

test('rendered employee shell reports independently from chat readiness', () => {
  const states = report();
  assert.ok(states.some(state => state.hasEmployeeSelector && !state.hasMainDebug));
});
test('cyclic optional diagnostics cannot suppress employee shell readiness', () => {
  const diagnostics = {}; diagnostics.self = diagnostics;
  const states = report({ diagnostics });
  assert.ok(states.some(state => state.hasEmployeeSelector && !state.hasMainDebug));
});
test('unserializable main diagnostics cannot suppress actual chat readiness', () => {
  const mainDebug = { value: 1n };
  const states = report({ mainDebug });
  assert.ok(states.some(state => state.hasMainDebug));
});
test('missing selector and main remain unready', () => {
  const states = report({ selector: false });
  assert.ok(states.length);
  assert.ok(states.every(state => !state.hasMainDebug && !state.hasEmployeeSelector));
});
test('employee route bridge delivers device and chat identity without legacy workspace fields', () => {
  const route = { deviceId: 'device', view: 'chat', sessionId: 'chat', mode: 'voice',
    agentId: 'employee', sessionInitAgentId: null };
  assert.deepEqual(report({ route: { ...route, workspaceId: 'obsolete' } }), [{ type: 'route', route }]);
});

test('repair after switching employees uses the latest bridge scope without restoring the previous employee', () => {
  assert.equal(report({ repairDevices: ['employee-A', 'employee-B'] }), 'employee-B');
});

test('uncached employee switch does not relabel previous document session or AES credentials', () => {
  const { window } = report({ sessions: [
    { remoteDeviceId: 'A', remoteSessionIdToRestore: 'session-A', remoteSessionTokenToRestore: 'token-A', derivedAesKeyBase64: 'aes-A' },
    { remoteDeviceId: 'B', remoteSessionCookieResetKey: 1 },
  ] });
  assert.equal(window.__AGLIT_REMOTE_SESSION_DEVICE_ID__, 'B');
  assert.equal(window.__AGLIT_REMOTE_SESSION_ID__, null);
  assert.equal(window.__AGLIT_REMOTE_SESSION_TOKEN__, null);
  assert.equal(window.__AGLIT_RESTORED_ENCRYPTION_KEYS__, null);
});

test('cookie reset is consumed once before restoring fresh employee credentials', () => {
  const { window, cookies } = report({ sessions: [
    { remoteDeviceId: 'A', remoteSessionIdToRestore: 'session-A', remoteSessionTokenToRestore: 'token-A' },
    { remoteDeviceId: 'B', remoteSessionCookieResetKey: 1 },
    { remoteDeviceId: 'B', remoteSessionCookieResetKey: 1, remoteSessionIdToRestore: 'session-B', remoteSessionTokenToRestore: 'token-B' },
    { remoteDeviceId: 'B', remoteSessionCookieResetKey: 1, remoteSessionIdToRestore: 'session-B', remoteSessionTokenToRestore: 'token-B' },
  ] });
  assert.equal(window.__AGLIT_REMOTE_SESSION_TOKEN__, 'token-B');
  assert.equal(cookies.filter(value => value.includes('Max-Age=0')).length, 2);
  assert.ok(cookies.findLastIndex(value => value.startsWith('aglit_remote_session=token-B')) > cookies.findLastIndex(value => value.includes('Max-Age=0')));
});

test('late startup timers after a rapid employee switch cannot restore the initial employee', () => {
  const { window } = report({
    initial: { remoteDeviceId: 'A', remoteSessionIdToRestore: 'session-A', remoteSessionTokenToRestore: 'token-A' },
    sessions: [{ remoteDeviceId: 'B', remoteSessionIdToRestore: 'session-B', remoteSessionTokenToRestore: 'token-B' }],
    fireLoad: true,
  });
  assert.equal(window.__AGLIT_REMOTE_DEVICE_ID__, 'B');
  assert.equal(window.__AGLIT_REMOTE_SESSION_ID__, 'session-B');
  assert.equal(window.__AGLIT_REMOTE_SESSION_TOKEN__, 'token-B');
});
