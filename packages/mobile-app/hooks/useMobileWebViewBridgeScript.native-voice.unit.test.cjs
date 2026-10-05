const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const ts = require('typescript');
const path = require('node:path');
function harness(platform = 'ios') {
  const module = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, 'useMobileWebViewBridgeScript.ts'), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
    module, exports: module.exports,
    require: name => name === 'react-native'
      ? { Platform: { OS: platform }, AppState: { currentState: 'active' } }
      : name === 'react' ? { useMemo: fn => fn() }
      : name === '@aglit-ai/types' ? { MOBILE_REMOTE_ROUTE_CHANGED_MESSAGE_TYPE: 'route', REMOTE_ROUTE_CHANGED_EVENT: 'route' }
      : { inferSigningAlgorithm: () => null },
  });
  const script = module.exports.buildMobileWebViewBridgeScript({ surfaceMode: 'chat', parseCompositeAgentId: agentId => ({ agentId }) });
  const posted = [], listeners = [], observed = [];
  const document = {
    readyState: 'loading', documentElement: null, body: null,
    addEventListener: (name, fn) => { if (name === 'DOMContentLoaded') listeners.push(fn); },
    querySelectorAll: () => [], querySelector: () => null,
  };
  const window = {
    location: { href: 'https://app.aglit.ai', hostname: 'app.aglit.ai', origin: 'https://app.aglit.ai' },
    addEventListener() {}, dispatchEvent() {}, ReactNativeWebView: { postMessage: value => posted.push(JSON.parse(value)) },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: () => 1, setInterval: () => 1, clearTimeout() {},
  };
  const context = vm.createContext({
    window, document, console: { warn() {}, log() {}, error() {} },
    setTimeout: () => 1, setInterval: () => 1, clearTimeout() {}, clearInterval() {},
    MutationObserver: class { observe(root) { assert.ok(root, 'document-start observer requires a DOM root'); observed.push(root); } },
    CustomEvent: function () {}, URL, URLSearchParams, performance: { now: () => 0 },
  });
  return { window, posted, observed, boot: () => vm.runInContext(script, context), loaded: () => {
    document.readyState = 'complete';
    document.documentElement = { style: { setProperty() {} } };
    document.body = { style: {} };
    listeners.slice().forEach(fn => fn());
  } };
}
test('native Voice is installed at document-start before a DOM root exists', () => {
  const h = harness(); h.boot();
  assert.equal(typeof h.window.__AGLIT_NATIVE_REALTIME_VOICE__?.start, 'function');
  assert.equal(h.observed.length, 0);
  h.loaded();
  assert.ok(h.observed.length > 0);
});
test('loaded-document reapplication preserves a pending native Voice acknowledgement', async () => {
  const h = harness(); h.boot();
  const bridge = h.window.__AGLIT_NATIVE_REALTIME_VOICE__;
  const pending = bridge.start('owner', { agentId: 'agent', sessionId: 'chat' });
  h.loaded(); h.boot();
  assert.equal(h.window.__AGLIT_NATIVE_REALTIME_VOICE__, bridge);
  const starts = h.posted.filter(x => x.type === 'nativeRealtimeVoiceStart');
  assert.equal(starts.length, 1);
  h.window.__AGLIT_HANDLE_NATIVE_REALTIME_VOICE_RESPONSE__({ id: starts[0].id });
  await pending;
  bridge.stop('owner');
  assert.equal(h.posted.filter(x => x.type === 'nativeRealtimeVoiceStop').length, 1);
});
test('Android preserves a pending native Voice acknowledgement across bridge reapplication', async () => {
  const h = harness('android'); h.boot();
  const bridge = h.window.__AGLIT_NATIVE_REALTIME_VOICE__;
  assert.equal(typeof bridge?.start, 'function');
  const pending = bridge.start('android-owner', { agentId: 'agent', sessionId: 'chat' });
  h.loaded(); h.boot();
  assert.equal(h.window.__AGLIT_NATIVE_REALTIME_VOICE__, bridge);
  const starts = h.posted.filter(x => x.type === 'nativeRealtimeVoiceStart');
  assert.equal(starts.length, 1);
  h.window.__AGLIT_HANDLE_NATIVE_REALTIME_VOICE_RESPONSE__({ id: starts[0].id });
  await pending;
  bridge.stop('android-owner');
  assert.equal(h.posted.filter(x => x.type === 'nativeRealtimeVoiceStop').length, 1);
});
