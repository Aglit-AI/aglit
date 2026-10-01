/* global __dirname, setTimeout, clearTimeout, setImmediate */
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
    debuggerOperationLocks: new Map(),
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

test('a lost scripting callback releases its wait before the native request expires', async () => {
  const scriptStart = source.indexOf('function executeScriptInTab(');
  const scriptEnd = source.indexOf('\nasync function ensureDebugger(', scriptStart);
  let callback;
  const context = vm.createContext({
    SCRIPT_EXECUTION_TIMEOUT_MS: 12000,
    chrome: {
      runtime: { lastError: null },
      scripting: {
        executeScript(_options, next) {
          callback = next;
        },
      },
    },
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(source.slice(scriptStart, scriptEnd), context);

  const first = context.executeScriptInTab(42, '1 + 1', {
    deadlineAt: Date.now() + 400,
  });
  await assert.rejects(first, /Script execution timed out/);

  const second = context.executeScriptInTab(42, '2 + 2', {
    deadlineAt: Date.now() + 1000,
  });
  callback([{ result: 4 }]);
  assert.equal((await second)[0].result, 4);
});

test('synchronous scripts return immediately while promise scripts remain supported', async () => {
  const scriptStart = source.indexOf('function executeScriptInTab(');
  const scriptEnd = source.indexOf('\nasync function ensureDebugger(', scriptStart);
  const returnsPromise = [];
  const context = vm.createContext({
    SCRIPT_EXECUTION_TIMEOUT_MS: 12000,
    chrome: {
      runtime: { lastError: null },
      scripting: {
        executeScript(options, callback) {
          const value = options.func(...options.args);
          returnsPromise.push(typeof value?.then === 'function');
          Promise.resolve(value).then(result => callback([{ result }]));
        },
      },
    },
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(source.slice(scriptStart, scriptEnd), context);

  assert.equal((await context.executeScriptInTab(42, '2 + 2'))[0].result, 4);
  assert.equal((await context.executeScriptInTab(42, 'Promise.resolve(5)'))[0].result, 5);
  assert.deepEqual(returnsPromise, [false, true]);
});

test('reset drops an idle stale action lock instead of queueing behind it', async () => {
  const resetStart = source.indexOf('async function handleResetDebugger(');
  const resetEnd = source.indexOf('\nasync function handleCaptureScreenshot(', resetStart);
  const staleLock = new Promise(() => {});
  const debuggerActionLocks = new Map([[42, staleLock]]);
  const fileInputOperationLocks = new Map([[42, staleLock]]);
  const attachedTabIds = new Set([42]);
  const detached = [];
  const context = vm.createContext({
    Number,
    debuggerActiveOperationCounts: new Map(),
    debuggerConnectionPromises: new Map(),
    debuggerOperationLocks: new Map(),
    debuggerActionLocks,
    fileInputOperationLocks,
    fileInputActiveOperationCounts: new Map(),
    clearDebuggerDetachTimer() {},
    state: { attachedTabIds },
    async detachDebugger(tabId) {
      detached.push(tabId);
    },
  });
  vm.runInContext(source.slice(resetStart, resetEnd), context);

  const resetResult = await context.handleResetDebugger({ tabId: 42 });
  assert.equal(resetResult.ok, true);
  assert.equal(resetResult.tabId, 42);
  assert.equal(debuggerActionLocks.has(42), false);
  assert.equal(fileInputOperationLocks.has(42), false);
  assert.equal(attachedTabIds.has(42), false);
  assert.deepEqual(detached, [42]);
});

test('reset refuses to interrupt an active debugger command', async () => {
  const resetStart = source.indexOf('async function handleResetDebugger(');
  const resetEnd = source.indexOf('\nasync function handleCaptureScreenshot(', resetStart);
  const debuggerActionLocks = new Map([[42, Promise.resolve()]]);
  const context = vm.createContext({
    Number,
    debuggerActiveOperationCounts: new Map([[42, 1]]),
    debuggerConnectionPromises: new Map(),
    debuggerOperationLocks: new Map(),
    debuggerActionLocks,
    fileInputOperationLocks: new Map(),
    fileInputActiveOperationCounts: new Map(),
    clearDebuggerDetachTimer() {},
    state: { attachedTabIds: new Set([42]) },
    async detachDebugger() {
      throw new Error('must not detach');
    },
  });
  vm.runInContext(source.slice(resetStart, resetEnd), context);

  const resetResult = await context.handleResetDebugger({ tabId: 42 });
  assert.equal(resetResult.ok, false);
  assert.equal(resetResult.error, 'The target tab still has an active debugger operation.');
  assert.equal(debuggerActionLocks.has(42), true);
});

test('reset refuses to clear a real in-flight file input operation', async () => {
  const lockStart = source.indexOf('async function withKeyedLock(');
  const lockEnd = source.indexOf('\nfunction scheduleDebuggerDetach(', lockStart);
  const resetStart = source.indexOf('async function handleResetDebugger(');
  const resetEnd = source.indexOf('\nasync function handleCaptureScreenshot(', resetStart);
  const fileInputOperationLocks = new Map();
  let releaseFileInput;
  const fileInputGate = new Promise(resolve => {
    releaseFileInput = resolve;
  });
  const context = vm.createContext({
    Number,
    Promise,
    setTimeout,
    clearTimeout,
    debuggerOperationLocks: new Map(),
    debuggerActiveOperationCounts: new Map(),
    debuggerConnectionPromises: new Map(),
    debuggerOperationLocks: new Map(),
    debuggerActionLocks: new Map(),
    fileInputOperationLocks,
    fileInputActiveOperationCounts: new Map(),
    clearDebuggerDetachTimer() {},
    state: { attachedTabIds: new Set([42]) },
    async detachDebugger() {
      throw new Error('must not detach');
    },
  });
  vm.runInContext(source.slice(lockStart, lockEnd), context);
  vm.runInContext(source.slice(resetStart, resetEnd), context);

  const activeFileInput = context.withFileInputOperationLock(42, () => fileInputGate);
  await new Promise(resolve => setImmediate(resolve));
  const resetResult = await context.handleResetDebugger({ tabId: 42 });
  assert.equal(resetResult.ok, false);
  assert.equal(resetResult.error, 'The target tab still has an active debugger operation.');
  assert.equal(fileInputOperationLocks.has(42), true);
  releaseFileInput();
  await activeFileInput;
});

// Exercise the native transport used by desktop tools, not only popup messages.
test('native messages dispatch debugger attach, detach, and reset to the shared handlers', async () => {
  const start = source.indexOf('async function handleNativeMessageCore(');
  const end = source.indexOf('\n// Auto-connect on startup', start);
  const calls = [];
  const context = vm.createContext({
    withBrowserActionIndicator: (_message, handler) => handler(),
    handleAttach: async message => {
      calls.push(message);
      return { ok: true, tabId: message.tabId };
    },
    handleDetach: async message => {
      calls.push(message);
      return { ok: true, tabId: message.tabId };
    },
    handleResetDebugger: async message => {
      calls.push(message);
      return { ok: true, tabId: message.tabId };
    },
  });
  vm.runInContext(source.slice(start, end), context);
  for (const type of ['attach', 'detach', 'resetDebugger']) {
    const message = { type, tabId: 42, persist: true };
    const result = await context.handleNativeMessageCore(message);
    assert.equal(result.ok, true);
    assert.equal(result.tabId, 42);
    assert.equal(calls.at(-1), message);
  }
  const unknown = await context.handleNativeMessageCore({ type: 'not-a-command' });
  assert.equal(unknown.ok, false);
});

test('reset preserves a queued tab operation before its debugger attachment completes', async () => {
  const resetStart = source.indexOf('async function handleResetDebugger(');
  const resetEnd = source.indexOf('\nasync function handleCaptureScreenshot(', resetStart);
  const pending = new Promise(() => {});
  const locks = new Map([[42, pending]]);
  const context = vm.createContext({
    Number,
    debuggerActiveOperationCounts: new Map(),
    debuggerConnectionPromises: new Map(),
    debuggerOperationLocks: locks,
    debuggerActionLocks: new Map(),
    fileInputOperationLocks: new Map(),
    fileInputActiveOperationCounts: new Map(),
    clearDebuggerDetachTimer() {},
    state: { attachedTabIds: new Set([42]) },
    async detachDebugger() { throw new Error('must not detach'); },
  });
  vm.runInContext(source.slice(resetStart, resetEnd), context);
  const result = await context.handleResetDebugger({ tabId: 42 });
  assert.equal(result.ok, false);
  assert.equal(locks.get(42), pending);
});
