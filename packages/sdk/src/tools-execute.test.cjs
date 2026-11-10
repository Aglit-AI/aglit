const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

const compiled = transformSync(fs.readFileSync(path.join(__dirname, 'tools-execute.ts'), 'utf8'),
  { loader: 'ts', format: 'cjs' }).code;

function fixture(env = {}) {
  const calls = [];
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module, exports: module.exports, Response, process: { env },
    require(id) {
      if (id === './local-client') return { async callLocalSdk(request) {
        calls.push(request);
        return { jsonrpc: '2.0', id: request.body.id, result: { isError: false } };
      } };
      return require(id);
    },
  });
  return { calls, executeTool: module.exports.executeTool };
}

const request = () => ({ params: { name: 'p1_chat', arguments: {
  action: 'get', employee_id: 'employee', session_id: 'chat',
  x_aglit_ai_tool_reason: 'Read the existing chat',
} }, context: { employeeId: 'employee', sessionId: 'chat' } });

test('documented minimal SDK calls send a complete envelope with unique correlation IDs', async () => {
  const f = fixture();
  const original = request();
  const first = await f.executeTool({ employeeId: 'employee', request: original });
  await f.executeTool({ employeeId: 'employee', request: original });
  for (const call of f.calls) {
    assert.equal(call.path, '/agents/employee/tools/execute');
    assert.equal(call.body.jsonrpc, '2.0');
    assert.equal(call.body.method, 'tools/call');
    assert.match(call.body.id, /^[a-f0-9-]{36}$/);
    assert.equal(call.body.params, original.params);
    assert.equal(call.body.context, original.context);
  }
  assert.notEqual(f.calls[0].body.id, f.calls[1].body.id);
  assert.equal(first.data.id, f.calls[0].body.id);
  assert.equal(original.id, undefined);
  assert.equal(original.method, undefined);
});

test('explicit envelope, routing and audit metadata are preserved', async () => {
  const f = fixture({ AGLIT_SESSION_ID: 'inherited' });
  await f.executeTool({ employeeId: 'employee', request: {
    ...request(), jsonrpc: '2.0', id: 'original-id', method: 'tools/call',
    _meta: { sessionId: 'explicit', conversationSessionId: 'original-chat', stream: true },
  } });
  const body = f.calls[0].body;
  assert.equal(body.id, 'original-id');
  assert.equal(body.context.sessionId, 'chat');
  assert.equal(body._meta.sessionId, 'explicit');
  assert.equal(body._meta.conversationSessionId, 'original-chat');
  assert.equal(body._meta.stream, true);
});

test('minimal calls retain inherited session metadata', async () => {
  const f = fixture({ AGLIT_SESSION_ID: 'inherited' });
  await f.executeTool({ employeeId: 'employee', request: request() });
  assert.equal(f.calls[0].body._meta.sessionId, 'inherited');
  assert.equal(f.calls[0].body._meta.conversationSessionId, 'inherited');
});

test('a missing tool reason is rejected before transport', async () => {
  const f = fixture();
  const input = request();
  delete input.params.arguments.x_aglit_ai_tool_reason;
  await assert.rejects(f.executeTool({ employeeId: 'employee', request: input }), /reason is required/);
  assert.equal(f.calls.length, 0);
});
