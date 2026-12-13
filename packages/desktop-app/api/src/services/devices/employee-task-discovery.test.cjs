const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const { join } = require('node:path');
const { createHash } = require('node:crypto');

const source = readFileSync(join(__dirname, 'employee-task-discovery.ts'), 'utf8');
const body = stripTypeScriptTypes(source.slice(source.indexOf('const TASK_READ_TIMEOUT_MS')).replaceAll('export ', ''));
const context = { employeeId: 'manager' };
const task = { id: '138c7a96-19f2-4cc8-92cd-3a5e7353d3f8', ticketId: 'EFTO-1432', status: 'paused' };

function fixture() {
  const calls = [];
  const roster = () => ({ employees: [{ employeeId: 'owner', deviceId: 'device' }], unavailable: [] });
  const execute = async (_, owner, tool, input) => {
    calls.push({ owner, tool, input });
    return { structuredContent: input.action === 'list' ? { tasks: [task] } : { task } };
  };
  const list = new Function('container', 'FileStorageManager', 'createHash', 'privateEmployeeRoster',
    'privateEmployeeRosterFor', 'executePrivateEmployeeTool', body + '\nreturn listEmployeeTasks;')(
      { resolve: () => ({}) }, null, createHash, roster, roster, execute);
  return { list, calls };
}

test('an incomplete detail selection returns summaries and a usable scoped read', async () => {
  for (const selection of [{ search: task.ticketId }, { employee_id: 'owner', view: 'current_work' }]) {
    const { list, calls } = fixture();
    const page = await list({ ...selection, read_task: true }, context);
    assert.equal(page.partial, true);
    assert.equal(page.tasks[0].task_details, undefined);
    assert.deepEqual(calls.map(c => c.input.action), ['list']);
    const { tool, ...args } = page.tasks[0].next_read;
    assert.equal(tool, 'p1_employee');
    assert.equal(args.employee_id, 'owner');
    assert.equal(args.search, task.id);
    const exact = await list(args, context);
    assert.equal(exact.partial, false);
    assert.equal(exact.tasks[0].task_details.id, task.id);
    assert.deepEqual(calls.map(c => c.input.action), ['list', 'list', 'get']);
  }
});

test('invalid scopes and cursors never reach a remote task', async () => {
  const { list, calls } = fixture();
  await assert.rejects(list({ read_task: true }, context), /Select an employee/);
  await assert.rejects(list({ read_task: true, cursor: 'bad' }, context));
  await assert.rejects(list({ view: 'current_work', cursor: 'bad' }, context), /no next page/);
  await assert.rejects(list({ read_task: true, search: task.id }, {}), /Original employee/);
  assert.equal(calls.length, 0);
});
