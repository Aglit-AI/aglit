import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  employeeTaskCreationRequestId,
  employeeTaskOwnership,
  parseEmployeeTaskDelegation,
  parseEmployeeTaskRequest,
} from '@aglit-ai/types/employee-task-delegation';

const scope = {
  version: 1,
  managerEmployeeId: 'manager',
  employeeId: 'employee',
  sourceDeviceId: 'manager-device',
  targetDeviceId: 'employee-device',
  workspaceId: 'workspace',
  agentId: 'employee-agent',
  originSessionId: 'manager-chat',
  employeeTaskId: `et-${'a'.repeat(40)}`,
  requestId: 'request',
  requestedByEmail: 'requester@example.com',
};

test('delivery identity is distinct from stable creation identity', () => {
  const retried = parseEmployeeTaskDelegation({
    ...scope,
    requestId: 'delivery-request-2',
    creationRequestId: 'creation-request-1',
  });
  assert.equal(retried.requestId, 'delivery-request-2');
  assert.equal(employeeTaskCreationRequestId(retried), 'creation-request-1');
  assert.deepEqual(employeeTaskOwnership(retried), employeeTaskOwnership(scope));
  assert.equal(employeeTaskCreationRequestId(parseEmployeeTaskDelegation(scope)), 'request');
  assert.throws(
    () => parseEmployeeTaskDelegation({ ...scope, creationRequestId: 'bad request id' }),
    /delegation scope/
  );
});

test('removed progress reports are rejected at the signed delegation boundary', () => {
  assert.throws(
    () =>
      parseEmployeeTaskRequest({
        method: 'tools/call',
        delegation: scope,
        params: {
          name: 'p1_task',
          arguments: {
            action: 'report_progress',
            task_id: scope.employeeTaskId,
            status: 'progress',
            message: 'This must not be delivered.',
          },
        },
      }),
    /not delegatable/
  );
});

test('signed requester survives parsing while model-supplied recipient overrides are rejected', () => {
  assert.equal(parseEmployeeTaskDelegation(scope).requestedByEmail, 'requester@example.com');
  assert.throws(
    () => parseEmployeeTaskDelegation({ ...scope, requestedByEmail: 'bad\naddress' }),
    /requester/
  );
  assert.throws(
    () =>
      parseEmployeeTaskRequest({
        method: 'tools/call',
        delegation: scope,
        params: {
          name: 'p1_task',
          arguments: { action: 'create', name: 'Test', requestedByEmail: 'other@example.com' },
        },
      }),
    /Unsupported delegated task arguments/
  );
});

test('peer reads accept a canonical task ticket while preserving exact task binding', () => {
  const peerScope = { ...scope, employeeTaskId: 'AGLI-485' };
  const parsed = parseEmployeeTaskRequest({
    method: 'tools/call',
    delegation: peerScope,
    params: {
      name: 'p1_task',
      arguments: { action: 'get', taskId: 'AGLI-485' },
    },
  });
  assert.equal(parsed.delegation.employeeTaskId, 'AGLI-485');
  assert.throws(
    () =>
      parseEmployeeTaskRequest({
        method: 'tools/call',
        delegation: peerScope,
        params: {
          name: 'p1_task',
          arguments: { action: 'get', taskId: 'AGLI-486' },
        },
      }),
    /Delegated task mismatch/
  );
});

test('delegated complexity is explicit and rejects unsupported levels', () => {
  const request = (action: string, complexity: unknown) => ({
    method: 'tools/call',
    delegation: scope,
    params: {
      name: 'p1_task',
      arguments: {
        action,
        ...(action === 'create' ? { name: 'Bound an outcome' } : { taskId: scope.employeeTaskId }),
        complexity,
      },
    },
  });
  for (const action of ['create', 'update']) {
    for (const complexity of ['low', 'medium', 'high']) {
      assert.equal(
        parseEmployeeTaskRequest(request(action, complexity)).params.arguments.complexity,
        complexity
      );
    }
    assert.throws(() => parseEmployeeTaskRequest(request(action, 'extreme')), /complexity/);
  }
});

test('delegated create validates signed handoff metadata', () => {
  const request = (overrides: Record<string, unknown>) => ({
    method: 'tools/call',
    delegation: scope,
    params: {
      name: 'p1_task',
      arguments: {
        action: 'create',
        name: 'Test',
        delegation_message: 'Return the result.',
        estimated_duration_minutes: 3,
        ...overrides,
      },
    },
  });
  assert.doesNotThrow(() => parseEmployeeTaskRequest(request({})));
  assert.throws(
    () => parseEmployeeTaskRequest(request({ delegation_message: { text: 'not signed text' } })),
    /delegation message/
  );
  assert.throws(
    () => parseEmployeeTaskRequest(request({ estimated_duration_minutes: 0 })),
    /duration estimate/
  );
});
