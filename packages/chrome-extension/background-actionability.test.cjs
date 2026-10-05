const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8');
const start = source.indexOf('async function handleExecuteScript(');
const end = source.indexOf('\nasync function handleSetFileInputFiles(', start);
function harness(expired = false) {
  const calls = [];
  const context = vm.createContext({
    resolveNativeMessageTimeoutMs: () => (expired ? -1 : 10000),
    getTabById: async id => ({ id, url: 'https://example.com' }),
    isRestrictedUrl: () => false,
    withTabDebuggerActionLock: async (_, fn) => fn(),
    withDebugger: async (_, fn) => fn(),
    sendDebuggerCommand: async (id, method, args) => {
      calls.push({ id, method, args });
    },
    executeScriptWithFallback: async (id, code) => {
      assert.equal(calls[0]?.method, 'Emulation.setFocusEmulationEnabled');
      assert.equal(calls[0]?.args.enabled, true);
      calls.push({ id, method: 'read', code });
      return { ok: true, result: 'page state' };
    },
  });
  vm.runInContext(source.slice(start, end), context);
  return { context, calls };
}
test('activates the exact background renderer before checking page actionability', async () => {
  const h = harness();
  const result = await h.context.handleExecuteScript({ tabId: 42, code: 'document.title' });
  assert.equal(result.ok, true);
  assert.equal(result.result, 'page state');
  assert.ok(h.calls.every(call => call.id === 42));
});
test('expired queued scripts do not activate or execute', async () => {
  const h = harness(true);
  const result = await h.context.handleExecuteScript({ tabId: 42, code: 'document.title' });
  assert.equal(result.ok, false);
  assert.equal(h.calls.length, 0);
});
test('a cold debugger activates the renderer before enabling runtime events', async () => {
  const methods = [];
  const context = vm.createContext({
    DEBUGGER_CONNECTION_TIMEOUT_MS: 1000,
    DEBUGGER_COMMAND_TIMEOUT_MS: 1000,
    state: { attachedTabIds: new Set() },
    debuggerConnectionPromises: new Map(),
    debuggerDetachReasons: new Map(),
    clearDebuggerDetachTimer() {},
    withTabOperationLock: async (_, fn) => fn(),
    attachDebugger: async () => {},
    sendDebuggerCommand: async (_, method) => {
      if (method === 'Runtime.enable')
        assert.equal(methods[0], 'Emulation.setFocusEmulationEnabled');
      methods.push(method);
    },
  });
  const begin = source.indexOf('async function ensureDebugger(');
  const finish = source.indexOf('\nasync function handleAttach(', begin);
  vm.runInContext(source.slice(begin, finish), context);
  await context.ensureDebugger(42);
  assert.deepEqual(methods, [
    'Emulation.setFocusEmulationEnabled',
    'Runtime.enable',
    'Network.enable',
  ]);
});

test('a lost focus callback preserves time for one scripting execution', async () => {
  const h = harness();
  let executions = 0;
  h.context.sendDebuggerCommand = (_id, method, _args, timeoutMs) => {
    assert.equal(method, 'Emulation.setFocusEmulationEnabled');
    assert.ok(timeoutMs > 0 && timeoutMs <= 1000);
    return new Promise((_, reject) => setTimeout(() =>
      reject(new Error('Debugger command Emulation.setFocusEmulationEnabled timed out')), 15));
  };
  h.context.executeScriptWithFallback = async (id, code, deadlineAt) => {
    assert.equal(id, 42);
    assert.ok(deadlineAt > Date.now() + 1000);
    executions++;
    return { ok: true, result: code };
  };
  const result = await h.context.handleExecuteScript({ tabId: 42, code: 'document.title' });
  assert.equal(result.ok, true);
  assert.match(result.focusWarning, /timed out/);
  assert.equal(executions, 1);
});

test('cold debugger timeout does not block the independent scripting channel', async () => {
  const h = harness();
  let executions = 0;
  h.context.withDebugger = async (_id, _fn, deadlineAt) => {
    assert.ok(deadlineAt <= Date.now() + 1000);
    throw new Error('Debugger attach timed out');
  };
  h.context.executeScriptWithFallback = async () => {
    executions++;
    return { ok: true, result: 'page state' };
  };
  assert.equal((await h.context.handleExecuteScript({ tabId: 42, code: '1' })).ok, true);
  assert.equal(executions, 1);
});

test('a closed tab or denied debugger is not treated as a recoverable timeout', async () => {
  const h = harness();
  h.context.sendDebuggerCommand = async () => { throw new Error('No tab with id: 42'); };
  await assert.rejects(h.context.handleExecuteScript({ tabId: 42, code: '1' }), /No tab/);
  assert.equal(h.calls.length, 0);
});

test('a script timeout is returned without another execution', async () => {
  const h = harness();
  let executions = 0;
  h.context.executeScriptWithFallback = async () => {
    executions++;
    return { ok: false, error: 'Script execution timed out; outcome unknown' };
  };
  const result = await h.context.handleExecuteScript({ tabId: 42, code: 'submit()' });
  assert.equal(result.ok, false);
  assert.match(result.error, /outcome unknown/);
  assert.equal(executions, 1);
});

test('the request deadline still prevents a late script after focus recovery', async () => {
  const h = harness();
  let now = 100;
  h.context.Date = { now: () => now };
  h.context.withDebugger = async () => {
    now = 10101;
    throw new Error('Debugger attach timed out');
  };
  h.context.executeScriptWithFallback = async () => { throw new Error('must not execute'); };
  const result = await h.context.handleExecuteScript({ tabId: 42, code: 'submit()' });
  assert.equal(result.ok, false);
  assert.match(result.error, /expired before execution/);
});
