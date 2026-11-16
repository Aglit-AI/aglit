const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, resolve) {
  const exports = {};
  const compiled = ts.transpileModule(fs.readFileSync(path.join(__dirname, file), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  });
  vm.runInNewContext(compiled.outputText, { require: resolve, exports, module: { exports },
    AbortController, performance, setInterval, clearInterval, setTimeout, console, process, Buffer });
  return exports;
}
const helper = load('codex-native-mcp-approval.ts', id => {
  if (id.startsWith('.') || id.startsWith('@aglit-ai/') || id === 'tsyringe') return {};
  return require(id);
});
const request = () => ({ threadId: 'thread', turnId: 'turn', serverName: 'codex_apps',
  mode: 'form', message: 'Publish this bounded diagnostic comment?',
  requestedSchema: { type: 'object', properties: {} } });
const flush = () => new Promise(resolve => setImmediate(resolve));
function harness() {
  const writes = [], calls = [];
  const exports = load('codex-native-invocation.ts', id => {
    if (id === './codex-native-mcp-approval') return { ...helper, requestCodexMcpApproval: options => {
      let resolve, reject;
      const promise = new Promise((a, b) => { resolve = a; reject = b; });
      calls.push({ options, resolve, reject });
      options.signal.addEventListener('abort', () => reject(Error('Approval cancelled; no user decision was made')), { once: true });
      return promise;
    } };
    if (id.endsWith('/codex-adapter') || id.endsWith('/rpc')) return require(id);
    if (id.startsWith('.') || id.startsWith('@aglit-ai/')) return {};
    return require(id);
  });
  const conversation = new exports.CodexNativeConversation({ employeeId: 'agent', sessionId: 'chat',
    input: { prompt: '' }, mailbox: { peekNativeUserEntries: () => [] }, tools: {},
    write: message => writes.push(message), emit() {}, finish() {} });
  conversation.threadId = 'thread'; conversation.turnId = 'turn';
  return { writes, calls, conversation, send: params => conversation.receive({ id: 7, method: 'mcpServer/elicitation/request', params }) };
}

test('confirmation waits for the original decision and returns it once', async () => {
  for (const action of ['accept', 'decline']) {
    const h = harness(); h.send(request());
    assert.equal(h.writes.length, 0);
    assert.equal(h.conversation.pendingMcpCalls.size, 1);
    h.send(request()); assert.equal(h.calls.length, 1);
    h.calls[0].resolve({ action }); await flush();
    assert.equal(h.writes.length, 1); assert.equal(h.writes[0].result.action, action);
    assert.equal(h.conversation.pendingMcpCalls.size, 0);
  }
});

test('unavailable, foreign, and unsupported approvals do not impersonate user rejection', async () => {
  const h = harness(); h.send(request());
  h.calls[0].reject(Error('Approval UI unavailable; no user decision was made')); await flush();
  assert.match(h.writes[0].error.message, /no user decision/);
  assert.equal(h.writes[0].result, undefined);
  for (const params of [{ ...request(), turnId: 'old' },
    { ...request(), requestedSchema: { type: 'object', properties: { password: { type: 'string' } } } },
    { ...request(), mode: 'url' }, { ...request(), serverName: 'cua_repl' }]) {
    const invalid = harness(); invalid.send(params);
    assert.equal(invalid.calls.length, 0); assert.equal(invalid.writes[0].error.code, -32602);
  }
});

test('native resolution aborts its exact waiter without sending a second RPC response', async () => {
  const h = harness(); h.send(request());
  h.conversation.receive({ method: 'serverRequest/resolved', params: { threadId: 'foreign', requestId: 7 } });
  assert.equal(h.calls[0].options.signal.aborted, false);
  h.conversation.receive({ method: 'serverRequest/resolved', params: { threadId: 'thread', requestId: 7 } });
  await flush(); assert.equal(h.calls[0].options.signal.aborted, true);
  assert.equal(h.writes.length, 0); assert.equal(h.conversation.pendingMcpCalls.size, 0);
});












test('durable handoff returns only the approval service decision and preserves rejection reason', async () => {
  for (const status of ['approved', 'rejected', 'aborted']) {
    const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'native-mcp-approval-'));
    let entry, resolveDecision;
    const service = {
      ensureStorageLoaded: async () => {},
      registerPendingApproval: value => { entry = value; },
      getPendingApproval: () => entry,
      waitForApprovalResolution: () => new Promise(resolve => { resolveDecision = resolve; }),
      consumePendingApproval: () => { entry = null; },
    };
    const module = load('codex-native-mcp-approval.ts', id => {
      if (id === 'tsyringe') return { container: { resolve: token => token === 'StorageManager' ? {} : service } };
      if (id.endsWith('/desktop-approvals')) return { PausedToolService: class {} };
      if (id.endsWith('/session-path-resolver')) return { resolveSessionPath: () => directory };
      if (id.endsWith('/session-config-utils')) return { writeSessionConfigFile: (file, value) => fs.promises.writeFile(file, JSON.stringify(value)) };
      return require(id);
    });
    try {
      const pending = module.requestCodexMcpApproval({ employeeId: 'agent', sessionId: 'chat',
        threadId: 'thread', turnId: 'turn', request: request(), signal: new AbortController().signal });
      while (!resolveDecision) await flush();
      assert.equal(entry.pausedType, 'tool');
      assert.equal(entry.executionOwnerPid, process.pid);
      const files = fs.readdirSync(path.join(directory, 'tool-use'));
      assert.equal(files.length, 1);
      assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'tool-use', files[0]))).response.status, 'pending_approval');
      resolveDecision({ status, entry: { ...entry, message: 'Explicit fixture rejection' } });
      if (status === 'aborted') await assert.rejects(pending, /no user decision/);
      else {
        const result = await pending;
        assert.equal(result.action, status === 'approved' ? 'accept' : 'decline');
        if (status === 'rejected') assert.equal(result._meta.reason, 'Explicit fixture rejection');
      }
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  }
});
