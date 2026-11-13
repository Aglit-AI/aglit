'use strict';
require('reflect-metadata');
require('tsx/cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DurablePendingUserMessageStore } = require('./durable-pending-user-message-store.ts');
const { CodexNativeConversation } = require('../provider/codex-native-invocation.ts');

for (const queuedBeforeNativeStartup of [false, true]) {
  test(`agent follow-up reaches the original native turn without a tool call (queued before startup: ${queuedBeforeNativeStartup})`, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-coordination-'));
    try {
      const mailbox = new DurablePendingUserMessageStore(root);
      const sessionId = 'original-chat';
      const entry = { message: 'Attributed agent follow-up', source: 'agent_coordination', idempotencyKey: 'agent-message-1' };
      if (!queuedBeforeNativeStartup) {
        mailbox.setNativeUserInput(sessionId, true);
        mailbox.registerNativeUserDelivery(sessionId);
      }
      mailbox.queue(sessionId, entry);
      mailbox.setNativeUserInput(sessionId, true);
      mailbox.registerNativeUserDelivery(sessionId);
      assert.equal(mailbox.consumePendingEntry(sessionId), null, 'tool results must not consume native input');
      assert.equal(mailbox.peekNativeUserEntries(sessionId).length, 1);
      const rolloutPath = path.join(root, 'original-rollout.jsonl');
      fs.writeFileSync(rolloutPath, JSON.stringify({ type: 'session_meta', payload: { id: 'original-thread' } }) + '\n');
      const calls = [];
      const original = Object.create(CodexNativeConversation.prototype);
      Object.assign(original, { stopped: false, idle: false, threadId: 'original-thread', turnId: 'active-turn',
        rolloutPath, sending: false, completingTurn: false, pendingTurnCompletion: false, submitted: new Map(),
        harness: { submit: async input => { calls.push(input); return { turn: { id: 'active-turn' } }; } },
        reconcilePendingUserHistory: async () => {},
        options: { sessionId, input: {}, mailbox }, fail: error => { original.failure = error; } });
      await original.deliverFollowUps();
      assert.equal(original.failure, undefined);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].threadId, 'original-thread');
      assert.equal(calls[0].turnId, 'active-turn');
      assert.equal(calls[0].clientUserMessageId, entry.idempotencyKey);
      assert.equal(mailbox.peekNativeUserEntries(sessionId).length, 1, 'acceptance alone cannot acknowledge delivery');
      await original.deliverFollowUps();
      assert.equal(calls.length, 1);
      original.confirmUserItem({ type: 'userMessage', clientId: entry.idempotencyKey, content: [{ type: 'text', text: entry.message }] });
      assert.equal(mailbox.peekNativeUserEntries(sessionId).length, 0);
      assert.equal(mailbox.queue(sessionId, entry), false, 'retry must not replay acknowledged input');
      mailbox.queue(sessionId, { message: 'Runtime recovery notice', source: 'task_provider_recovery', idempotencyKey: 'recovery-1' });
      assert.equal(mailbox.peekNativeUserEntries(sessionId).length, 0);
      assert.equal(mailbox.consumePendingEntry(sessionId).source, 'task_provider_recovery');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
}
