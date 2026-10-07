// Supporting transport regression checks; physical background audio needs native proof.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const repo = path.resolve(__dirname, '../../..');
const load = createRequire(path.join(repo, 'package.json'));
const ts = load('typescript');
const filename = path.join(repo, 'packages/desktop-app/src/stores/voiceServiceStore.ts');
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText.replaceAll('import.meta', '({ hot: undefined })');
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(options = {}) {
  const sockets = [], timers = new Set(), listeners = new Set();
  let starts = 0, stops = 0, nativeRunning = false;
  class Socket {
    static CONNECTING = 0; static OPEN = 1; static CLOSED = 3;
    constructor() {
      this.readyState = 0; this.sent = []; sockets.push(this);
      if (!options.pendingSocket) queueMicrotask(() => this.open());
    }
    open() { this.readyState = 1; this.onopen?.({}); }
    send(value) { this.sent.push(value); }
    close() { this.readyState = 3; this.onclose?.({ code: 1000 }); }
  }
  const native = {
    start: async () => {
      starts++;
      if (options.startFailure) throw new Error('Native start rejected');
      if (options.startGate) await options.startGate.promise;
      nativeRunning = true;
    },
    stop: async () => { stops++; nativeRunning = false; },
    sendMessage: () => true,
  };
  const window = {
    location: { origin: 'https://voice-check.invalid', search: '', pathname: '/' },
    addEventListener: (_, listener) => listeners.add(listener),
    removeEventListener: (_, listener) => listeners.delete(listener),
    dispatchEvent() {},
    __AGLIT_NATIVE_VOICE_TRANSPORT__: options.browserOnly ? undefined : native,
  };
  const runtimeAPI = {
    isRemote: () => Boolean(options.authGate),
    isUserRemoteContext: () => false,
    getStreamUrl: () => 'https://voice-check.invalid/voice/ws',
    ensureRemoteSessionEncryptionReady: async ({ source }) =>
      source === options.authSource ? options.authGate.promise : { ready: true, e2eEnabled: false },
  };
  const dependencies = {
    zustand: load('zustand'),
    'zustand/middleware': load('zustand/middleware'),
    '@aglit-ai/types': { CARTESIA_VOICE_AGENT_VOICE_IDS: {} },
    '../api/runtime-api': { runtimeAPI },
    '../config/api': Object.fromEntries(
      ['getRemoteSessionClientId','getRemoteSessionToken','getAccessTokenFromCookie','getRemoteUserToken']
        .map(name => [name, () => null])
    ),
    './providerSettingsStore': {
      useProviderSettingsStore: { getState: () => ({ speakReasoningEnabled: false, voiceBasedApprovalsEnabled: false }) },
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module, exports: module.exports,
    require: name => {
      if (!(name in dependencies)) throw new Error('Unmocked dependency: ' + name);
      return dependencies[name];
    },
    console: { log() {}, warn() {}, error() {} },
    URL, window, WebSocket: Socket, queueMicrotask,
    setTimeout: (callback, milliseconds) => {
      const timer = { callback, milliseconds }; timers.add(timer); return timer;
    },
    clearTimeout: timer => timers.delete(timer),
  }, { filename, timeout: 3000 });
  const store = module.exports.useVoiceServiceStore;
  const sub = { agentId: 'test-agent', sessionId: 'test-session', wakeWords: [], serverLoop: true };
  store.setState({
    subscriptions: new Map([['test-agent', sub]]),
    activeAgentId: 'test-agent', activeSessionId: 'test-session',
    connectionReasons: new Set(['voiceChat']),
  });
  return {
    store, sockets, timers, listeners, native, window,
    starts: () => starts, stops: () => stops,
    nativeRunning: () => nativeRunning,
    cleanup: () => { store.getState().disconnect(); timers.clear(); },
  };
}
test('native handoff retires browser and ignores late replacement/retry', async t => {
  const f = fixture(); t.after(f.cleanup);
  await f.store.getState().connect();
  const socket = f.sockets[0], lateClose = socket.onclose;
  const retry = { callback: () => f.store.getState().connect(), milliseconds: 5000 };
  f.timers.add(retry); f.store.setState({ _reconnectTimeout: retry });
  await f.store.getState().startCapture();
  assert.equal(f.store.getState()._ws, null);
  assert.equal(socket.readyState, 3);
  assert.equal(f.timers.size, 0);
  lateClose({ code: 4000, reason: 'Replaced' });
  await retry.callback();
  assert.equal(f.sockets.length, 1);
  assert.equal(f.store.getState().connectionState, 'connected');
  assert.equal(f.store.getState()._nativeVoiceTransportActive, true);
});
test('pending browser open cannot replace native state', async t => {
  const f = fixture({ pendingSocket: true }); t.after(f.cleanup);
  const connecting = f.store.getState().connect(); await tick();
  const socket = f.sockets[0];
  await f.store.getState().startCapture(); await connecting;
  socket.open(); await tick();
  assert.equal(f.store.getState()._ws, null);
  assert.equal(f.store.getState().connectionState, 'connected');
  assert.equal(f.timers.size, 0);
});
test('late browser auth cannot create a socket after native handoff', async t => {
  const gate = deferred();
  const f = fixture({ authGate: gate, authSource: 'voice-service' }); t.after(f.cleanup);
  const connecting = f.store.getState().connect(); await tick();
  await f.store.getState().startCapture();
  gate.resolve({ ready: false, reason: 'client_key_mismatch' }); await connecting;
  assert.equal(f.sockets.length, 0);
  assert.equal(f.store.getState().connectionState, 'connected');
});
for (const action of ['stopCapture', 'disconnect']) {
  test(action + ' during native auth prevents later startup', async t => {
    const gate = deferred();
    const f = fixture({ authGate: gate, authSource: 'voice-service-native' }); t.after(f.cleanup);
    const capturing = f.store.getState().startCapture(); await tick();
    f.store.getState()[action]();
    gate.resolve({ ready: true, e2eEnabled: false }); await capturing;
    assert.equal(f.starts(), 0);
    assert.equal(f.store.getState().isCapturing, false);
    assert.equal(f.store.getState()._nativeVoiceTransportStarting, false);
    assert.equal(f.store.getState().connectionState, 'disconnected');
  });
  test(action + ' during native start does not resurrect capture', async t => {
    const gate = deferred();
    const f = fixture({ startGate: gate }); t.after(f.cleanup);
    const capturing = f.store.getState().startCapture(); await tick();
    assert.equal(f.listeners.size, 1);
    f.store.getState()[action]();
    gate.resolve(); await capturing;
    assert.equal(f.stops(), 2);
    assert.equal(f.nativeRunning(), false);
    assert.equal(f.listeners.size, 0);
    assert.equal(f.store.getState()._nativeVoiceTransportActive, false);
    assert.equal(f.store.getState().isCapturing, false);
  });
}
test('cancelled startup cleanup preserves a newer native owner', async t => {
  const gate = deferred();
  const f = fixture({ startGate: gate }); t.after(f.cleanup);
  const first = f.store.getState().startCapture(); await tick();
  f.store.getState().stopCapture();
  const second = f.store.getState().startCapture(); await tick();
  gate.resolve(); await Promise.all([first, second]);
  assert.equal(f.starts(), 2);
  assert.equal(f.stops(), 1);
  assert.equal(f.nativeRunning(), true);
  assert.equal(f.store.getState()._nativeVoiceTransportActive, true);
  assert.equal(f.listeners.size, 1);
});
test('failed native start cleans listeners and releases ownership for retry', async t => {
  const f = fixture({ startFailure: true }); t.after(f.cleanup);
  await f.store.getState().startCapture();
  assert.equal(f.stops(), 1);
  assert.equal(f.listeners.size, 0);
  assert.equal(f.store.getState()._nativeVoiceTransportStarting, false);
  assert.equal(f.store.getState()._captureInProgress, false);
  assert.equal(f.store.getState().connectionState, 'error');
  await f.store.getState().connect();
  assert.equal(f.store.getState().connectionState, 'connected');
});
test('browser-only reconnect still works', async t => {
  const f = fixture({ browserOnly: true }); t.after(f.cleanup);
  await f.store.getState().connect();
  f.sockets[0].readyState = 3;
  f.sockets[0].onclose({ code: 1006 });
  const retry = Array.from(f.timers).find(timer => timer.milliseconds === 1000);
  assert.ok(retry);
  await retry.callback();
  await tick(); // Reconnect timer launches connect without returning its promise.
  assert.equal(f.sockets.length, 2);
  assert.equal(f.store.getState().connectionState, 'connected');
});
