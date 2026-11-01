import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { createLiteLLMAccountTransport } from './litellm-account-transport';
import { createModelAccountPool, type ModelPoolAccount } from './model-account-pool';

const python = process.env.AGLIT_TEST_LITELLM_PYTHON!;
const textResponse = { id: 'resp_fixture', object: 'response', created_at: 1, status: 'completed', model: 'fixture',
  output: [{ id: 'msg_fixture', type: 'message', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: 'POOL_OK', annotations: [] }] }],
  usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };

test('actual LiteLLM SDK: account rotation, streaming, translation, isolation and cancellation', { timeout: 120000 }, async t => {
  assert.ok(python, 'Set AGLIT_TEST_LITELLM_PYTHON to the isolated pinned LiteLLM venv');
  const seen: { path: string; authorization: string; body: any }[] = [];
  const sockets = new Set<import('node:net').Socket>();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    seen.push({ path: req.url!, authorization: req.headers.authorization!, body });
    if (req.headers.authorization === 'Bearer expired-key') { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":{"message":"expired","type":"authentication_error"}}'); return; }
    if (body.model === 'wait') return;
    if (body.input === 'interrupt') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ type: 'response.created', response: { ...textResponse, status: 'in_progress', output: [] } })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', item_id: 'msg_fixture', output_index: 0, content_index: 0, delta: 'PARTIAL' })}\n\n`);
      const timer = setTimeout(() => res.destroy(), 2000); res.once('close', () => clearTimeout(timer)); return;
    }
    if (req.url?.endsWith('/messages')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'msg_fixture', type: 'message', role: 'assistant', model: body.model,
        content: [{ type: 'tool_use', id: 'call_fixture', name: body.tools?.[0]?.name ?? 'lookup', input: { value: 'ok' } }],
        stop_reason: 'tool_use', stop_sequence: null, usage: { input_tokens: 2, output_tokens: 3 } })); return;
    }
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [{ type: 'response.created', response: { ...textResponse, status: 'in_progress', output: [] } },
        { type: 'response.output_text.delta', item_id: 'msg_fixture', output_index: 0, content_index: 0, delta: 'POOL_OK' },
        { type: 'response.completed', response: textResponse }]) res.write(`data: ${JSON.stringify(event)}\n\n`);
      res.end('data: [DONE]\n\n');
    } else { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(textResponse)); }
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const lifetime = new AbortController(); let owner = true;
  const assertOwner = async () => { if (!owner) throw Error('revoked'); };
  const account = (id: string, expiresAt?: number): ModelPoolAccount => ({ ownerId: 'owner', id, revision: '1', available: true, models: ['fixture'], expiresAt });
  let accounts = [account('already-expired', 1), account('expired-key'), account('good-key')];
  const transports = new Set<ReturnType<typeof createLiteLLMAccountTransport>>();
  const transport = (id: string, provider = 'openai', model = 'fixture', apiKey = id) => {
    const value = createLiteLLMAccountTransport({ ownerId: 'owner', accountId: id, provider, python, signal: lifetime.signal, assertOwner,
      readBinding: async () => ({ ownerId: 'owner', accountId: id, provider, baseUrl, apiKey,
        models: [{ id: model, gatewayModel: provider === 'openai' && model === 'fixture' ? 'gpt-4o' : model }] }) });
    transports.add(value); return value;
  };
  const pool = createModelAccountPool({ ownerId: 'owner', poolId: 'pool', signal: lifetime.signal, assertOwner,
    readAccounts: async () => accounts, transport: value => transport(value.id) });
  t.after(async () => { lifetime.abort(); pool.close(); for (const value of transports) value.close(); for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); });

  await t.test('expired credentials skipped; 401 rotates before exposing stream', async () => {
    const result = await pool.dispatch(Buffer.from(JSON.stringify({ model: 'fixture', input: 'hello', stream: true })), lifetime.signal);
    try { assert.equal(result.response.status, 200); assert.match(await result.response.text(), /POOL_OK/); }
    finally { await result.release(); }
    assert.deepEqual(seen.map(value => value.authorization), ['Bearer expired-key', 'Bearer good-key']);
  });
  await t.test('credential override rejected before provider request', async () => {
    const count = seen.length, value = transport('good-key');
    await assert.rejects(value.dispatch(Buffer.from('{"model":"fixture","input":"hello","api_key":"injected"}')));
    assert.equal(seen.length, count);
  });
  await t.test('provider OAuth tokens retain the native credential size budget', async () => {
    const result = await transport('long-token-account', 'openai', 'fixture', 'a'.repeat(5000)).dispatch(Buffer.from('{"model":"fixture","input":"hello"}'));
    try { assert.equal(result.response.status, 200); assert.match(await result.response.text(), /POOL_OK/); }
    finally { await result.release(); }
  });
  await t.test('Anthropic tools translate to Responses function calls', async () => {
    const value = transport('anthropic-key', 'anthropic', 'claude-sonnet-4-5');
    const result = await value.dispatch(Buffer.from(JSON.stringify({ model: 'claude-sonnet-4-5', input: 'use lookup',
      tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] } }] })));
    try { const body = await result.response.json() as any;
      assert.equal(result.response.status, 200); assert.equal(body.output[0].type, 'function_call');
      assert.equal(body.output[0].name, 'lookup'); assert.deepEqual(JSON.parse(body.output[0].arguments), { value: 'ok' });
      const request = seen[seen.length - 1]; assert.ok(request.path.endsWith('/messages')); assert.equal(request.body.tools[0].input_schema.type, 'object');
    } finally { await result.release(); }
  });
  await t.test('concurrent accounts keep credentials separate', async () => {
    await Promise.all(['account-a', 'account-b'].map(async id => {
      const result = await transport(id).dispatch(Buffer.from('{"model":"fixture","input":"hello"}'));
      try { assert.equal(result.response.status, 200); assert.match(await result.response.text(), /POOL_OK/); } finally { await result.release(); }
    }));
    assert.ok(seen.some(value => value.authorization === 'Bearer account-a'));
    assert.ok(seen.some(value => value.authorization === 'Bearer account-b'));
  });
  await t.test('tool results reach Anthropic without running tools in LiteLLM', async () => {
    const result = await transport('anthropic-key', 'anthropic', 'claude-sonnet-4-5').dispatch(Buffer.from(JSON.stringify({
      model: 'claude-sonnet-4-5', input: [{ role: 'user', content: 'lookup' },
        { type: 'function_call', call_id: 'call_fixture', name: 'lookup', arguments: '{"value":"ok"}' },
        { type: 'function_call_output', call_id: 'call_fixture', output: 'TOOL_RESULT_OK' }],
      tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object', properties: {} } }],
    })));
    try { assert.equal(result.response.status, 200); await result.response.text();
      assert.match(JSON.stringify(seen[seen.length - 1].body.messages), /TOOL_RESULT_OK/);
    } finally { await result.release(); }
    const count = seen.length;
    await assert.rejects(transport('good-key').dispatch(Buffer.from('{"model":"fixture","input":"hi","tools":[{"type":"mcp","server_url":"http://127.0.0.1:1"}]}')));
    assert.equal(seen.length, count);
  });
  await t.test('Codex namespace tools translate for Anthropic', async () => {
    const result = await transport('anthropic-key', 'anthropic', 'claude-sonnet-4-5').dispatch(Buffer.from(JSON.stringify({
      model: 'claude-sonnet-4-5', input: 'lookup', tools: [{ type: 'namespace', name: 'functions',
        tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object', properties: {} } }] }],
    })));
    try { assert.equal(result.response.status, 200); const body = await result.response.json() as any;
      assert.equal(body.output[0].name, 'lookup'); assert.equal(body.output[0].namespace, 'functions');
      assert.ok(seen[seen.length - 1].body.tools.length > 0);
    } finally { await result.release(); }
  });
  await t.test('cancel kills an in-flight worker', async () => {
    const abort = new AbortController(); const pending = transport('good-key', 'openai', 'wait').dispatch(Buffer.from('{"model":"wait","input":"hello"}'), abort.signal);
    const deadline = Date.now() + 10000;
    while (!seen.some(value => value.body.model === 'wait') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    assert.ok(seen.some(value => value.body.model === 'wait'));
    abort.abort(); await assert.rejects(pending);
  });
  await t.test('SDK stream interruption is an error, with no account replay', async () => {
    const count = seen.length;
    const streamingPool = createModelAccountPool({ ownerId: 'owner', poolId: 'stream-test', signal: lifetime.signal, assertOwner,
      readAccounts: async () => [account('stream-a'), account('stream-b')], transport: value => transport(value.id) });
    const result = await streamingPool.dispatch(Buffer.from('{"model":"fixture","input":"interrupt","stream":true}'), lifetime.signal);
    try { await assert.rejects(result.response.text()); assert.equal(seen.length - count, 1); }
    finally { await result.release(); streamingPool.close(); }
  });
  await t.test('owner revocation denies inference and catalog', async () => {
    owner = false; await assert.rejects(pool.models());
    await assert.rejects(pool.dispatch(Buffer.from('{"model":"fixture","input":"hello"}'), lifetime.signal));
    owner = true; accounts = [{ ...account('foreign'), ownerId: 'another-owner' }]; await assert.rejects(pool.models());
  });
});
