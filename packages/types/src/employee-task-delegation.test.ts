import assert from 'node:assert/strict';
import test from 'node:test';
import {
  employeeTaskOwnership,
  parseEmployeeTaskDelegation,
  parseEmployeeTaskRequest,
  isEmployeePeerCoordinationAction,
  isEmployeePeerCoordinationAuthorized,
} from './employee-task-delegation';
import type { EmployeeDeviceAssignment, RegisteredDeviceCatalog } from './device-registration';

const delegation = {
  version: 1 as const,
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

const workspaceAssignments: EmployeeDeviceAssignment[] = [
  {
    employeeId: 'manager',
    agentId: 'manager-agent',
    primaryLaptopDeviceId: 'manager-device',
    additionalDeviceIds: [],
  },
  {
    employeeId: 'employee',
    agentId: 'employee-agent',
    primaryLaptopDeviceId: 'employee-device',
    additionalDeviceIds: [],
    managerEmployeeId: 'manager',
  },
  {
    employeeId: 'other-team',
    agentId: 'other-agent',
    primaryLaptopDeviceId: 'other-device',
    additionalDeviceIds: [],
  },
];
const workspaceCatalog = {
  version: 1,
  runtimeRegistrations: [],
  devices: workspaceAssignments.map(entry => ({
    descriptor: {
      deviceId: entry.primaryLaptopDeviceId,
      displayName: entry.employeeId,
      kind: 'laptop',
      capabilities: [],
    },
    workspaceIds: ['workspace'],
  })),
} as RegisteredDeviceCatalog;

test('workspace employee can follow up to their manager and a different reporting team', () => {
  for (const recipient of [workspaceAssignments[0], workspaceAssignments[2]]) {
    const scope = {
      ...delegation,
      sourceDeviceId: 'employee-device',
      employeeId: recipient.employeeId,
      targetDeviceId: recipient.primaryLaptopDeviceId,
      agentId: recipient.agentId,
    };
    for (const action of ['continue', 'get', 'get_run', 'list_runs', 'capacity'])
      assert.equal(
        isEmployeePeerCoordinationAuthorized(scope, workspaceAssignments, workspaceCatalog, action),
        true
      );
    for (const action of [
      'run',
      'update',
      'cancel',
      'resume',
      'pause_until',
      'approve_pending_tool',
      'reject_pending_tool',
    ])
      assert.equal(
        isEmployeePeerCoordinationAuthorized(scope, workspaceAssignments, workspaceCatalog, action),
        true
      );
  }
});

test('assigned employee can continue an existing task on the same laptop', () => {
  const self = workspaceAssignments[1];
  const scope = {
    ...delegation,
    managerEmployeeId: self.employeeId,
    sourceDeviceId: self.primaryLaptopDeviceId,
    targetDeviceId: self.primaryLaptopDeviceId,
  };
  assert.equal(
    isEmployeePeerCoordinationAuthorized(scope, workspaceAssignments, workspaceCatalog, 'continue'),
    true
  );
  for (const invalid of [
    { ...scope, agentId: 'other-agent' },
    { ...scope, employeeId: 'other-team' },
    { ...scope, sourceDeviceId: 'unassigned-device' },
    { ...scope, targetDeviceId: 'other-device' },
  ]) {
    assert.equal(
      isEmployeePeerCoordinationAuthorized(invalid, workspaceAssignments, workspaceCatalog, 'continue'),
      false
    );
  }
  assert.equal(
    isEmployeePeerCoordinationAuthorized(scope, [...workspaceAssignments, self], workspaceCatalog, 'continue'),
    false
  );
});

test('workspace coordination rejects forged identity, ambiguous assignment and cross-workspace devices', () => {
  const scope = {
    ...delegation,
    sourceDeviceId: 'employee-device',
    employeeId: 'manager',
    targetDeviceId: 'manager-device',
    agentId: 'manager-agent',
  };
  for (const invalid of [
    { ...scope, agentId: 'other-agent' },
    { ...scope, targetDeviceId: 'other-device' },
    { ...scope, sourceDeviceId: 'unassigned-device' },
  ])
    assert.equal(
      isEmployeePeerCoordinationAuthorized(
        invalid,
        workspaceAssignments,
        workspaceCatalog,
        'continue'
      ),
      false
    );
  assert.equal(
    isEmployeePeerCoordinationAuthorized(
      scope,
      [...workspaceAssignments, workspaceAssignments[1]],
      workspaceCatalog,
      'continue'
    ),
    false
  );
  assert.equal(
    isEmployeePeerCoordinationAuthorized(
      scope,
      workspaceAssignments,
      { ...workspaceCatalog, devices: [] },
      'continue'
    ),
    true
  );
  // Reporting metadata is not an authorization credential; the signed source and team are.
  assert.equal(
    isEmployeePeerCoordinationAuthorized(
      { ...scope, managerEmployeeId: 'unrelated-manager' },
      workspaceAssignments,
      workspaceCatalog,
      'continue'
    ),
    true
  );
  assert.equal(
    isEmployeePeerCoordinationAuthorized(
      { ...scope, managerEmployeeId: 'unrelated-manager' },
      workspaceAssignments,
      workspaceCatalog,
      'cancel'
    ),
    true
  );
});

const request = (parentTaskId: string | null, projectParentTaskId?: string) => ({
  method: 'tools/call',
  params: {
    name: 'p1_task',
    arguments: { action: 'update', taskId: delegation.employeeTaskId, parentTaskId },
  },
  delegation: { ...delegation, ...(projectParentTaskId ? { projectParentTaskId } : {}) },
});

test('signed source origin survives transport without changing task ownership', () => {
  const senderOrigin = {
    kind: 'task',
    title: 'Branch review',
    agentId: 'manager-agent',
    sessionId: 'sending-chat',
    deviceId: delegation.sourceDeviceId,
    workspaceId: delegation.workspaceId,
    taskId: 'sending-task',
    ticketId: 'AGLI-2657',
  };
  const parsed = parseEmployeeTaskDelegation({ ...delegation, senderOrigin });
  assert.deepEqual(parsed.senderOrigin, senderOrigin);
  assert.deepEqual(employeeTaskOwnership(parsed), employeeTaskOwnership(delegation));
  for (const invalid of [
    { ...senderOrigin, deviceId: 'other-device' },
    { ...senderOrigin, workspaceId: 'other-workspace' },
    { ...senderOrigin, sessionId: '../receiving-chat' },
    { ...senderOrigin, forged: true },
  ]) {
    assert.throws(() => parseEmployeeTaskDelegation({ ...delegation, senderOrigin: invalid }));
  }
});

test('signed manager association requires the exact project and excludes it from ownership', () => {
  const parsed = parseEmployeeTaskRequest(request('project-one', 'project-one'));
  assert.equal(parsed.delegation.projectParentTaskId, 'project-one');
  assert.equal(employeeTaskOwnership(parsed.delegation).projectParentTaskId, undefined);
  assert.throws(
    () => parseEmployeeTaskRequest(request('project-two', 'project-one')),
    /Signed project parent mismatch/
  );
  assert.throws(
    () => parseEmployeeTaskRequest(request('project-one')),
    /Signed project parent mismatch/
  );
  assert.equal(parseEmployeeTaskRequest(request(null)).params.arguments.parentTaskId, null);
});
test('manager cancellation is bound to one delegated task and is never peer coordination', () => {
  const cancel = (taskId: string) => ({
    method: 'tools/call',
    params: {
      name: 'p1_task',
      arguments: { action: 'cancel', taskId, x_aglit_ai_tool_reason: 'Higher priority work' },
    },
    delegation,
  });
  assert.equal(
    parseEmployeeTaskRequest(cancel(delegation.employeeTaskId)).params.arguments.action,
    'cancel'
  );
  assert.throws(() => parseEmployeeTaskRequest(cancel('other-task')), /Delegated task mismatch/);
  assert.throws(
    () =>
      parseEmployeeTaskRequest({
        ...cancel(delegation.employeeTaskId),
        params: {
          name: 'p1_task',
          arguments: { action: 'cancel', taskId: delegation.employeeTaskId, status: 'completed' },
        },
      }),
    /Unsupported delegated task arguments/
  );
  assert.equal(isEmployeePeerCoordinationAction('cancel'), true);
});

test('delegated creation requires an exact signed Project assertion', () => {
  const create = (parentTaskId?: string, projectParentTaskId?: string) => ({
    method: 'tools/call',
    params: {
      name: 'p1_task',
      arguments: {
        action: 'create',
        name: 'Implement bounded work',
        ...(parentTaskId ? { parentTaskId } : {}),
      },
    },
    delegation: { ...delegation, ...(projectParentTaskId ? { projectParentTaskId } : {}) },
  });
  assert.equal(
    parseEmployeeTaskRequest(create('project-one', 'project-one')).delegation.projectParentTaskId,
    'project-one'
  );
  assert.throws(
    () => parseEmployeeTaskRequest(create('project-two', 'project-one')),
    /Signed project parent mismatch/
  );
  assert.throws(
    () => parseEmployeeTaskRequest(create('project-one')),
    /Signed project parent mismatch/
  );
  assert.throws(
    () => parseEmployeeTaskRequest(create(undefined, 'project-one')),
    /Signed project parent mismatch/
  );
});
