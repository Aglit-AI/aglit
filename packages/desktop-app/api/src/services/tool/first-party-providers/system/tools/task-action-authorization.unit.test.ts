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

  it('allows resume only for the task owned by the current employee chat', () => {
    expect(
      authorizeTaskAction({
        action: 'resume',
        task: {
          id: 'task',
          chatSessionId: 'session',
          delegatedExecution: { role: 'employee', employeeAgentId: 'employee-agent' },
        } as any,
        taskId: 'task',
        callerAgentId: 'employee-agent',
        callerSessionId: 'session',
        employeeIdProvided: false,
        managedEmployeeHasManager: true,
      })
    ).toEqual({ allowed: true });
  });

  it.each([
    ['different session', { chatSessionId: 'other' }],
    [
      'different employee agent',
      {
        chatSessionId: 'session',
        delegatedExecution: { role: 'employee', employeeAgentId: 'other-agent' },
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
