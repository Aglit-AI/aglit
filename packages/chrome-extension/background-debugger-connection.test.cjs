const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8');
const start = source.indexOf('function runDebuggerConnection(');
const end = source.indexOf('\nfunction clearDebuggerDetachTimer(', start);

function loadDebuggerConnections(attach) {
  const context = vm.createContext({
    chrome: {
      debugger: { attach, detach() {} },
      runtime: { lastError: null },
    },
    state: { attachedTabIds: new Set() },
    debuggerConnectionPromises: new Map(),
    sendDebuggerCommand: async () => ({}),
    scheduleDebuggerDetach() {},
    withTimeout(promise, timeoutMs, timeoutMessage) {
      return Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs)),
      ]);
    },
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(source.slice(start, end), context);
  return context.attachDebugger;
}

test('a missing Chrome attach callback does not poison every later debugger request', async () => {
  const callbacks = [];
  const attachDebugger = loadDebuggerConnections((_target, _version, callback) => {
    callbacks.push(callback);
    if (callbacks.length === 2) callback();
  });

  await assert.rejects(attachDebugger(42, 10), /Debugger attach timed out after 10ms/);
  await assert.doesNotReject(attachDebugger(42, 50));
  assert.equal(callbacks.length, 2);
});

test('a late Chrome callback is harmless after the connection deadline', async () => {
  let callback;
  const attachDebugger = loadDebuggerConnections((_target, _version, next) => {
    callback = next;
  });

  await assert.rejects(attachDebugger(7, 10), /Debugger attach timed out after 10ms/);
  assert.doesNotThrow(() => callback());
});
