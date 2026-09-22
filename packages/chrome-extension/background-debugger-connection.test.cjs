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
