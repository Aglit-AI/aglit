'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { isBackgroundChatFailure, paginatePrimaryTimelineMessages } = require('./conversation-history.cjs');

test('persisted background failures count toward a compact chat history page', () => {
  const prompt = { role: 'user', content: 'Task prompt' };
  const internal = { role: 'system', content: 'Internal event' };
  const failure = { role: 'system', metadata: { source: 'p1_chat', error: true } };
  assert.equal(isBackgroundChatFailure(failure), true);
  assert.equal(isBackgroundChatFailure(internal), false);
  assert.equal(isBackgroundChatFailure({ ...failure, role: 'assistant' }), false);

  const page = paginatePrimaryTimelineMessages([prompt, internal, failure], { limit: 1 });
  assert.equal(page.totalPrimary, 2);
  assert.equal(page.hasOlder, true);
  assert.ok(page.items.includes(failure));
  assert.ok(!page.items.includes(prompt));
});
