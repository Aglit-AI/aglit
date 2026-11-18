const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

function fixture({ stallSetup = false } = {}) {
  let now = 1000;
  let controller;
  let ended = false;
  const timeouts = new Map();
  const intervals = new Set();
  const visibilityListeners = new Set();
  const document = {
    visibilityState: 'visible',
    addEventListener(type, listener) {
      if (type === 'visibilitychange') visibilityListeners.add(listener);
    },
  };
  const body = new ReadableStream({ start(value) { controller = value; } });
  const scope = { getState: () => ({ enabled: true, deviceId: 'original-device' }) };
  const runtimeAPI = {
    getContext: () => 'remote',
    getActiveSessionsStreamUrl: () => '/chats/active',
    fetchRaw: async () => stallSetup ? new Promise(() => {}) : new Response(body),
    isTransientRemoteTunnelError: () => false,
  };
  const dependencies = {
    runtimeAPI,
    getRemoteRuntime: () => ({ authReady: true }),
    getRemoteSessionToken: () => 'original-session',
    useRemoteScopeStore: scope,
    sessionEventsManager: { subscribe() {} },
  };
  const context = vm.createContext({
    module: { exports: {} },
    require: () => dependencies,
    console,
    URL,
    AbortController,
    TextDecoder,
    performance,
    document,
    Date: class extends Date { static now() { return now; } },
    window: {
      location: { origin: 'https://dev.aglit.ai' },
      setInterval(fn) { intervals.add(fn); return fn; },
      setTimeout(fn, delay) { timeouts.set(fn, delay); return fn; },
      localStorage: { getItem: () => null },
      addEventListener() {},
    },
    clearInterval(fn) { intervals.delete(fn); },
    clearTimeout(fn) { timeouts.delete(fn); },
  });
  const source = fs.readFileSync(path.join(__dirname, 'sseSubscriptionManager.ts'), 'utf8');
  vm.runInContext(transformSync(source, { loader: 'ts', format: 'cjs' }).code, context);
  const manager = context.module.exports.sseSubscriptionManager;
  manager.listeners.add(() => {});
  let reconnects = 0;
  manager.forceReconnect = () => { reconnects++; };
  return {
    manager,
    at(value) { now = value; },
    visibility(value) {
      document.visibilityState = value;
      for (const listener of visibilityListeners) listener();
    },
    heartbeat(value = ': keepalive\n\n') { controller.enqueue(new TextEncoder().encode(value)); },
    watchdog() { for (const fn of intervals) fn(); },
    reconnects: () => reconnects,
    get retryDelays() { return [...timeouts.values()]; },
    runTimeout(delay) {
      for (const [fn, currentDelay] of timeouts) {
        if (currentDelay === delay) { timeouts.delete(fn); fn(); return; }
      }
      assert.fail(`No timeout scheduled for ${delay}ms`);
    },
    end() { ended = true; controller.close(); },
    fail() { ended = true; controller.error(new TypeError('Load failed')); },
    cleanup() { manager.disconnect(); if (!ended) controller.close(); },
  };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('heartbeat-only HTTP streams stay connected across idle watchdog checks', async () => {
  const f = fixture();
  try {
    f.manager.connectHTTP();
    await flush();
    assert.equal(f.manager.connectionState, 'connected');
    for (const at of [26000, 51000, 76000, 101000, 126000]) {
      f.at(at);
      f.heartbeat();
      await flush();
      f.at(at + 10000);
      f.watchdog();
      assert.equal(f.reconnects(), 0, 'received keepalive must prevent an idle disconnect');
    }
  } finally { f.cleanup(); }
});

for (const method of ['end', 'fail']) {
  test(`a transient stream ${method} retries promptly instead of waiting 10 seconds`, async () => {
    const f = fixture();
    try {
      f.manager.connectHTTP();
      await flush();
      f[method]();
      await flush();
      assert.equal(f.manager.connectionState, 'reconnecting');
      assert.deepEqual(f.retryDelays, [1500]);
    } finally { f.cleanup(); }
  });
}

test('a stream with no bytes still triggers recovery', async () => {
  const f = fixture();
  try {
    f.manager.connectHTTP();
    await flush();
    f.at(32000);
    f.watchdog();
    assert.equal(f.reconnects(), 0, 'one delayed 30-second heartbeat is not a lost connection');
    f.at(92000);
    f.watchdog();
    assert.equal(f.reconnects(), 1);
  } finally { f.cleanup(); }
});

test('background tabs retain chat updates and foreground reconnects only when stale', async () => {
  const f = fixture();
  try {
    f.manager.connectHTTP();
    await flush();
    f.at(31000);
    f.visibility('hidden');
    f.heartbeat();
    await flush();
    f.visibility('visible');
    assert.equal(f.manager.connectionState, 'connected');
    assert.equal(f.reconnects(), 0);
    f.visibility('hidden');
    f.at(122000);
    f.visibility('visible');
    f.visibility('visible');
    assert.equal(f.reconnects(), 1);
  } finally { f.cleanup(); }
});

test('a stalled authenticated connection starts a bounded retry', async () => {
  const f = fixture({ stallSetup: true });
  try {
    f.manager.connect();
    await flush();
    f.visibility('hidden');
    f.runTimeout(30_000);
    assert.equal(f.manager.connectionState, 'reconnecting');
    assert.deepEqual(f.retryDelays, [1500]);
  } finally { f.cleanup(); }
});
