require('tsx/cjs/api').register();
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { taskTodoItems, taskTodoReviewUpdate } = require('./task-todo-completion.ts');

test('open checklist items block both auto-review paths and invalidate existing review', () => {
  for (const status of ['pending', 'in_progress']) {
    const items = [{ status: 'completed' }, { type: 'todo', status }];
    assert.equal(taskTodoReviewUpdate({ status: 'active' }, items), null);
    assert.equal(taskTodoReviewUpdate({ status: 'active' }, items, true), null);
    assert.deepEqual(taskTodoReviewUpdate({ status: 'ready_for_review' }, items), { status: 'active' });
    assert.equal(taskTodoReviewUpdate({ status: 'completed' }, items), null);
  }
});

test('resolved todos preserve review and queued messages do not count as checklist items', () => {
  const items = [{ status: 'completed' }, { status: 'cancelled' }, { type: 'message', status: 'pending' }];
  assert.equal(taskTodoReviewUpdate({ status: 'active' }, items)?.status, 'ready_for_review');
  assert.equal(taskTodoReviewUpdate({ status: 'ready_for_review' }, items), null);
  assert.equal(taskTodoReviewUpdate({ status: 'active' }, []), null);
  assert.equal(taskTodoReviewUpdate({ status: 'active' }, [], true)?.status, 'ready_for_review');
});

test('invalid checklist snapshots do not read as empty checklists', () => {
  assert.equal(taskTodoItems({ unexpected: [] }), null);
  assert.equal(taskTodoItems([null]), null);
  assert.deepEqual(taskTodoItems({ todos: [] }), []);
});
