import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CallToolResult, Task } from '@aglit-ai/types';
import type { EmployeeTaskReference } from './employee-task-dispatch';
import {
  assertEmployeeTaskCreationIdentity,
  scopeEmployeeTaskResult,
} from './employee-task-result';

test('creation cannot confirm a local task substituted for the delegated identity', () => {
  for (const result of [
    {},
    { taskId: 'local-task' },
    { taskId: 'et-child', task: { id: 'local-task' } },
  ]) {
    assert.throws(
      () => assertEmployeeTaskCreationIdentity({ content: [], _meta: { result } }, 'et-child'),
      /original delegated task identity/
    );
  }
  for (const result of [{ taskId: 'et-child' }, { task: { id: 'et-child' } }]) {
    assert.doesNotThrow(() =>
      assertEmployeeTaskCreationIdentity({ content: [], _meta: { result } }, 'et-child')
    );
  }
});

const reference = {
  parentTaskId: 'manager-task',
  employeeDisplayName: 'Brian',
  updatedAt: '2026-09-09',
  delegation: {
    version: 1,
    managerEmployeeId: 'manager',
    employeeId: 'employee',
    sourceDeviceId: 'manager-device',
    targetDeviceId: 'employee-device',
    workspaceId: 'workspace',
    agentId: 'employee-agent',
    originSessionId: 'manager-session',
    employeeTaskId: 'et-child',
    requestId: 'request',
  },
} as EmployeeTaskReference;
const manager = {
  id: 'et-child',
  parentTaskId: 'manager-task',
  ticketId: 'AGLE-42',
  workspaceId: 'workspace',
  delegatedExecution: {
    role: 'manager', managerEmployeeId: 'manager', managerDeviceId: 'manager-device',
    managerAgentId: 'manager-agent', employeeId: 'employee', employeeDeviceId: 'employee-device',
    employeeAgentId: 'employee-agent', taskId: 'et-child', originSessionId: 'manager-session',
  },
} as Task;

test('employee task, run, session and ticket remain scoped to the employee device', () => {
  const outcome = {
    success: true,
    action: 'run',
    taskId: 'et-child',
    runId: 'employee-run',
    sessionId: 'employee-session',
    task: { id: 'et-child', ticketId: 'AGLE-1' },
  };
  const input: CallToolResult = {
    content: [{ type: 'text', text: 'Started' }],
    _meta: {
      result: outcome,
      task: outcome.task,
      sessionId: 'employee-session',
      agentId: 'employee-agent',
      streamId: 'employee-stream',
    },
  };
  const output = scopeEmployeeTaskResult(input, reference, manager, 'manager-agent');
  assert.deepEqual(output._meta?.task, {
    taskId: 'et-child',
    ticketId: 'AGLE-42',
    workspaceId: 'workspace',
    deviceId: 'manager-device',
    agentId: 'manager-agent',
    sessionId: 'manager-session',
  });
  const result = output._meta!.result as any;
  assert.equal(result.task, manager);
  assert.equal(result.taskId, 'et-child');
  assert.equal(result.task.ticketId, 'AGLE-42');
  assert.equal(result.employeeTask.deviceId, 'employee-device');
  assert.equal(result.employeeTask.result, outcome);
  assert.equal(result.employeeTask.result.runId, 'employee-run');
  for (const key of ['sessionId', 'agentId', 'streamId'])
    assert.equal(output._meta![key], undefined);
  assert.equal(input._meta!.task, outcome.task);
  assert.equal(output.content, input.content);
});

test('mismatched manager task and workspace fail closed', () => {
  const input: CallToolResult = { content: [] };
  for (const change of [
    { id: 'manager-task' },
    { workspaceId: 'other-workspace' },
  ]) {
    assert.throws(
      () => scopeEmployeeTaskResult(input, reference, { ...manager, ...change }, 'manager-agent'),
      /persisted delegation/
    );
  }
});

test('every immutable delegation identity mismatch fails closed', () => {
  for (const field of Object.keys(manager.delegatedExecution!)) {
    assert.throws(() => scopeEmployeeTaskResult(
      { content: [] }, reference,
      { ...manager, delegatedExecution: { ...manager.delegatedExecution!, [field]: 'unrelated' } } as Task,
      'manager-agent'
    ), /persisted delegation/);
  }
});

test('reassigned Project is the expected canonical parent without changing delegation ownership', () => {
  const reassignedReference = { ...reference, projectTaskId: 'project-task' };
  const reassignedManager = { ...manager, parentTaskId: 'project-task' };
  assert.doesNotThrow(() =>
    scopeEmployeeTaskResult(
      { content: [] },
      reassignedReference,
      reassignedManager,
      'manager-agent'
    )
  );
  assert.doesNotThrow(
    () => scopeEmployeeTaskResult({ content: [] }, reassignedReference, manager, 'manager-agent'),
  );
  assert.doesNotThrow(() => scopeEmployeeTaskResult(
    { content: [] }, reference, reassignedManager, 'manager-agent'
  ));
  assert.throws(
    () =>
      scopeEmployeeTaskResult(
        { content: [] },
        reassignedReference,
        {
          ...reassignedManager,
          delegatedExecution: { role: 'employee' },
        } as Task,
        'manager-agent'
      ),
    /persisted delegation/
  );
});

test('Project planning changes preserve canonical task identity across historical receipts', () => {
  assert.doesNotThrow(() =>
    scopeEmployeeTaskResult(
      { content: [] },
      { ...reference, projectTaskId: null },
      { ...manager, parentTaskId: undefined },
      'manager-agent'
    )
  );
  assert.doesNotThrow(
    () =>
      scopeEmployeeTaskResult(
        { content: [] },
        { ...reference, projectTaskId: null },
        manager,
        'manager-agent'
      ),
  );
  assert.doesNotThrow(() =>
    scopeEmployeeTaskResult({ content: [] }, reference, manager, 'manager-agent')
  );
});

test('employee errors retain failure and handoff receipt without ambient employee identity', () => {
  const output = scopeEmployeeTaskResult(
    { isError: true, content: [], _meta: { error: 'Failed', task: { taskId: 'et-child' } } },
    reference,
    manager,
    'manager-agent'
  );
  assert.equal(output.isError, true);
  assert.equal((output._meta!.result as any).success, false);
  assert.equal((output._meta!.employeeTask as any).parentTaskId, 'manager-task');
  assert.equal((output._meta!.result as any).employeeTask.error, 'Failed');
});

test('conversation link uses the canonical employee session, never the untrusted outcome session', () => {
  const canonical = {
    ...manager,
    delegatedExecution: { ...manager.delegatedExecution!, sessionId: 'persisted-session' },
  };
  const output = scopeEmployeeTaskResult(
    { content: [], _meta: { result: { sessionId: 'other-session' } } },
    reference,
    canonical,
    'manager-agent'
  );
  const expected = '/employees/employee-device/chats/persisted-session';
  assert.equal((output._meta!.result as any).employeeTask.chatPath, expected);
  assert.equal((output._meta!.employeeTask as any).employee.sessionId, 'persisted-session');
  assert.match(JSON.stringify(output.content), /persisted-session/);
  assert.doesNotMatch(JSON.stringify(output.content), /other-session/);
});

test('queued delegation has no guessed conversation link', () => {
  const output = scopeEmployeeTaskResult(
    { content: [], _meta: { result: { sessionId: 'other-session' } } },
    reference,
    manager,
    'manager-agent'
  );
  assert.equal((output._meta!.result as any).employeeTask.chatPath, undefined);
  assert.equal((output._meta!.employeeTask as any).employee.sessionId, undefined);
  assert.deepEqual(output.content, []);
});

test('cancellation preserves the employee receipt without implying completion or termination', () => {
  for (const cancelled of [true, false]) {
    const outcome = { success: true, action: 'cancel', taskId: 'et-child', cancelled };
    const output = scopeEmployeeTaskResult(
      { content: [], _meta: { result: outcome, sessionId: 'untrusted' } },
      reference,
      manager,
      'manager-agent'
    );
    assert.deepEqual(output._meta!.result, outcome);
    assert.equal((output._meta!.employeeTask as any).employee.result, outcome);
    assert.equal(output._meta!.sessionId, undefined);
    assert.equal(manager.status, undefined);
  }
});
