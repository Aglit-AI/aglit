import test from 'node:test';
import assert from 'node:assert/strict';
import { createClaudeNativeVoiceClient, claudeNativeVoiceUrl, type ClaudeVoiceSocket } from './claude-native-client';
class Socket implements ClaudeVoiceSocket {
  readyState = 1; bufferedAmount = 0; binaryType = ''; sent: Array<string | Uint8Array> = []; closes = 0;
  listeners = new Map<string, Array<(event: any) => void>>();
  send(data: string | Uint8Array) { this.sent.push(data); }
  close() { this.closes++; this.readyState = 3; this.emit('close', {}); }
  addEventListener(type: string, callback: (event: any) => void) {
    this.listeners.set(type, [...this.listeners.get(type) ?? [], callback]);
  }
  emit(type: string, event: any) { for (const callback of this.listeners.get(type) ?? []) callback(event); }
  frame(value: unknown) { this.emit('message', { data: JSON.stringify(value) }); }
}
const identity = { organizationId: '11111111-1111-4111-8111-111111111111', conversationId: '22222222-2222-4222-8222-222222222222' };
function setup(signal?: AbortSignal) {
  const socket = new Socket(), audio: Uint8Array[] = [], errors: string[] = [];
  let dials = 0, closes = 0;
  const client = createClaudeNativeVoiceClient({ ...identity, signal,
    openSocket() { dials++; return socket; }, onAudio: pcm => audio.push(pcm),
    onError: error => errors.push(error.message), onClose: () => closes++ });
  return { socket, client, audio, errors, dials: () => dials, closes: () => closes };
}
test('the fixed consumer origin and PCM configuration cannot be redirected by identity input', () => {
  const url = new URL(claudeNativeVoiceUrl(identity));
  assert.equal(url.origin, 'wss://claude.ai'); assert.equal(url.searchParams.get('input_encoding'), 'linear16');
  assert.equal(url.searchParams.get('output_format'), 'pcm_16000');
  assert.throws(() => claudeNativeVoiceUrl({ ...identity, organizationId: '../another-account' }));
});
test('an open socket is insufficient: only the server initialization admits sends', async () => {
  const f = setup();
  try {
    assert.throws(() => f.client.sendText('hello'), /not ready/);
    f.socket.frame({ type: 'session_server_initialized' }); await f.client.ready;
    f.client.sendText('Aglit direct voice test successful.');
    assert.deepEqual(JSON.parse(f.socket.sent[1] as string), { type: 'user_message', data: { text: 'Aglit direct voice test successful.', respond: true } });
  } finally { f.client.close(); }
});
test('binary PCM remains separate from JSON event frames and copies caller buffers', async () => {
  const f = setup();
  try {
    f.socket.frame({ type: 'session_server_initialized' }); await f.client.ready;
    const pcm = new Uint8Array([1, 2, 3, 4]); f.client.sendPcm(pcm); pcm[0] = 9;
    assert.deepEqual(f.socket.sent[1], new Uint8Array([1, 2, 3, 4]));
    f.socket.emit('message', { data: new Uint8Array([5, 6]).buffer });
    assert.deepEqual(f.audio, [new Uint8Array([5, 6])]);
  } finally { f.client.close(); }
});
test('cancellation before initialization settles readiness and never redials or replays', async () => {
  const controller = new AbortController(), f = setup(controller.signal);
  controller.abort(); await assert.rejects(f.client.ready, /closed before initialization/);
  f.socket.frame({ type: 'session_server_initialized' });
  assert.equal(f.socket.sent.length, 0); assert.equal(f.dials(), 1); assert.equal(f.closes(), 1);
  assert.throws(() => f.client.sendPcm(new Uint8Array([0, 0])), /not ready/);
});
test('untrusted provider errors never echo account secrets through the error callback', async () => {
  const f = setup(); f.socket.frame({ type: 'error', message: 'private-session-material' });
  await assert.rejects(f.client.ready); assert.equal(f.errors.length, 1);
  assert(!f.errors[0].includes('private-session-material')); assert.equal(f.socket.closes, 1);
});
test('malformed or oversized audio closes the connection without delivering corrupt PCM', async () => {
  const f = setup(); f.socket.frame({ type: 'session_server_initialized' }); await f.client.ready;
  f.socket.emit('message', { data: new Uint8Array([1]).buffer });
  assert.equal(f.audio.length, 0); assert.equal(f.socket.closes, 1);
});
test('backpressure fails closed instead of growing an unbounded microphone queue', async () => {
  const f = setup(); f.socket.frame({ type: 'session_server_initialized' }); await f.client.ready;
  f.socket.bufferedAmount = 4 * 1024 * 1024;
  assert.throws(() => f.client.sendPcm(new Uint8Array([0, 0])), /backpressure/);
  assert.equal(f.socket.closes, 1); assert.equal(f.dials(), 1);
});
