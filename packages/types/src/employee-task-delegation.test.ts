import assert from 'node:assert/strict';
import test from 'node:test';
import { employeeTaskOwnership, parseEmployeeTaskRequest } from './employee-task-delegation';

const delegation = {
  version: 1,
  managerEmployeeId: 'manager',
  employeeId: 'employee',
  sourceDeviceId: 'manager-device',
  targetDeviceId: 'employee-device',
  workspaceId: 'workspace',
  agentId: 'employee-agent',
  originSessionId: 'origin-session',
  employeeTaskId: `et-${'a'.repeat(40)}`,
  requestId: 'request',
};

const request = (parentTaskId: string | null, projectParentTaskId?: string) => ({
  method: 'tools/call',
  params: {
    name: 'p1_task',
    arguments: { action: 'update', taskId: delegation.employeeTaskId, parentTaskId },
  },
  delegation: { ...delegation, ...(projectParentTaskId ? { projectParentTaskId } : {}) },
});

test('signed manager association requires the exact project and excludes it from ownership', () => {
  const parsed = parseEmployeeTaskRequest(request('project-one', 'project-one'));
  assert.equal(parsed.delegation.projectParentTaskId, 'project-one');
  assert.equal(employeeTaskOwnership(parsed.delegation).projectParentTaskId, undefined);
  assert.throws(() => parseEmployeeTaskRequest(request('project-two', 'project-one')),
    /Signed project parent mismatch/);
  assert.throws(() => parseEmployeeTaskRequest(request('project-one')),
    /Signed project parent mismatch/);
  assert.equal(parseEmployeeTaskRequest(request(null)).params.arguments.parentTaskId, null);
});

test('delegated creation requires an exact signed Project assertion', () => {
  const create = (parentTaskId?: string, projectParentTaskId?: string) => ({
    method: 'tools/call',
    params: {
      name: 'p1_task',
      arguments: {
        action: 'create', name: 'Implement bounded work',
        ...(parentTaskId ? { parentTaskId } : {}),
      },
    },
    delegation: { ...delegation, ...(projectParentTaskId ? { projectParentTaskId } : {}) },
  });
  assert.equal(parseEmployeeTaskRequest(create('project-one', 'project-one')).delegation.projectParentTaskId, 'project-one');
  assert.throws(() => parseEmployeeTaskRequest(create('project-two', 'project-one')),
    /Signed project parent mismatch/);
  assert.throws(() => parseEmployeeTaskRequest(create('project-one')),
    /Signed project parent mismatch/);
  assert.throws(() => parseEmployeeTaskRequest(create(undefined, 'project-one')),
    /Signed project parent mismatch/);
});