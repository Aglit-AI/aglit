import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EmployeeTool } from './employee-tool';

test('invalid employee task view tells the caller which views are supported', async () => {
  const result = await new EmployeeTool().execute({ action: 'list_tasks', view: 'recent' });
  assert.equal(result.isError, true);
  assert.equal(result._meta?.result?.success, false);
  assert.match(String(result._meta?.result?.summary), /Choose view "all" or "current_work"/);
});

test('missing employee destination has visible guidance for agents', async () => {
  const result = await new EmployeeTool().execute({ action: 'run' });
  assert.equal(result.isError, true);
  assert.match(String(result._meta?.result?.summary), /employee_id is required/);
  assert.match(JSON.stringify(result.content), /Use p1_task for local tasks/);
});
