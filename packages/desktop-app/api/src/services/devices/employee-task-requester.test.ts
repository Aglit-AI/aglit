import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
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

test('runtime reports accept canonical run state and reject unknown state or scope aliases', () => {
  const report = {
    action: 'report_progress',
    task_id: scope.employeeTaskId,
    report_id: 'report-1',
    source_session_id: 'employee-session',
    run_id: 'employee-run',
    status: 'completed',
    message: 'Review evidence is ready.',
  };
  const request = (args: Record<string, unknown>) => ({
    method: 'tools/call',
    delegation: scope,
    params: { name: 'p1_task', arguments: args },
  });
  for (const execution_status of [
    'waiting',
    'starting',
    'running',
    'paused',
    'succeeded',
    'failed',
    'cancelled',
  ]) {
    assert.equal(
      parseEmployeeTaskRequest(request({ ...report, execution_status })).params.arguments
        .execution_status,
      execution_status
    );
  }
  assert.throws(
    () => parseEmployeeTaskRequest(request({ ...report, execution_status: 'complete' })),
    /Invalid employee report/
  );
  assert.throws(
    () => parseEmployeeTaskRequest(request({ ...report, executionStatus: 'succeeded' })),
    /Unsupported delegated task arguments/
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
