import { container } from 'tsyringe';
import { executeEmployeeTaskOperation } from '../../../../devices/employee-task-dispatch';
import { getManagedEmployeeComputerLoad } from '../../../../devices/employee-task-dispatch';
import { scopeEmployeeTaskResult } from '../../../../devices/employee-task-result';
import { EmployeeTool } from './employee-tool';

jest.mock('../../../../devices/employee-task-dispatch', () => ({
  executeEmployeeTaskOperation: jest.fn(),
  getManagedEmployeeComputerLoad: jest.fn(),
  listManagedEmployees: jest.fn(),
}));
jest.mock('../../../../devices/employee-task-result', () => ({
  scopeEmployeeTaskResult: jest.fn((_result, reference) => ({ reference })),
}));
jest.mock('../../../../task/task-service', () => ({ TaskService: class TaskService {} }));

const reference = {
  delegation: { employeeTaskId: 'et-task' },
  parentTaskId: 'parent',
  employeeDisplayName: 'Agle',
  updatedAt: '2026-09-18T00:00:00.000Z',
};

it('atomically starts or queues a newly created employee task', async () => {
  const execute = executeEmployeeTaskOperation as jest.Mock;
  execute
    .mockResolvedValueOnce({ content: [], _meta: { employeeTask: reference } })
    .mockResolvedValueOnce({
      content: [],
      _meta: { employeeTask: reference, result: { action: 'run', sessionId: 'employee-chat' } },
    });
  jest.spyOn(container, 'resolve').mockReturnValue({
    getTaskForExecution: jest.fn().mockResolvedValue({ id: 'et-task' }),
  } as any);

  await new EmployeeTool().execute(
    { action: 'create', employee_id: 'agle', name: 'Investigate issue' },
    { id: 'create-execution', agentId: 'manager', sessionId: 'manager-chat' } as any
  );

  expect(execute).toHaveBeenNthCalledWith(
    2,
    { action: 'run', employee_id: 'agle', taskId: 'et-task', focus: false },
    expect.objectContaining({ id: 'create-execution:employee-auto-run' })
  );
  expect(scopeEmployeeTaskResult).toHaveBeenCalledWith(
    expect.objectContaining({
      _meta: expect.objectContaining({
        result: expect.objectContaining({ sessionId: 'employee-chat' }),
      }),
    }),
    reference,
    { id: 'et-task' },
    'manager'
  );
});

it('returns one read-only employee computer load snapshot without creating a task', async () => {
  (getManagedEmployeeComputerLoad as jest.Mock).mockResolvedValue({
    success: true,
    action: 'computer_load',
    employee: { employee_id: 'agle', name: 'Agle' },
    capacity: { status: 'available', device: { cpu_percent: 18 } },
  });

  const result = await new EmployeeTool().execute(
    { action: 'computer_load', employee_id: 'agle' },
    { id: 'load-execution', agentId: 'manager', sessionId: 'manager-chat' } as any
  );

  expect(getManagedEmployeeComputerLoad).toHaveBeenCalledWith(
    'agle',
    expect.objectContaining({ agentId: 'manager' })
  );
  expect(result._meta?.result).toMatchObject({
    action: 'computer_load',
    capacity: { status: 'available' },
  });
  expect(executeEmployeeTaskOperation).not.toHaveBeenCalled();
});
