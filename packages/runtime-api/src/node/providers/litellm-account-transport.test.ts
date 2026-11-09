import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { createLiteLLMAccountTransport } from './litellm-account-transport';
import { litellmWorkerSource } from './litellm-worker-source';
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
    if (req.url?.endsWith('/chat/completions')) {
      if (req.headers.authorization === 'Bearer xai-tools') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'chatcmpl_xai', object: 'chat.completion', created: 1, model: body.model,
          choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_xai', type: 'function', function: { name: body.tools[0].function.name, arguments: '{"value":"ok"}' } }] }, finish_reason: 'tool_calls' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })); return;
      }
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const chunk = { id: 'chatcmpl_fixture', object: 'chat.completion.chunk', created: 1, model: body.model };
        res.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: { role: 'assistant', content: 'CHAT_OK' }, finish_reason: null }] })}\n\n`);
        if (body.messages?.[0]?.content === 'interrupt-chat') {
          const timer = setTimeout(() => res.destroy(), 1500); res.once('close', () => clearTimeout(timer)); return;
        }
        res.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
        res.end('data: [DONE]\n\n');
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'chatcmpl_fixture', object: 'chat.completion', created: 1, model: body.model,
          choices: [{ index: 0, message: { role: 'assistant', content: 'CHAT_OK' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      }
      return;
    }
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
  await t.test('Chat Completions JSON retains its protocol and admitted account', async () => {
    const result = await transport('chat-account').dispatch(Buffer.from(JSON.stringify({ model: 'fixture',
      messages: [{ role: 'user', content: 'hello' }] })), undefined, 'chat-completions');
    try {
      assert.equal(result.response.status, 200); const body = await result.response.json() as any;
      assert.equal(body.object, 'chat.completion'); assert.equal(body.choices[0].message.content, 'CHAT_OK');
      const request = seen[seen.length - 1]; assert.equal(request.path, '/v1/chat/completions');
      assert.equal(request.authorization, 'Bearer chat-account'); assert.equal(request.body.model, 'gpt-4o');
      assert.deepEqual(request.body.messages, [{ role: 'user', content: 'hello' }]);
    } finally { await result.release(); }
  });
  await t.test('Chat Completions streaming finishes with valid SSE records and DONE', async () => {
    const result = await transport('chat-stream-account').dispatch(Buffer.from(JSON.stringify({ model: 'fixture',
      messages: [{ role: 'user', content: 'hello' }], stream: true })), undefined, 'chat-completions');
    try {
      assert.equal(result.response.status, 200); assert.match(result.response.headers.get('content-type')!, /text\/event-stream/);
      const output = await result.response.text(); const records = output.trim().split('\n\n').map(value => value.replace(/^data: /, ''));
      assert.equal(records.pop(), '[DONE]'); const events = records.map(value => JSON.parse(value));
      assert.equal(events[0].choices[0].delta.content, 'CHAT_OK');
      assert.equal(events[events.length - 1].choices[0].finish_reason, 'stop');
      assert.ok(events.every(value => value.object === 'chat.completion.chunk'));
    } finally { await result.release(); }
  });
  await t.test('Chat Completions rejects credential overrides and tools owned by remote executors', async () => {
    const count = seen.length, value = transport('chat-account');
    for (const extra of [{ api_key: 'injected' }, { tools: [{ type: 'mcp', server_url: 'http://127.0.0.1:1' }] }])
      await assert.rejects(value.dispatch(Buffer.from(JSON.stringify({ model: 'fixture', messages: [{ role: 'user', content: 'hello' }], ...extra })), undefined, 'chat-completions'));
    assert.equal(seen.length, count);
  });
  await t.test('an interrupted Chat Completions stream cannot manufacture completion', async () => {
    const count = seen.length;
    const result = await transport('chat-interrupt-account').dispatch(Buffer.from(JSON.stringify({ model: 'fixture',
      messages: [{ role: 'user', content: 'interrupt-chat' }], stream: true })), undefined, 'chat-completions');
    try { await assert.rejects(result.response.text()); assert.equal(seen.length - count, 1); }
    finally { await result.release(); }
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
  await t.test('xAI namespace tools use the reversible SDK Chat adapter', async () => {
    const result = await transport('xai-tools', 'xai', 'grok-4.7').dispatch(Buffer.from(JSON.stringify({
      model: 'grok-4.7', input: 'lookup', prompt_cache_key: 'fixture-affinity', tools: [{ type: 'namespace', name: 'functions',
        tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object', properties: { value: { type: 'string' } } } }] }],
    })));
    try { assert.equal(result.response.status, 200); const body = await result.response.json() as any;
      assert.equal(body.output[0].name, 'lookup'); assert.equal(body.output[0].namespace, 'functions');
      assert.deepEqual(JSON.parse(body.output[0].arguments), { value: 'ok' });
      assert.equal(seen.at(-1)!.path, '/v1/chat/completions');
      assert.equal(seen.at(-1)!.body.tools[0].type, 'function');
      assert.equal(seen.at(-1)!.body.prompt_cache_key, undefined);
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

test('Codex Chat Completions uses the SDK Responses adapter at the fixed vendor endpoint', { timeout: 60000 }, async () => {
  assert.ok(python, 'Set AGLIT_TEST_LITELLM_PYTHON to the isolated pinned LiteLLM venv');
    // Intercept only the SDK's HTTP client inside this disposable interpreter.
    // Native connection validation is not weakened to allow a fixture base URL.
    const interception = String.raw`
import httpx, json, sys, os
os.environ['LITELLM_LOCAL_MODEL_COST_MAP'] = 'True'
os.environ['DO_NOT_TRACK'] = '1'
os.environ['PYTHON_DOTENV_DISABLED'] = '1'
import litellm
fixture_completion = litellm.acompletion
async def checked_completion(*args, **kwargs):
    try:
        return await fixture_completion(*args, **kwargs)
    except BaseException as error:
        sys.__stderr__.write('Synthetic fixture SDK failure: '+str(error)+'\n')
        raise
litellm.acompletion = checked_completion
async def fixture_send(self, request, *args, **kwargs):
    assert str(request.url) == 'https://chatgpt.com/backend-api/codex/responses'
    assert request.headers.get('authorization') == 'Bearer fixture-token'
    assert request.headers.get('ChatGPT-Account-Id') == 'fixture-upstream-account'
    assert request.headers.get('originator') == 'codex_cli_rs'
    body = json.loads(request.content)
    assert body['model'] == 'fixture-codex' and body['store'] is False
    assert body.get('stream') is True and isinstance(body.get('instructions'), str)
    assert 'SDK_CHAT_BRIDGE' in json.dumps(body['input']) and 'messages' not in body
    response = {'id':'resp_fixture','object':'response','created_at':1,'status':'completed','model':'fixture-codex',
        'output':[{'id':'msg_fixture','type':'message','role':'assistant','status':'completed',
            'content':[{'type':'output_text','text':'CODEX_CHAT_OK','annotations':[]}]}],
        'usage':{'input_tokens':1,'output_tokens':1,'total_tokens':2}}
    if body.get('stream'):
        events = [{'type':'response.created','response':dict(response,status='in_progress',output=[])},
            {'type':'response.output_text.delta','item_id':'msg_fixture','output_index':0,'content_index':0,'delta':'CODEX_CHAT_OK'},
            {'type':'response.completed','response':response}]
        payload = ''.join('data: '+json.dumps(event)+'\n\n' for event in events)+'data: [DONE]\n\n'
        return httpx.Response(200,request=request,headers={'content-type':'text/event-stream'},content=payload.encode())
    return httpx.Response(200,request=request,headers={'content-type':'application/json'},json=response)
httpx.AsyncClient.send = fixture_send
`;
    for (const stream of [false, true]) {
      const child = spawn(python, ['-I', '-u', '-c', interception + litellmWorkerSource], { stdio: ['pipe', 'pipe', 'pipe'],
        env: { PATH: process.env.PATH, ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}) } });
      const chunks: Buffer[] = [], errors: Buffer[] = [];
      child.stdout.on('data', value => chunks.push(value)); child.stderr.on('data', value => errors.push(value));
      const done = once(child, 'close'), timeout = setTimeout(() => child.kill('SIGKILL'), 20000);
      child.stdin.end(JSON.stringify({ protocol: 'chat-completions', binding: { provider: 'codex', model: 'fixture-codex',
        baseUrl: 'https://chatgpt.com/backend-api/codex', apiKey: 'fixture-token', upstreamAccountId: 'fixture-upstream-account' },
        request: { model: 'fixture-codex', messages: [{ role: 'user', content: 'SDK_CHAT_BRIDGE' }], stream } }));
      try {
        const [code] = await done; const output = Buffer.concat(chunks).toString('utf8'), split = output.indexOf('\n');
        assert.equal(code, 0, Buffer.concat(errors).toString('utf8') + output);
        assert.equal(JSON.parse(output.slice(0, split)).status, 200);
        const body = output.slice(split + 1);
        if (stream) { assert.match(body, /chat\.completion\.chunk/); assert.match(body, /CODEX_CHAT_OK/); assert.match(body, /data: \[DONE\]\n\n$/); }
        else { const response = JSON.parse(body); assert.equal(response.object, 'chat.completion'); assert.equal(response.choices[0].message.content, 'CODEX_CHAT_OK'); }
      } finally { clearTimeout(timeout); if (child.exitCode === null) child.kill('SIGKILL'); }
    }
  });

test('Copilot non-reasoning chat models retain tool calls with inherited Codex reasoning', { timeout: 60000 }, async () => {
  assert.ok(python);
  const interception = String.raw`
import httpx, json, os
os.environ['LITELLM_LOCAL_MODEL_COST_MAP'] = 'True'
async def fixture_send(self, request, *args, **kwargs):
    assert str(request.url) == 'https://api.githubcopilot.com/chat/completions'
    body = json.loads(request.content)
    assert body['model'] == 'gpt-4.1'
    assert 'reasoning' not in body and 'reasoning_effort' not in body
    assert len(body['tools']) == 1 and body['tools'][0]['function']['name'] == 'lookup'
    assert body['tool_choice']['function']['name'] == 'lookup'
    return httpx.Response(200, request=request, json={'id':'chatcmpl_fixture','object':'chat.completion',
        'created':1,'model':'gpt-4.1','choices':[{'index':0,'message':{'role':'assistant','content':None,
        'tool_calls':[{'id':'call_lookup','type':'function','function':{'name':'lookup','arguments':'{"value":7}'}}]},
        'finish_reason':'tool_calls'}], 'usage':{'prompt_tokens':1,'completion_tokens':1,'total_tokens':2}})
httpx.AsyncClient.send = fixture_send
`;
  const child = spawn(python, ['-I', '-u', '-c', interception + litellmWorkerSource], {
    stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH },
  });
  const chunks: Buffer[] = []; child.stdout.on('data', value => chunks.push(value)); child.stderr.resume();
  const done = once(child, 'close'), timer = setTimeout(() => child.kill('SIGKILL'), 20000);
  child.stdin.end(JSON.stringify({ binding: { provider: 'openai', model: 'chat_completions/gpt-4.1',
    baseUrl: 'https://api.githubcopilot.com/', apiKey: 'fixture', credentialKind: 'github-copilot' },
    request: { model: 'gpt-4.1', input: 'Use lookup', stream: false, reasoning: { effort: 'medium' },
      tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object', properties: { value: { type: 'number' } }, required: ['value'] } }],
      tool_choice: { type: 'function', name: 'lookup' } } }));
  try {
    const [code] = await done, output = Buffer.concat(chunks).toString('utf8'), split = output.indexOf('\n');
    assert.equal(code, 0); assert.equal(JSON.parse(output.slice(0, split)).status, 200, output);
    const response = JSON.parse(output.slice(split + 1));
    assert.equal(response.output[0].type, 'function_call'); assert.equal(response.output[0].name, 'lookup');
    assert.deepEqual(JSON.parse(response.output[0].arguments), { value: 7 });
  } finally { clearTimeout(timer); if (child.exitCode === null) child.kill('SIGKILL'); }
});
