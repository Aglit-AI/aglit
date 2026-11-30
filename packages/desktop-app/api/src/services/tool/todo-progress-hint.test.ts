// Run from packages/desktop-app: ../../node_modules/.bin/tsx --test <this file>
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  attachTodoProgressHints,
  resetHintCooldownsForTest,
  HINT_REPEAT_COOLDOWN_CALLS,
  TODO_PROGRESS_HINT,
} = require('./todo-progress-hint.ts');

const result = { content: [{ type: 'text', text: 'ok' }] };
const hintOf = (out: { _meta?: { x_aglit_ai_hint?: string } }) => out._meta?.x_aglit_ai_hint ?? '';
// A todo checkpoint always asks for the todo reminder, which makes delivery deterministic.
const checkpoint = (sessionKey?: string) =>
  attachTodoProgressHints(result, { toolId: 'p1_todo', action: 'view', hasUnresolvedTodos: true, sessionKey }, 0, 0);

beforeEach(() => resetHintCooldownsForTest());

test('does not repeat a reminder within the cooldown in the same chat', () => {
  assert.ok(hintOf(checkpoint('chat-a')).includes(TODO_PROGRESS_HINT));
  for (let call = 1; call < HINT_REPEAT_COOLDOWN_CALLS; call += 1) {
    assert.ok(!hintOf(checkpoint('chat-a')).includes(TODO_PROGRESS_HINT), `repeated on call ${call}`);
  }
  assert.ok(hintOf(checkpoint('chat-a')).includes(TODO_PROGRESS_HINT), 'delivered again after the cooldown');
});

test('keeps chats independent', () => {
  assert.ok(hintOf(checkpoint('chat-a')).includes(TODO_PROGRESS_HINT));
  assert.ok(hintOf(checkpoint('chat-b')).includes(TODO_PROGRESS_HINT));
});

test('without a chat key keeps the previous per-call behavior', () => {
  assert.ok(hintOf(checkpoint()).includes(TODO_PROGRESS_HINT));
  assert.ok(hintOf(checkpoint()).includes(TODO_PROGRESS_HINT));
});
