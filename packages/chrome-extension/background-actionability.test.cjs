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
