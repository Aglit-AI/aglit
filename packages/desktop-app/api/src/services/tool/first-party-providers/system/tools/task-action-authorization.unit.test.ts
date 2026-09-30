import { authorizeTaskAction, taskActionIdentifier } from './task-action-authorization';

const delegation = {
  employeeTaskId: 'delegated-task',
} as any;

describe('task action authorization', () => {
  it.each([
    ['get', undefined],
    ['list', undefined],
    ['get_run', undefined],
    ['list_runs', undefined],
    ['get_active_count', undefined],
  ])('allows managed employee reads: %s', (action, task) => {
    expect(
      authorizeTaskAction({
        action,
        task: task as any,
        callerAgentId: 'employee-agent',
        callerSessionId: 'session',
        employeeIdProvided: false,
        managedEmployeeHasManager: true,
      })
    ).toEqual({ allowed: true });
  });

  it('allows a managed employee to resume its local task from another local chat', () => {
    expect(
      authorizeTaskAction({
        action: 'resume',
        task: {
          id: 'task',
          chatSessionId: 'original-session',
          sequence: { tool: { agentId: 'employee-agent' } },
        } as any,
        taskId: 'task',
        callerAgentId: 'employee-agent',
        callerSessionId: 'different-local-session',
        employeeIdProvided: false,
        managedEmployeeHasManager: true,
      })
    ).toEqual({ allowed: true });
  });

  it.each([
    [
      'different employee agent',
      {
        chatSessionId: 'original-session',
        sequence: { tool: { agentId: 'other-agent' } },
      },
    ],
    [
      'manager receipt',
      {
        chatSessionId: 'session',
        delegatedExecution: { role: 'manager', employeeAgentId: 'employee-agent' },
      },
    ],
  ])('denies resume for %s', (_case, task) => {
    expect(
      authorizeTaskAction({
        action: 'resume',
        task: { id: 'task', ...task } as any,
        taskId: 'task',
        callerAgentId: 'employee-agent',
        callerSessionId: 'session',
        employeeIdProvided: false,
        managedEmployeeHasManager: true,
      }).allowed
    ).toBe(false);
  });

  it('allows managed employees to create local tasks without manager routing', () => {
    expect(
      authorizeTaskAction({
        action: 'create',
        task: null,
        callerAgentId: 'employee-agent',
        callerSessionId: 'session',
        employeeIdProvided: false,
        managedEmployeeHasManager: true,
      })
    ).toEqual({ allowed: true });
  });

  it('allows only the bound delegated task and delegated action set', () => {
    expect(
      authorizeTaskAction({
        action: 'resume',
        task: null,
        taskId: 'delegated-task',
        employeeIdProvided: false,
        managedEmployeeHasManager: false,
        delegation,
      })
    ).toEqual({ allowed: true });
    expect(
      authorizeTaskAction({
        action: 'resume',
        task: null,
        taskId: 'other-task',
        employeeIdProvided: false,
        managedEmployeeHasManager: false,
        delegation,
      }).allowed
    ).toBe(false);
    expect(
      authorizeTaskAction({
        action: 'delete',
        task: null,
        taskId: 'delegated-task',
        employeeIdProvided: false,
        managedEmployeeHasManager: false,
        delegation,
      }).allowed
    ).toBe(false);
  });

  it('keeps employee roster operations out of p1_task', () => {
    const result = authorizeTaskAction({
      action: 'create',
      task: null,
      employeeIdProvided: true,
      managedEmployeeHasManager: false,
    });
    expect(result.allowed).toBe(false);
    if (!result.allowed) expect(result.reason).toContain('p1_employee');
  });

  it('normalizes task identifiers in one place', () => {
    expect(taskActionIdentifier('resume', { task_id: 'snake', taskId: 'camel' })).toBe('snake');
    expect(taskActionIdentifier('run', { task_id: 'snake', taskId: 'camel' })).toBe('camel');
  });
});

it('routes manager cancellation only to the bound employee task and denies another task', () => {
  const base = {
    action: 'cancel',
    task: null,
    employeeIdProvided: true,
    managedEmployeeHasManager: false,
    delegation,
  };
  expect(authorizeTaskAction({ ...base, taskId: 'delegated-task' })).toEqual({ allowed: true });
  expect(authorizeTaskAction({ ...base, taskId: 'other-task' }).allowed).toBe(false);
});
