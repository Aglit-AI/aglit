const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const ts = require('typescript');
const path = require('node:path');

function report({ selector = true, mainDebug = null, diagnostics = null, route = null, repairDevices = null } = {}) {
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
  const document = {
    readyState: 'complete', title: 'Aglit', visibilityState: 'visible',
    documentElement: { style: { setProperty() {} } }, body: { style: {}, innerText: 'Select employee' },
    addEventListener() {}, querySelectorAll: () => [],
    querySelector: query => query === 'button[aria-label="Select employee"]' && selector ? {} : null,
  };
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
  const script = module.exports.buildMobileWebViewBridgeScript({ surfaceMode: 'chat', parseCompositeAgentId: agentId => ({ agentId }) });
  const context = {
    window, document, console: { warn() {}, log() {}, error() {} },
    setTimeout: schedule, setInterval: () => 1, clearTimeout() {}, clearInterval() {},
    MutationObserver: class { observe() {} },
    CustomEvent: function () {}, URL, URLSearchParams, performance: { now: () => 0 },
  };
  vm.runInNewContext(script, context);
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
