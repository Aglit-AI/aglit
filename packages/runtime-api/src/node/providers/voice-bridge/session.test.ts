import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { resamplePcm16 } from './audio.ts';
import { delegationEvent, readHarnessMessage } from './codex-sideband.ts';
import { openAiCallId, openAiRealtimeCallUrl, openAiSidebandUrl } from './providers/openai.ts';
import { connectTranslatedVoice } from './session.ts';
import { createModelConnectionRealtimeBroker } from '../model-connection-realtime-broker.ts';

const offer = JSON.stringify({
  sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n',
  session: { voice: 'juniper' },
});
const callsPath = '/backend-api/codex/realtime/calls?intent=quicksilver&architecture=avas';

function post(port, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1', port, path: callsPath, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function brokerServer(voiceProvider) {
  const signal = new AbortController();
  let accountReads = 0;
  const broker = createModelConnectionRealtimeBroker({
    signal: signal.signal,
    voiceProvider,
    authenticate: () => true,
    account: async () => {
      accountReads++;
      return {
        namespace: 'ns', connectionId: 'local:test', assertCurrent: async () => {},
        headers: async () => ({ authorization: 'Bearer test', 'chatgpt-account-id': 'acct' }),
      };
    },
  });
  const server = http.createServer((req, res) => { void broker.handle(req, res); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    accountReads: () => accountReads,
    async close() { signal.abort(); broker.close(); server.closeAllConnections(); await new Promise(resolve => server.close(() => resolve())); },
  };
}

function waitFor(predicate, label) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (predicate()) { clearInterval(timer); resolve(); }
      else if (Date.now() - started > 2000) { clearInterval(timer); reject(new Error(label)); }
    }, 10);
  });
}

let fetchGate = Promise.resolve();
function withFetch(mock, run) {
  const result = fetchGate.then(async () => {
    const previous = globalThis.fetch;
    globalThis.fetch = mock;
    try { return await run(); }
    finally { globalThis.fetch = previous; }
  });
  fetchGate = result.then(() => {}, () => {});
  return result;
}

function socketServer() {
  return new Promise(resolve => {
    const incoming = [];
    let request = null;
    const sockets = new WebSocketServer({ port: 0, host: '127.0.0.1' }, () => {
      resolve({
        sockets, incoming, request: () => request,
        url: 'ws://127.0.0.1:' + sockets.address().port + '/',
        async close() {
          for (const client of sockets.clients) client.terminate();
          await new Promise(done => sockets.close(() => done()));
        },
      });
    });
    sockets.on('connection', (client, incomingRequest) => {
      request = incomingRequest;
      client.on('error', () => {});
      client.on('message', data => incoming.push(JSON.parse(data.toString())));
    });
  });
}

test('a provider tool call becomes a Codex delegation', () => {
  const event = JSON.parse(delegationEvent({
    callId: 'call_1', name: 'delegate_to_employee', arguments: JSON.stringify({ request: 'What is 2+2?' }),
  }));
  assert.equal(event.type, 'delegation.created');
  assert.equal(event.item.type, 'delegation');
  assert.equal(event.item.target, 'client');
  assert.equal(event.item.id, 'call_1');
  assert.deepEqual(event.item.content, [{ type: 'input_text', text: 'What is 2+2?' }]);
  assert.deepEqual(readHarnessMessage(JSON.stringify({
    type: 'session.context.append', channel: 'speakable', content: [{ type: 'input_text', text: 'The answer is 4.' }],
  })), { type: 'speak', text: 'The answer is 4.' });
  assert.equal(readHarnessMessage(JSON.stringify({ type: 'session.context.append', channel: 'commentary', content: [] })), null);
});

test('ChatGPT destinations stay the untranslated call and sideband', () => {
  assert.equal(openAiRealtimeCallUrl('?intent=quicksilver&architecture=avas'),
    'https://chatgpt.com/backend-api/codex/realtime/calls?intent=quicksilver&architecture=avas');
  assert.equal(openAiSidebandUrl('rtc_1', '?intent=quicksilver&architecture=avas', true),
    'wss://api.openai.com/v1/live/rtc_1?intent=quicksilver&architecture=avas');
  assert.equal(openAiSidebandUrl('rtc_1', '?call_id=rtc_1', false), 'wss://api.openai.com/v1/realtime?call_id=rtc_1');
  assert.equal(openAiCallId('/backend-api/codex/realtime/calls/rtc_1'), 'rtc_1');
});

test('PCM16 is resampled between the Codex rate and a provider rate', () => {
  const input = Buffer.alloc(4);
  input.writeInt16LE(0, 0);
  input.writeInt16LE(32767, 2);
  const same = resamplePcm16(input, 24000, 24000);
  assert.notEqual(same, input);
  assert.equal(same.readInt16LE(2), 32767);
  const stretched = resamplePcm16(input, 8000, 16000);
  assert.equal(stretched.length, 8);
  assert.equal(stretched.readInt16LE(0), 0);
  assert.equal(stretched.readInt16LE(4), 32767);
});

test('the default broker still posts the ChatGPT call', async () => {
  const requested = [];
  await withFetch(async input => {
    requested.push(String(input));
    return new Response(JSON.stringify({ error: { type: 'invalid_api_key', code: 'invalid_api_key' } }), {
      status: 401, headers: { 'content-type': 'application/json' },
    });
  }, async () => {
    const server = await brokerServer(undefined);
    try {
      const response = await post(server.port, offer);
      assert.equal(response.status, 401);
      assert.equal(requested.length, 1);
      assert.equal(requested[0], 'https://chatgpt.com/backend-api/codex/realtime/calls?intent=quicksilver&architecture=avas');
      assert.equal(response.body.startsWith('v=0'), false);
      assert.equal(server.accountReads(), 1);
    } finally { await server.close(); }
  });
});

test('a translated provider does not invent an SDP answer or dial ChatGPT', async () => {
  await withFetch(async () => { throw new Error('ChatGPT must not be dialed'); }, async () => {
    const server = await brokerServer('xai');
    try {
      const response = await post(server.port, offer);
      assert.equal(response.status, 503);
      assert.match(JSON.parse(response.body).error, /no configured translated voice transport/);
      assert.equal(response.body.includes('v=0'), false);
      assert.equal(server.accountReads(), 0);
    } finally { await server.close(); }
  });
});

test('an xAI tool call is delegated and the employee reply is returned as audio input', async () => {
  const server = await socketServer();
  const harness = [];
  const audio = [];
  const errors = [];
  let ready = false;
  const session = connectTranslatedVoice({
    provider: 'xai',
    authorization: 'test-secret',
    url: server.url,
    handlers: {
      onReady() { ready = true; },
      onAudio(pcm) { audio.push(pcm); },
      onTranscript() {},
      onToolCall() {},
      onError(error) { errors.push(error.message); },
      onClose() {},
    },
    sendToHarness(json) { harness.push(json); },
  });
  try {
    await waitFor(() => server.incoming.length >= 1, 'xAI session.update was not sent');
    assert.equal(server.request().headers.authorization, 'Bearer test-secret');
    const update = server.incoming[0];
    assert.equal(update.type, 'session.update');
    assert.equal(update.session.voice, 'eve');
    assert.equal(update.session.tools[0].name, 'delegate_to_employee');
    assert.equal(JSON.stringify(update).includes('test-secret'), false);
    const socket = [...server.sockets.clients][0];
    socket.send(JSON.stringify({ type: 'session.updated' }));
    await waitFor(() => ready, 'xAI session was not ready');
    socket.send(JSON.stringify({
      type: 'response.function_call_arguments.done',
      name: 'delegate_to_employee',
      call_id: 'call_1',
      arguments: JSON.stringify({ request: 'What is 2+2?' }),
    }));
    await waitFor(() => harness.length === 1, 'delegation was not created');
    const event = JSON.parse(harness[0]);
    assert.equal(event.type, 'delegation.created');
    assert.equal(event.item.content[0].text, 'What is 2+2?');
    session.fromHarness(JSON.stringify({
      type: 'session.context.append', channel: 'speakable', content: [{ type: 'input_text', text: 'The answer is 4.' }],
    }));
    await waitFor(() => server.incoming.length >= 3, 'xAI tool result was not sent');
    const output = server.incoming[1];
    const created = server.incoming[2];
    assert.equal(output.item.type, 'function_call_output');
    assert.equal(output.item.call_id, 'call_1');
    assert.equal(output.item.output, 'The answer is 4.');
    assert.equal(created.type, 'response.create');
    socket.send(JSON.stringify({ type: 'response.output_audio.delta', delta: Buffer.from([1, 2, 3, 4]).toString('base64') }));
    await waitFor(() => audio.length === 1, 'xAI audio was not delivered');
    assert.deepEqual([...audio[0]], [1, 2, 3, 4]);
    assert.deepEqual(errors, []);
  } finally {
    session.close();
    await server.close();
  }
});

test('a Gemini tool call becomes a delegation and the reply is a tool response', async () => {
  const server = await socketServer();
  const harness = [];
  const errors = [];
  let ready = false;
  const session = connectTranslatedVoice({
    provider: 'gemini',
    apiKey: 'gemini-test-key',
    url: server.url,
    handlers: {
      onReady() { ready = true; },
      onAudio() {},
      onTranscript() {},
      onToolCall() {},
      onError(error) { errors.push(error.message); },
      onClose() {},
    },
    sendToHarness(json) { harness.push(json); },
  });
  try {
    await waitFor(() => server.incoming.length >= 1, 'Gemini setup was not sent');
    assert.equal(String(server.request().url).includes('gemini-test-key'), false);
    const setup = server.incoming[0];
    assert.equal(setup.setup.model, 'models/gemini-3.8-live');
    assert.equal(setup.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');
    assert.equal(setup.setup.tools[0].functionDeclarations[0].name, 'delegate_to_employee');
    const socket = [...server.sockets.clients][0];
    socket.send(JSON.stringify({ setupComplete: {} }));
    await waitFor(() => ready, 'Gemini session was not ready');
    socket.send(JSON.stringify({ toolCall: { functionCalls: [{ id: 'fn_1', name: 'delegate_to_employee', args: { request: 'Open the door' } }] } }));
    await waitFor(() => harness.length === 1, 'Gemini delegation was not created');
    assert.equal(JSON.parse(harness[0]).item.content[0].text, 'Open the door');
    session.fromHarness(JSON.stringify({
      type: 'delegation.function_call_output.create', call_id: 'fn_1', output: 'The door is open.',
    }));
    await waitFor(() => server.incoming.length >= 2, 'Gemini tool response was not sent');
    const response = server.incoming[1];
    assert.equal(response.toolResponse.functionResponses[0].id, 'fn_1');
    assert.equal(response.toolResponse.functionResponses[0].response.result, 'The door is open.');
    assert.deepEqual(errors, []);
  } finally {
    session.close();
    await server.close();
  }
});

test('Claude turns speech into a delegation and speaks the employee reply', async () => {
  const requests = [];
  const spoken = [];
  const harness = [];
  const errors = [];
  let userTranscript = '';
  const session = connectTranslatedVoice({
    provider: 'claude',
    apiKey: 'sk-test',
    speech: {
      async transcribe(pcm, rate) {
        assert.equal(rate, 16000);
        assert.equal(pcm.length, 8);
        return '';
      },
      async synthesize(text) { spoken.push(text); return Buffer.from([9, 0]); },
    },
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      assert.equal(init.headers['x-api-key'], 'sk-test');
      return new Response(JSON.stringify({
        content: [{ type: 'tool_use', id: 'toolu_1', name: 'delegate_to_employee', input: { request: 'Open the door' } }],
      }));
    },
    handlers: {
      onReady() {},
      onAudio() {},
      onTranscript(role, text) { if (role === 'user') userTranscript = text; },
      onToolCall() {},
      onError(error) { errors.push(error.message); },
      onClose() {},
    },
    sendToHarness(json) { harness.push(json); },
  });
  try {
    const quiet = Buffer.alloc(4);
    quiet.writeInt16LE(0, 0);
    quiet.writeInt16LE(1000, 2);
    session.sendCapturedPcm(quiet, 8000);
    session.finishInput();
    await new Promise(resolve => setImmediate(resolve));
    session.sendText('Open the door');
    await waitFor(() => harness.length === 1, 'Claude delegation was not created');
    assert.equal(JSON.parse(harness[0]).item.content[0].text, 'Open the door');
    assert.equal(requests[0].tools[0].name, 'delegate_to_employee');
    assert.equal(requests[0].model, 'claude-sonnet-4-6');
    session.fromHarness(JSON.stringify({
      type: 'session.context.append', channel: 'speakable', content: [{ type: 'input_text', text: 'Done.' }],
    }));
    await waitFor(() => spoken.includes('Done.'), 'employee reply was not spoken');
    assert.equal(userTranscript, '');
    assert.deepEqual(errors, []);
  } finally {
    session.close();
  }
});

function redact(value) {
  return String(value).replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/eyJ[A-Za-z0-9_-]{8,}/g, '[redacted]').slice(0, 300);
}

test('live xAI voice session', { timeout: 45000, skip: process.env.AGLIT_XAI_VOICE_LIVE ? false : 'set AGLIT_XAI_VOICE_LIVE to run' }, async () => {
  const authorization = process.env.XAI_API_KEY;
  assert.equal(typeof authorization, 'string');
  assert.equal(authorization.startsWith('eyJ') || authorization.startsWith('xai-'), true);
  const kinds = [];
  const errors = [];
  let audio = 0;
  let transcript = '';
  const harness = [];
  let settled;
  const done = new Promise(resolve => { settled = resolve; });
  const session = connectTranslatedVoice({
    provider: 'xai',
    authorization,
    handlers: {
      onReady() { kinds.push('ready'); },
      onAudio(pcm) { audio += pcm.length; kinds.push('audio'); if (audio > 0) settled(); },
      onTranscript(role, text) {
        if (role === 'assistant') transcript += text;
        kinds.push(role);
        if (role === 'assistant' && transcript) settled();
      },
      onToolCall(call) { kinds.push('tool:' + call.name); },
      onError(error) { errors.push(redact(error.message)); settled(); },
      onClose() { kinds.push('close'); },
    },
    sendToHarness(json) {
      harness.push(json);
      kinds.push('delegation');
      const event = JSON.parse(json);
      assert.equal(event.type, 'delegation.created');
      assert.equal(typeof event.item.id, 'string');
      session.fromHarness(JSON.stringify({
        type: 'session.context.append', channel: 'speakable',
        content: [{ type: 'input_text', text: 'Hello.' }],
      }));
    },
  });
  try {
    const ready = Date.now();
    while (!kinds.includes('ready') && !errors.length && Date.now() - ready < 15000) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(errors.join(';'), '');
    assert.equal(kinds.includes('ready'), true);
    session.sendText('Say the single word hello.');
    let timer;
    await Promise.race([
      done,
      new Promise(resolve => { timer = setTimeout(resolve, 25000); }),
    ]);
    clearTimeout(timer);
    assert.equal(errors.join(';'), '');
    assert.equal(audio > 0 || transcript.length > 0 || harness.length > 0, true);
    if (harness.length) {
      const replied = Date.now();
      while (audio === 0 && !transcript && Date.now() - replied < 20000) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(audio > 0 || transcript.length > 0, true, 'xAI returned neither audio nor a transcript (' + kinds.join(',') + ')');
    console.log(JSON.stringify({
      audioBytes: audio,
      transcript: redact(transcript).slice(0, 80),
      delegated: harness.length,
      events: [...new Set(kinds)],
    }));
  } finally {
    session.close();
  }
});
