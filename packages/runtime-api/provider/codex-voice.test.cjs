const test = require('node:test');
const assert = require('node:assert/strict');
const { createCodexVoiceGateway } = require('./codex-voice.cjs');
const offer = { callId: '24385558-d08a-4ec4-bce7-b651aeebc225', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n', voice: 'juniper' };

test('builtin voice starts and stops on the original native thread without a second chat or client dispatcher', async () => {
  const requests = []; let receive;
  const rpc = { generation: 1, provider: 'codex', subscribe: listener => { receive = listener; return () => {}; },
    request: async (method, params) => {
      requests.push({ method, params });
      if (method === 'thread/turns/list') return { data: [
        { items: [{ type: 'agentMessage', text: 'Remembered copper lantern.' }] },
        { items: [{ type: 'userMessage', content: [{ type: 'text', text: 'Remember copper lantern.' }] }] },
      ] };
      if (method === 'thread/realtime/start') queueMicrotask(() => receive({ method: 'thread/realtime/sdp', params: { threadId: 'original', sdp: 'v=0\r\nanswer' } }));
      return {};
    } };
  const voice = createCodexVoiceGateway(rpc, () => true, ['juniper'], { getThreadId: async () => 'original' });
  assert.deepEqual(await voice.gateway.answerOffer(offer), { sdp: 'v=0\r\nanswer' });
  assert.deepEqual(requests[0], { method: 'thread/turns/list', params: { threadId: 'original', limit: 20, sortDirection: 'desc', itemsView: 'full' } });
  const start = requests[1];
  assert.equal(start.method, 'thread/realtime/start');
  assert.equal(start.params.threadId, 'original');
  for (const legacy of ['model', 'prompt', 'includeStartupContext']) assert.equal(start.params[legacy], undefined);
  assert.equal(start.params.clientManagedHandoffs, false);
  assert.equal(start.params.initialItems[0].role, 'developer');
  assert.match(start.params.initialItems[0].text, /same Codex chat/);
  assert.deepEqual(start.params.initialItems.slice(1), [
    { role: 'user', text: 'Remember copper lantern.' },
    { role: 'assistant', text: 'Remembered copper lantern.' },
  ]);
  await voice.gateway.stop(offer.callId);
  assert.deepEqual(requests.map(request => request.method), ['thread/turns/list', 'thread/realtime/start', 'thread/realtime/stop']);
  assert.equal(requests[2].params.threadId, 'original');
});

test('voice can be the first interaction on a new native thread', async () => {
  const requests = [];
  let receive;
  const voice = createCodexVoiceGateway({
    generation: 1,
    provider: 'codex',
    subscribe: listener => { receive = listener; return () => {}; },
    request: async (method, params) => {
      requests.push({ method, params });
      if (method === 'thread/turns/list') {
        throw Object.assign(
          new Error('thread fresh is not materialized yet; thread/turns/list is unavailable before first user message'),
          { code: -32600 },
        );
      }
      if (method === 'thread/realtime/start') {
        receive({ method: 'thread/realtime/sdp', params: { threadId: 'fresh', sdp: 'v=0 answer' } });
      }
      return {};
    },
  }, () => true, ['juniper'], { getThreadId: async () => 'fresh' });

  assert.deepEqual(await voice.gateway.answerOffer(offer), { sdp: 'v=0 answer' });
  assert.deepEqual(requests.map(({ method }) => method), ['thread/turns/list', 'thread/realtime/start']);
  assert.equal(requests[1].params.threadId, 'fresh');
  assert.deepEqual(requests[1].params.initialItems.map(({ role }) => role), ['developer']);
  await voice.gateway.stop(offer.callId);
});

test('voice startup diagnostics identify native failure stage without logging credentials, SDP or account details', async context => {
  const diagnostics = [];
  context.mock.method(console, 'warn', (...values) => diagnostics.push(values));
  const voice = createCodexVoiceGateway({ generation: 1, provider: 'codex', subscribe: () => () => {},
    request: async method => {
      if (method === 'thread/turns/list') return { data: [] };
      if (method === 'thread/realtime/start') throw Object.assign(Error('HTTP 404 at https://example.invalid?token=fixture-secret account@example.invalid'), { code: -32603 });
      return {};
    } }, () => true, ['juniper'], { getThreadId: async () => 'original' });
  await assert.rejects(voice.gateway.answerOffer(offer));
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0][1].stage, 'thread/realtime/start');
  assert.equal(diagnostics[0][1].category, 'not_found');
  assert.equal(diagnostics[0][1].status, 404);
  assert.equal(diagnostics[0][1].code, -32603);
  assert.equal(JSON.stringify(diagnostics).includes('fixture-secret'), false);
  assert.equal(JSON.stringify(diagnostics).includes('account@'), false);
  assert.equal(JSON.stringify(diagnostics).includes(offer.sdp), false);
});


test('Grok voice aliases round-trip through Codex RPC enum without changing Codex voices', () => {
  const { codexVoiceWireName, grokVoiceFromCodexWire } = require('./codex-voice.cjs');
  for (const voice of ['eve','ara','rex','sal','leo']) {
    assert.equal(grokVoiceFromCodexWire(codexVoiceWireName(voice)), voice);
    assert.equal(grokVoiceFromCodexWire(voice), voice);
  }
  assert.equal(codexVoiceWireName('juniper'), 'juniper');
  assert.equal(grokVoiceFromCodexWire('unsupported'), undefined);
});
