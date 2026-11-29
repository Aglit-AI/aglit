'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { CodexHistory } = require('./codex-history.cjs');
const {
  FOLLOW_UP_CONTINUATION_PROMPT,
  NATIVE_MAILBOX_CONTINUATION_PROMPT,
  NATIVE_MAILBOX_RECOVERY_PROMPT,
  buildProviderInvocationPrompt,
} = require('./prompt.cjs');

for (const historyMode of ['timeline', 'legacy']) {
  test(`${historyMode} history hides internal continuation items without hiding user messages`, async () => {
    await assertContinuationProjection(historyMode);
  });
}

async function assertContinuationProjection(historyMode) {
  const prompts = [
    FOLLOW_UP_CONTINUATION_PROMPT,
    NATIVE_MAILBOX_CONTINUATION_PROMPT,
    NATIVE_MAILBOX_RECOVERY_PROMPT,
  ];
  const userItem = (id, text, clientId) => ({
    id, type: 'userMessage', content: [{ type: 'text', text }], clientId,
  });
  const entries = [
    ...prompts.map((text, index) => userItem(`internal-${index}`, text)),
    userItem('manual-quote', FOLLOW_UP_CONTINUATION_PROMPT, 'user-request'),
    userItem('native-user', 'Continue debugging the send error.'),
    { id: 'reply', type: 'agentMessage', text: 'I will check the send path.' },
  ].map((item, position) => ({ item, position, turnId: 'turn' }));
  const thread = { id: 'thread', createdAt: 1, updatedAt: 1, preview: FOLLOW_UP_CONTINUATION_PROMPT };
  const history = new CodexHistory({
    originalDeviceId: 'device', employeeId: 'employee', agentName: 'Agent',
    accountNamespace: 'account', originalCodexHome: '/test/codex',
    assertCurrent() {},
    async request(method, params) {
      if (method === 'thread/read') {
        return { thread: params.includeTurns
          ? { ...thread, turns: [{ id: 'turn', items: entries.map(entry => entry.item) }] }
          : thread };
      }
      if (method === 'thread/timeline/list') {
        if (historyMode === 'legacy') {
          throw Object.assign(new Error('Method not found'), { code: -32601 });
        }
        return params.cursor === 'next'
          ? { data: entries.slice(prompts.length) }
          : { data: entries.slice(0, prompts.length), nextCursor: 'next' };
      }
      throw new Error(`Unexpected native request: ${method}`);
    },
  });

  const { conversation } = await history.read('thread');
  assert.equal(buildProviderInvocationPrompt({ userQuery: FOLLOW_UP_CONTINUATION_PROMPT }), FOLLOW_UP_CONTINUATION_PROMPT);
  assert.equal(conversation.preview, '');
  assert.deepEqual(conversation.messages.map(({ id, role, content }) => ({ id, role, content })), [
    { id: 'manual-quote', role: 'user', content: FOLLOW_UP_CONTINUATION_PROMPT },
    { id: 'native-user', role: 'user', content: 'Continue debugging the send error.' },
    { id: 'reply', role: 'assistant', content: 'I will check the send path.' },
  ]);
}
