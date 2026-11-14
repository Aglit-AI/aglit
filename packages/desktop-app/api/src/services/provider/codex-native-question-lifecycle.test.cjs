const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

test('desktop honors native blocking and resolution without manufacturing answers', async () => {
  const file = path.join(__dirname, 'codex-native-invocation.ts');
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
  } }).outputText;
  const writes = [], signals = [], exports = {};
  function load(id) {
    if (id.endsWith('/codex-adapter')) return require('@aglit-ai/runtime-api/provider/codex-adapter');
    if (id.endsWith('/rpc')) return require('@aglit-ai/runtime-api/provider/rpc');
    if (id === './codex-native-user-input') return { requestCodexUserInput: ({ signal }) => {
      signals.push(signal);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('Resolved by native Codex')), { once: true }));
    } };
    if (id.startsWith('.') || id.startsWith('@aglit-ai/')) return {};
    return require(id);
  }
  vm.runInNewContext(source, { require: load, exports, module: { exports }, AbortController,
    performance, setInterval, clearInterval, setTimeout, console, process, Buffer });
  const conversation = new exports.CodexNativeConversation({ employeeId: 'agent', sessionId: 'chat',
    input: { prompt: '' }, mailbox: { peekNativeUserEntries: () => [] }, tools: {},
    write: message => writes.push(message), emit() {}, finish() {} });
  conversation.threadId = 'thread'; conversation.turnId = 'turn';
  const request = { threadId: 'thread', turnId: 'turn', questions: [{ id: 'pick', header: 'Pick', question: 'Choose' }] };
  conversation.receive({ id: 1, method: 'item/tool/requestUserInput', params: { ...request, itemId: 'nonblocking', isBlocking: false } });
  assert.equal(conversation.pendingMcpCalls.size, 0);
  conversation.receive({ id: 2, method: 'item/tool/requestUserInput', params: { ...request, itemId: 'blocking', isBlocking: true } });
  assert.equal(conversation.pendingMcpCalls.size, 1);
  conversation.receive({ method: 'serverRequest/resolved', params: { threadId: 'foreign', requestId: 2 } });
  assert.equal(signals[1].aborted, false);
  conversation.receive({ method: 'serverRequest/resolved', params: { threadId: 'thread', requestId: 1 } });
  assert.equal(signals[0].aborted, true);
  assert.equal(conversation.pendingMcpCalls.size, 1);
  conversation.receive({ method: 'serverRequest/resolved', params: { threadId: 'thread', requestId: 2 } });
  assert.equal(signals[1].aborted, true);
  assert.equal(conversation.pendingMcpCalls.size, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(conversation.nativeQuestions.size, 0);
  assert.equal(writes.length, 0);
});

test('native question hook permits the builtin while preserving command denial', () => {
  const cp = require('node:child_process');
  const root = path.join(process.env.HOME, '.aglit-ai/pipelines/tool-preview-repair-20261102');
  const home = fs.mkdtempSync(path.join(root, 'question-hook-'));
  try {
    const file = path.join(__dirname, 'adapters/codex-mcp-only-guard.ts');
    const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText;
    const exports = {};
    vm.runInNewContext(compiled, { exports, module: { exports } });
    const policy = Buffer.from(JSON.stringify({ home, nativeIoEnabled: false, tools: [] })).toString('base64url');
    const run = name => cp.spawnSync(process.execPath, ['-e', exports.CODEX_MCP_ONLY_GUARD, 'guard.cjs', policy], {
      input: JSON.stringify({ tool_name: name }), encoding: 'utf8', timeout: 2000,
    });
    for (const name of ['request_user_input', 'get_goal', 'create_goal', 'update_goal']) {
      const native = run(name);
      assert.equal(native.status, 0, name);
      assert.equal(native.stdout, '', name);
    }
    for (const name of ['exec_command', 'request_user_input;exec_command', 'RequestUserInput']) {
      const denied = run(name);
      assert.equal(denied.status, 0);
      assert.equal(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision, 'deny');
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
