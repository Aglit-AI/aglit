import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isEmployeeTaskDelegationAuthorized,
  isEmployeePeerCoordinationAuthorized,
  parseEmployeeTaskRequest,
} from './employee-task-delegation';
const assignments = [
  {
    employeeId: 'a',
    agentId: 'agent-a',
    primaryLaptopDeviceId: 'device-a',
    additionalDeviceIds: [],
    managerEmployeeId: 'other',
  },
  {
    employeeId: 'b',
    agentId: 'agent-b',
    primaryLaptopDeviceId: 'device-b',
    additionalDeviceIds: [],
    managerEmployeeId: 'different',
  },
];
const delegation = {
  version: 1 as const,
  managerEmployeeId: 'untrusted-role',
  employeeId: 'b',
  sourceDeviceId: 'device-a',
  targetDeviceId: 'device-b',
  workspaceId: 'team',
  agentId: 'agent-b',
  originSessionId: 'source-session',
  employeeTaskId: 'task-id',
  requestId: 'request-id',
};
test('same-team task controls ignore reporting lines and claimed manager', () => {
  assert.equal(isEmployeeTaskDelegationAuthorized(delegation, assignments), true);
  for (const action of [
    'run',
    'update',
    'cancel',
    'resume',
    'pause_until',
    'continue',
    'get',
    'list_pending_approvals',
    'approve_pending_tool',
    'reject_pending_tool',
  ])
    assert.equal(
      isEmployeePeerCoordinationAuthorized(delegation, assignments, undefined, action),
      true
    );
});
test('unassigned or mismatched source and destination remain denied', () => {
  for (const changed of [
    { sourceDeviceId: 'unknown' },
    { targetDeviceId: 'unknown' },
    { employeeId: 'unknown' },
    { agentId: 'unknown' },
  ])
    assert.equal(
      isEmployeeTaskDelegationAuthorized({ ...delegation, ...changed }, assignments),
      false
    );
  assert.equal(
    isEmployeeTaskDelegationAuthorized(delegation, [...assignments, assignments[0]]),
    false
  );
});
test('team updates accept each canonical status and normal audit metadata', () => {
  for (const status of ['draft', 'active', 'paused', 'completed']) {
    const body = {
      method: 'tools/call',
      params: {
        name: 'p1_task',
        arguments: {
          action: 'update',
          taskId: 'task-id',
          status,
          x_aglit_ai_tool_reason: 'Update task',
          x_aglit_ai_risk_score: 30,
        },
      },
      delegation,
    };
    assert.equal(parseEmployeeTaskRequest(body).params.arguments.status, status);
    assert.throws(() =>
      parseEmployeeTaskRequest({
        ...body,
        params: { name: 'p1_task', arguments: { ...body.params.arguments, taskId: 'wrong-task' } },
      })
    );
    assert.throws(() =>
      parseEmployeeTaskRequest({
        ...body,
        params: { name: 'p1_task', arguments: { ...body.params.arguments, unknown: true } },
      })
    );
  }
});
