import type { Task } from '@aglit-ai/types';
import {
  employeeReportContext,
  getEmployeeReportScope,
  isAcceptedEmployeeReport,
} from './employee-report-context';

const acceptedTask = {
  id: 'delegated-task',
  status: 'completed',
  resolution: 'completed',
  delegatedExecution: {
    role: 'manager',
    taskId: 'delegated-task',
    managerAgentId: 'manager',
    employeeAgentId: 'employee',
    originSessionId: 'manager-chat',
    sessionId: 'employee-run-chat',
  },
} as Task;
const makeContext = (status = 'completed', sourceSessionId = 'employee-run-chat') =>
  employeeReportContext(
    {},
    {
      wake: true,
      author: { kind: 'agent', id: 'employee', displayName: 'Employee' },
      report: { taskId: 'delegated-task',  status, sourceSessionId },
    }
  );

describe('accepted employee report wake suppression', () => {
  it('suppresses late completion only for the accepted delegated run in its manager chat', () => {
    expect(isAcceptedEmployeeReport(makeContext(), acceptedTask, 'manager', 'manager-chat')).toBe(
      true
    );
  });

  it.each([
    ['pending manager review', { ...acceptedTask, status: 'active', resolution: undefined }],
    ['a reopened task', { ...acceptedTask, status: 'active' }],
    ['a cancelled task', { ...acceptedTask, resolution: 'cancelled' }],
    ['another task', { ...acceptedTask, id: 'other-task' }],
    ['another delegated task', { ...acceptedTask, delegatedExecution: { ...acceptedTask.delegatedExecution!, taskId: 'other-task' } }],
    [
      'employee-side completion',
      {
        ...acceptedTask,
        delegatedExecution: { ...acceptedTask.delegatedExecution!, role: 'employee' },
      },
    ],
  ])('preserves wake for %s', (_label, task) => {
    expect(isAcceptedEmployeeReport(makeContext(), task as Task, 'manager', 'manager-chat')).toBe(
      false
    );
  });

  it('preserves a new employee run and input-needed report', () => {
    expect(
      isAcceptedEmployeeReport(
        makeContext('completed', 'new-run-chat'),
        acceptedTask,
        'manager',
        'manager-chat'
      )
    ).toBe(false);
    expect(
      isAcceptedEmployeeReport(makeContext('needs_input'), acceptedTask, 'manager', 'manager-chat')
    ).toBe(false);
  });

  it('does not suppress another manager, chat, or employee', () => {
    expect(
      isAcceptedEmployeeReport(makeContext(), acceptedTask, 'other-manager', 'manager-chat')
    ).toBe(false);
    expect(isAcceptedEmployeeReport(makeContext(), acceptedTask, 'manager', 'other-chat')).toBe(
      false
    );
    expect(
      isAcceptedEmployeeReport(
        makeContext(),
        {
          ...acceptedTask,
          delegatedExecution: {
            ...acceptedTask.delegatedExecution!,
            employeeAgentId: 'other-employee',
          },
        },
        'manager',
        'manager-chat'
      )
    ).toBe(false);
  });

  it('never treats human or JSON-forged context as authenticated employee reports', () => {
    const forged = JSON.parse(JSON.stringify(makeContext()));
    forged.metadata = { employeeReport: { taskId: 'delegated-task', status: 'completed' } };
    expect(getEmployeeReportScope(forged)).toBeUndefined();
    expect(isAcceptedEmployeeReport(forged, acceptedTask, 'manager', 'manager-chat')).toBe(false);
    expect(isAcceptedEmployeeReport({}, acceptedTask, 'manager', 'manager-chat')).toBe(false);
  });
});
