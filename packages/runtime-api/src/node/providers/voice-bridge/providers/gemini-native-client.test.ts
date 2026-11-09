import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebChannel } from '@firebase/webchannel-wrapper/webchannel-blob';
import { createGeminiNativeVoiceClient, GEMINI_CONSUMER_VOICE_URL } from './gemini-native-client';
function fixture(nativeFetch: typeof fetch = async () => { throw Error('No network fixture'); }) {
  const listeners = new Map<string, (event: any) => void>(), sent: any[] = [], errors: string[] = [], audio: any[] = [];
  let opens = 0, closes = 0, endpoint = ''; let factory: any;
  const channel = { listen(type: string, fn: any) { listeners.set(type, fn); }, open() { opens++; },
    close() { closes++; listeners.get(WebChannel.EventType.CLOSE)?.({}); }, send(value: any) { sent.push(value); } };
  const controller = new AbortController();
  const client = createGeminiNativeVoiceClient({ fetch: nativeFetch,
    signal: controller.signal, onAudio: value => audio.push(value), onError: e => errors.push(e.message),
    createChannel: (() => ({ createWebChannel(url: string, options: any) { factory = options.xmlHttpFactory; endpoint = url; return channel; } })) as any });
  return { client, sent, errors, audio, controller,
    forward(frame: any) { return new Promise<void>((resolve, reject) => {
      const xhr = factory.g(); // Pinned wrapper's XmlHttpFactory.createInstance.
      xhr.onreadystatechange = () => { if (xhr.readyState === 4) xhr.status === 200 ? resolve() : reject(Error('Fixture forward failed')); };
      xhr.open('POST', GEMINI_CONSUMER_VOICE_URL);
      xhr.send(new URLSearchParams({ count: '1', req0___data__: JSON.stringify(frame) }).toString());
    }); },
 get endpoint() { return endpoint; }, get opens() { return opens; },
    get closes() { return closes; }, open() { listeners.get(WebChannel.EventType.OPEN)?.({}); },
    frame(value: any) { listeners.get(WebChannel.EventType.MESSAGE)?.({ data: [value] }); } };
}
test('consumer Gemini uses Oxygen, sends native control initialization in order, and admits audio only after acknowledgement', async () => {
  const f = fixture();
  assert.equal(f.endpoint, GEMINI_CONSUMER_VOICE_URL);
  assert.equal(f.endpoint.includes('GenerativeService'), false);
  assert.throws(() => f.client.sendPcm(Buffer.from([0, 0])), /not ready/);
  f.open();
  assert.equal(f.sent[0].initialRequest.sessionStart.sessionMetadata.featureMode, 'FEATURE_MODE_UNSPECIFIED');
  assert.equal(f.sent[1].input.micAudio.configuration.encoding, 'AUDIO_ENCODING_PCM16');
  f.frame({ initialResponse: {} }); await f.client.ready;
  f.client.sendPcm(Buffer.from([1, 0, 2, 0]));
  assert.equal(f.sent[2].input.micAudio.audioChunk.audio, 'AQACAA==');
  assert.match(f.sent[2].input.micAudio.audioChunk.clientSessionTimeUsec, /^[0-9]+$/);
  f.client.finishInput(); assert.deepEqual(f.sent[3].input.micAudio.endOfData, {});
  f.client.close();
});
test('native Ogg output remains byte exact and is distinguished from PCM', () => {
  const f = fixture(); f.open(); f.frame({ initialResponse: {} });
  f.frame({ output: { audioOutput: { configuration: { encoding: 'AUDIO_ENCODING_OGG_OPUS', sampleRateHz: 24000 } } } });
  f.frame({ output: { audioOutput: { audioChunk: { audio: Buffer.from('OggS fixture').toString('base64') } } } });
  assert.equal(f.audio[0].encoding, 'ogg_opus');
  assert.equal(f.audio[0].bytes.toString(), 'OggS fixture');
  f.client.close();
});
test('a cancelled native call is closed without a new channel or input replay', async () => {
  const f = fixture(); f.controller.abort();
  await assert.rejects(f.client.ready);
  assert.equal(f.closes, 1); assert.equal(f.opens, 1); assert.equal(f.sent.length, 0);
});
test('unrecognized audio and provider errors fail closed without reflecting private payloads', () => {
  const f = fixture(); f.open(); f.frame({ initialResponse: {} });
  f.frame({ output: { audioOutput: { configuration: { encoding: 'UNKNOWN_SECRET' } } } });
  assert.equal(f.audio.length, 0); assert.equal(f.closes, 1);
  assert.equal(f.errors.join().includes('UNKNOWN_SECRET'), false);
});

test('completed native forward requests drain bounded input without an invented application acknowledgement', async () => {
  const f = fixture(async () => new Response('[]'));
  f.open(); f.frame({ initialResponse: {} }); await f.client.ready;
  for (let i = 0; i < 20; i++) {
    f.client.sendPcm(Buffer.alloc(512 * 1024));
    await f.forward(f.sent.at(-1));
  }
  assert.deepEqual(f.errors, []); assert.equal(f.closes, 0);
  f.client.close();
});
