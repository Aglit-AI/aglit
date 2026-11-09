import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { connectTranslatedVoice } from '../session.ts';

const waitFor = async (predicate: () => boolean) => {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > deadline) throw Error('Expected provider event did not arrive');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};
async function fixture(selection: { voice?: string; voiceGender?: 'feminine' | 'masculine' }) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  const incoming: any[] = [];
  const errors: string[] = [];
  let ready = 0;
  server.on('connection', socket => socket.on('message', raw => incoming.push(JSON.parse(String(raw)))));
  const session = connectTranslatedVoice({ provider: 'grok', authorization: 'fixture-only', ...selection,
    url: 'ws://127.0.0.1:' + (server.address() as { port: number }).port,
    sendToHarness() {}, handlers: {
      onReady() { ready++; }, onAudio() {}, onTranscript() {}, onToolCall() {}, onClose() {},
      onError(error) { errors.push(error.message); },
    },
  });
  await waitFor(() => incoming.length === 1);
  return { incoming, errors, session, ready: () => ready,
    send(event: unknown) { [...server.clients][0].send(JSON.stringify(event)); },
    async close() { session.close(); for (const socket of server.clients) socket.terminate();
      await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}

for (const voice of ['eve', 'ara', 'rex', 'sal', 'leo']) {
  test('Grok selects ' + voice + ' before accepting queued input', async () => {
    const f = await fixture({ voice });
    try {
      assert.equal(f.incoming[0].session.voice, voice);
      f.session.sendText('Hello');
      f.send({ type: 'session.created', session: { voice: 'eve' } });
      await new Promise(resolve => setTimeout(resolve, 30));
      assert.equal(f.ready(), 0);
      assert.equal(f.incoming.length, 1);
      f.send({ type: 'session.updated', session: { voice } });
      await waitFor(() => f.ready() === 1 && f.incoming.length === 3);
      assert.equal(f.incoming[1].type, 'conversation.item.create');
      assert.equal(f.incoming[2].type, 'response.create');
      f.send({ type: 'session.updated', session: { voice } });
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(f.ready(), 1);
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  });
}
for (const [voiceGender, expected] of [['feminine', 'eve'], ['masculine', 'rex']] as const) {
  test('Grok ' + voiceGender + ' preset uses a Grok voice', async () => {
    const f = await fixture({ voiceGender });
    try { assert.equal(f.incoming[0].session.voice, expected); }
    finally { await f.close(); }
  });
}
test('an explicit Grok voice takes precedence over its gender preset', async () => {
  const f = await fixture({ voice: 'leo', voiceGender: 'feminine' });
  try { assert.equal(f.incoming[0].session.voice, 'leo'); }
  finally { await f.close(); }
});
test('Grok voice mismatch fails without flushing queued input or reporting ready', async () => {
  const f = await fixture({ voice: 'rex' });
  try {
    f.session.sendText('Hello');
    f.send({ type: 'session.updated', session: { voice: 'eve' } });
    await waitFor(() => f.errors.length === 1);
    assert.equal(f.ready(), 0);
    assert.equal(f.incoming.length, 1);
    assert.match(f.errors[0], /did not accept the selected voice/);
  } finally { await f.close(); }
});
