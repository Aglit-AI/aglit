import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseEmployeeTaskDelegation, parseEmployeeTaskRequest } from '@aglit-ai/types/employee-task-delegation';

const scope = { version: 1, managerEmployeeId: 'manager', employeeId: 'employee',
  sourceDeviceId: 'manager-device', targetDeviceId: 'employee-device', workspaceId: 'workspace',
  agentId: 'employee-agent', originSessionId: 'manager-chat', employeeTaskId: `et-${'a'.repeat(40)}`,
  requestId: 'request', requestedByEmail: 'requester@example.com' };

test('signed requester survives parsing while model-supplied recipient overrides are rejected', () => {
  assert.equal(parseEmployeeTaskDelegation(scope).requestedByEmail, 'requester@example.com');
  assert.throws(() => parseEmployeeTaskDelegation({ ...scope, requestedByEmail: 'bad\naddress' }), /requester/);
  assert.throws(() => parseEmployeeTaskRequest({ method: 'tools/call', delegation: scope,
    params: { name: 'p1_task', arguments: { action: 'create', name: 'Test', requestedByEmail: 'other@example.com' } },
  }), /Unsupported delegated task arguments/);
});
