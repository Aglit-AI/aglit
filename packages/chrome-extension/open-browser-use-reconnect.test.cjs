'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('./open-browser-use-background.js'), 'utf8');
const transportSource = source.slice(source.indexOf('class NativeTransport'), source.indexOf('class SessionStore'));
function harness({ failConnect = false } = {}) {
  const timers = new Map(), ports = [], alarms = [], listeners = [];
  let sequence = 0, fail = failConnect;
  const chrome = {
    runtime: {
      connectNative() {
        if (fail) throw new Error('Host unavailable');
        const port = {
          onMessage: { addListener() {} },
          onDisconnect: { addListener(fn) { port.disconnected = fn; } },
          postMessage() { if (port.broken) throw new Error('Port disconnected'); },
          disconnect() { port.disconnected?.(); },
        };
        ports.push(port); return port;
      },
    },
    alarms: {
      onAlarm: { addListener(fn) { listeners.push(fn); } },
      create(name, options) { alarms.push({ name, ...options }); return Promise.resolve(); },
      clear() { return Promise.resolve(); },
    },
    storage: { local: { set() { return Promise.resolve(); } } },
  };
  const context = vm.createContext({
    chrome, RECONNECT_ALARM_NAME: 'retry', NATIVE_HOST_STATUS_KEY: 'status',
    setTimeout(fn, delay) { const id = ++sequence; timers.set(id, { fn, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  vm.runInContext(transportSource + ';globalThis.Transport = NativeTransport;', context);
  const transport = new context.Transport('host');
  return { transport, timers, ports, alarms,
    enable() { fail = false; },
    retry() { const [id, timer] = [...timers][0]; timers.delete(id); timer.fn(); },
    wake() { listeners.forEach(fn => fn({ name: 'retry' })); },
  };
}
test('failed writes release a dead port and reconnect without replaying the request', () => {
  const h = harness(), old = h.ports[0];
  old.broken = true;
  assert.throws(() => h.transport.sendMessage({ method: 'click' }), /Port disconnected/);
  assert.equal(h.transport.port, null);
  assert.equal(h.timers.size, 1);
  assert.equal([...h.timers.values()][0].delay, 5000);
  h.retry();
  assert.equal(h.ports.length, 2);
  assert.equal(h.transport.port, h.ports[1]);
  old.disconnected();
  assert.equal(h.transport.port, h.ports[1]);
  assert.equal(h.timers.size, 0);
});
test('startup failure uses a supported alarm and repeated sends cannot postpone the timer', () => {
  const h = harness({ failConnect: true });
  assert.equal(h.alarms[0].periodInMinutes, 0.5);
  const timer = [...h.timers.keys()][0];
  assert.throws(() => h.transport.sendMessage({}), /disconnected/);
  assert.equal([...h.timers.keys()][0], timer);
  h.enable(); h.wake();
  assert.equal(h.ports.length, 1);
  assert.equal(h.timers.size, 0);
});
test('disconnect schedules one retry and a later disconnect cannot release a replacement port', () => {
  const h = harness(), old = h.ports[0];
  old.disconnected(); old.disconnected();
  assert.equal(h.timers.size, 1);
  h.retry(); old.disconnected();
  assert.equal(h.transport.port, h.ports[1]);
});
