import test from 'node:test';
import assert from 'node:assert/strict';
import { grokVoiceAccess } from './voice-access.ts';
const binding = { ownerId: 'fixture-owner', accountId: 'fixture-account', provider: 'xai' as const,
  baseUrl: 'https://api.x.ai/v1', apiKey: 'fixture-only', models: [] };
function connector(accepted: boolean, opened: () => void) {
  return ((options: any) => {
    opened();
    queueMicrotask(() => accepted ? options.handlers.onReady() : options.handlers.onError(new Error('Denied')));
    return { close() {} };
  }) as any;
}
test('voice support follows an acknowledged session on the exact account and revision', async () => {
  let opened = 0;
  const connect = connector(true, () => opened++);
  assert.equal(await grokVoiceAccess(binding, 'accepted-revision', connect), true);
  assert.equal(await grokVoiceAccess(binding, 'accepted-revision', connect), true);
  assert.equal(opened, 1);
  assert.equal(await grokVoiceAccess(binding, 'revoked-revision', connector(false, () => opened++)), false);
  assert.equal(opened, 2);
});
test('expired accounts and unrelated providers do not probe or advertise voice', async () => {
  const connect = connector(true, () => { throw Error('Must not connect'); });
  assert.equal(await grokVoiceAccess({ ...binding, expiresAt: Date.now() - 1 }, 'expired', connect), false);
  assert.equal(await grokVoiceAccess({ ...binding, provider: 'openai' }, 'other-provider', connect), false);
  assert.equal(await grokVoiceAccess({ ...binding, baseUrl: 'https://example.invalid/v1' }, 'other-origin', connect), false);
});
