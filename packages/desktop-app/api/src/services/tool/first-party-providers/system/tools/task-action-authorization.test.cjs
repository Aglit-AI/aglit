const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const { join } = require('node:path');
const { test } = require('node:test');

const source = readFileSync(join(__dirname, 'task-action-authorization.ts'), 'utf8')
  .replace(/^import .*$/gm, '')
  .replace(/^export /gm, '');
const { authorizeTaskAction } = new Function(
  'getTaskDefinitionEmployeeId',
  stripTypeScriptTypes(source) + '\nreturn { authorizeTaskAction };'
)(task => task.employeeId);

const base = { callerEmployeeId: 'me', employeeIdProvided: false };

test('a task id with no local match reports not found, not another owner', () => {
  const result = authorizeTaskAction({ ...base, action: 'get', task: null, taskId: '5af22d8a' });
  assert.equal(result.allowed, false);
  assert.match(result.reason, /No task on this computer matches "5af22d8a"/);
  assert.doesNotMatch(result.reason, /belongs to another employee/);
});

test('any local agent may read a teammate task on this computer', () => {
  const task = { id: 't1', employeeId: 'teammate' };
  for (const action of ['get', 'get_run', 'list_runs'])
    assert.deepEqual(authorizeTaskAction({ ...base, action, task, taskId: 't1' }), { allowed: true });
});

test('mutating a teammate task still requires its own employee', () => {
  const task = { id: 't1', employeeId: 'teammate' };
  const result = authorizeTaskAction({ ...base, action: 'update', task, taskId: 't1' });
  assert.deepEqual(result, { allowed: false, reason: 'This task belongs to another employee.' });
  assert.deepEqual(authorizeTaskAction({ ...base, callerEmployeeId: 'teammate', action: 'update', task, taskId: 't1' }),
    { allowed: true });
});
