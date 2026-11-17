const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const exportsObject = {};
const source = fs.readFileSync(__dirname + '/persisted-reply-attention.ts', 'utf8');
const code = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText;
vm.runInNewContext(code, { exports: exportsObject });
const publishReply = exportsObject.publishPersistedReplyAttention;
const scope = { employeeId: 'employee', sessionId: 'mobile-chat', enabled: true };
const entry = { role: 'assistant', content: 'Progress from the original turn',
  timestamp: '2026-11-17T01:00:00Z', sequence: 7,
  metadata: { messageType: 'message', messageId: 'native-thread:item-1' } };

test('publishes persisted progress before final completion with its original identity and timestamp', async () => {
  const received = [];
  await publishReply(scope, entry, async value => received.push(value));
  assert.equal(received.length, 1);
  assert.equal(JSON.stringify(received[0]), JSON.stringify({
    employeeId: 'employee', sessionId: 'mobile-chat', eventId: 'native-thread:item-1',
    createdAt: entry.timestamp, text: entry.content,
  }));
});

test('excludes hidden, prewarm, sub-invocation, reasoning and final-answer delivery', async () => {
  const received = [];
  const publish = async value => received.push(value);
  await publishReply({ ...scope, enabled: false }, entry, publish);
  for (const changed of [
    { hidden: true }, { role: 'user' }, { content: ' ' }, { timestamp: 'invalid' },
    { metadata: { messageType: 'thought' } },
    { metadata: { ...entry.metadata, fromProviderFinalAnswer: true } },
  ]) await publishReply(scope, { ...entry, ...changed }, publish);
  assert.equal(received.length, 0);
});

test('uses the persisted timeline identity when a provider has no native message id', async () => {
  let received;
  await publishReply(scope, { ...entry, metadata: { messageType: 'message' } },
    async value => { received = value; });
  assert.equal(received.eventId, 'mobile-chat:employee:message:7');
});

test('keeps notification failure separate from the persisted message', async () => {
  await assert.rejects(publishReply(scope, entry, async () => { throw Error('transport unavailable'); }),
    /transport unavailable/);
  assert.equal(entry.content, 'Progress from the original turn');
});
