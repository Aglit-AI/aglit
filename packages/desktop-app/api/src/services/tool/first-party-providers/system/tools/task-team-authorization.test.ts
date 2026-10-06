import assert from 'node:assert/strict';
import test from 'node:test';
import { authorizeTaskAction, isTeamTaskDependency } from './task-action-authorization';
const base = {
  taskId: 'task',
  task: {
    id: 'task',
    workspaceId: 'team',
    sequence: { tool: { agentId: 'other-agent' } },
    delegatedExecution: { role: 'manager', managerAgentId: 'other-manager' },
  } as any,
  callerAgentId: 'peer',
  callerSessionId: 'session',
  employeeIdProvided: false,
  managedEmployeeHasManager: true,
  authenticatedWorkspaceId: 'team',
};
test('pause dependencies need the same team, without manager or receipt bindings', () => {
  assert.equal(
    isTeamTaskDependency(base.task, { id: 'peer-task', workspaceId: 'team' }, 'team'),
    true
  );
  assert.equal(
    isTeamTaskDependency(base.task, { id: 'peer-task', workspaceId: 'other' }, 'team'),
    false
  );
  assert.equal(isTeamTaskDependency(base.task, base.task, 'team'), false);
  assert.equal(isTeamTaskDependency(base.task, null, 'team'), false);
});
test('verified team member can edit and control another owner task', () => {
  for (const action of ['update', 'run', 'continue', 'cancel', 'pause_until', 'resume'])
    assert.deepEqual(authorizeTaskAction({ ...base, action }), { allowed: true });
});
test('workspace mismatch and claimed caller identity do not authorize team access', () => {
  assert.equal(
    authorizeTaskAction({ ...base, action: 'update', authenticatedWorkspaceId: 'different' })
      .allowed,
    false
  );
  assert.equal(
    authorizeTaskAction({
      ...base,
      action: 'update',
      authenticatedWorkspaceId: undefined,
      requireLocalOwnership: true,
    }).allowed,
    false
  );
});
