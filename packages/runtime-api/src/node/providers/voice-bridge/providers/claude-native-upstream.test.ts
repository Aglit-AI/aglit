import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClaudeNativeUpstream } from './claude-native-upstream';
import { ModelConnectionService } from '../../model-connection-service';
import { nativeVoiceAccountAvailable } from '../../model-connection-service';

class Socket {
  readyState = 1; bufferedAmount = 0; binaryType = ''; sent: unknown[] = [];
  listeners = new Map<string, Array<(e: any) => void>>();
  addEventListener(type: string, fn: (e: any) => void) { this.listeners.set(type, [...this.listeners.get(type) ?? [], fn]); }
  send(value: string | Uint8Array) { this.sent.push(typeof value === 'string' ? JSON.parse(value) : value); }
  close() { this.readyState = 3; this.emit('close', {}); }
  emit(type: string, event: unknown) { for (const fn of this.listeners.get(type) ?? []) fn(event); }
  frame(value: unknown) { this.emit('message', { data: JSON.stringify(value) }); }
}
const org = '10000000-0000-4000-8000-000000000001', conversation = '10000000-0000-4000-8000-000000000002';
function fixture(status = 200) {
  const socket = new Socket(), calls: any[] = [], posts: any[] = [], errors: Error[] = [];
  let ready = 0;
  const upstream = createClaudeNativeUpstream({ organizationId: org, conversationId: conversation,
    openSocket: () => socket,
    async postToolResult(url, body, signal) { posts.push({ url, body: JSON.parse(body), signal }); return { ok: status >= 200 && status < 300, status }; },
    handlers: { onReady() { ready++; }, onAudio() {}, onTranscript() {}, onClose() {},
      onError(e) { errors.push(e); }, onToolCall(call) { calls.push(call); } },
  });
  const frame = (type: string, data: any) => socket.frame({ type: 'message_sse', event: { type, data } });
  const tool = (input = '{"request":"Read the controlled fixture"}') => {
    frame('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'fixture-call', name: 'delegate_to_employee', input: {} } });
    frame('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: input } });
    frame('content_block_stop', { index: 1 });
  };
  return { socket, upstream, calls, posts, errors, frame, tool, get ready() { return ready; } };
}
test('Claude dispatches streamed tools before assistant message completion and posts exactly one original result', async () => {
  const f = fixture();
  f.socket.frame({ type: 'session_server_initialized' }); await Promise.resolve();
  assert.equal(f.ready, 1);
  assert.equal((f.socket.sent[0] as any).data.tools[0].name, 'delegate_to_employee');
  f.tool(); assert.equal(f.calls.length, 1);
  f.socket.frame({ type: 'message_complete', data: { sender: 'assistant', content: [{
    type: 'tool_use', id: 'fixture-call', name: 'delegate_to_employee', input: { request: 'Read the controlled fixture' },
  }] } });
  assert.equal(f.calls.length, 1);
  f.upstream.toolResult('fixture-call', 'Controlled employee response'); await Promise.resolve();
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].url, 'https://claude.ai/api/organizations/' + org + '/chat_conversations/' + conversation + '/tool_result');
  assert.equal(f.posts[0].body.content[0].text, 'Controlled employee response');
  assert.throws(() => f.upstream.toolResult('fixture-call', 'Duplicate'), /Original pending/);
  f.upstream.close(); assert.equal(f.posts[0].signal.aborted, true);
});
test('malformed streamed tool input fails closed without posting or dispatching', () => {
  const f = fixture(); f.socket.frame({ type: 'session_server_initialized' }); f.tool('{broken');
  assert.equal(f.calls.length, 0); assert.equal(f.posts.length, 0); assert.equal(f.errors.length, 1);
  assert.equal(f.socket.readyState, 3);
});
test('native Claude account capability is acquired without exporting a bearer and is revoked when its revision changes', async () => {
  let revision = 'original', authorized = true;
  const binding = () => ({ provider: 'claude' as const, ownerId: 'owner', accountId: 'consumer-account', revision,
    open() { throw Error('Not opened during admission'); } });
  const connection: any = { id: 'local:claude:fixture', name: 'Claude fixture', kind: 'local', available: true,
    native_voice: true, models: [{ id: 'fixture', name: 'Fixture', provider: 'claude' }],
    readNativeVoice: async () => binding(), dispatch: async () => { throw Error('No inference'); } };
  assert.equal(nativeVoiceAccountAvailable(connection), true);
  const state: any = { revision: 1, preferred_connection_id: connection.id, pools: [], endpoints: [] };
  const service = new ModelConnectionService({ ownerId: 'owner', scopeId: 'scope',
    assertOwner: async () => { if (!authorized) throw Error('Owner revoked'); },
    state: async () => state, local: async () => [connection], remote: async () => { throw Error('No remote transport'); } });
  const account = await service.acquireNativeVoiceAccount(connection.id);
  assert.equal(account.provider, 'claude'); assert.deepEqual(await account.headers(), {});
  assert.equal(JSON.stringify(await service.snapshot()).includes('consumer-account'), false);
  revision = 'replacement'; await assert.rejects(account.assertCurrent);
  authorized = false; await assert.rejects(() => service.acquireNativeVoiceAccount(connection.id));
});

test('a denied native tool result reports original authorization failure without replay', async () => {
  const f = fixture(403); f.socket.frame({ type: 'session_server_initialized' }); await Promise.resolve();
  f.tool(); f.upstream.toolResult('fixture-call', 'Controlled response');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.posts.length, 1); assert.equal(f.errors.length, 1);
  assert.equal((f.errors[0] as Error & { code?: string }).code, 'CLAUDE_VOICE_AUTH_REQUIRED');
  assert.match(f.errors[0].message, /HTTP 403/); assert.equal(f.socket.readyState, 3);
  assert.throws(() => f.upstream.toolResult('fixture-call', 'Duplicate'), /Original pending/);
  assert.equal(f.posts.length, 1);
});
