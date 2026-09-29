/// <reference types="jest" />
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
(globalThis as any).ReadableStream ??= ReadableStream;
(globalThis as any).MessagePort ??= MessagePort;
(globalThis as any).MessageChannel ??= MessageChannel;
jest.mock('../workspace/workspace-service', () => ({}));
jest.mock('./task-definition-contract', () => ({
  ...jest.requireActual('./task-definition-contract'),
  validateTaskDefinition: jest.fn((task: unknown) => ({ accepted: true, task })),
}));
const { TaskService } = require('./task-service');

test('signed repeated canonical linkage repairs session ticket without rewriting task or runs', async () => {
  const execution = { role: 'employee', managerEmployeeId: 'manager', managerDeviceId: 'manager-device',
    managerAgentId: 'manager-agent', employeeId: 'employee', employeeDeviceId: 'employee-device',
    employeeAgentId: 'employee-agent', taskId: 'et-original', originSessionId: 'manager-session' };
  const task = { id: execution.taskId, ticketId: 'AGLE-35', ticketNumber: 35, delegatedExecution: execution };
  const service = Object.create(TaskService.prototype);
  service.getTaskForExecution = jest.fn().mockResolvedValue(task);
  service.adoptDelegatedSessionTicket = jest.fn().mockResolvedValue(undefined);
  service.storageManager = { put: jest.fn() };
  const result = await service.linkDelegatedTaskExecution(task.id, execution, { ticketId: 'AGLE-35', ticketNumber: 35 });
  expect(result).toBe(task);
  expect(service.adoptDelegatedSessionTicket).toHaveBeenCalledWith(task);
  expect(service.storageManager.put).not.toHaveBeenCalled();
});

test('existing employee ticket migrates once to the authenticated manager ticket', async () => {
  const execution = { role: 'employee', managerEmployeeId: 'manager', managerDeviceId: 'manager-device',
    managerAgentId: 'manager-agent', employeeId: 'employee', employeeDeviceId: 'employee-device',
    employeeAgentId: 'employee-agent', taskId: 'et-original', originSessionId: 'manager-session' };
  const task = { id: execution.taskId, ticketId: 'AGLI-114', ticketNumber: 114, delegatedExecution: execution };
  const service = Object.create(TaskService.prototype);
  service.getTaskForExecution = jest.fn().mockResolvedValue(task);
  service.adoptDelegatedSessionTicket = jest.fn().mockResolvedValue(undefined);
  service.clearTaskListCache = jest.fn();
  service.storageManager = { put: jest.fn() };

  const migrated = await service.linkDelegatedTaskExecution(task.id, execution, {
    ticketId: 'AGLE-114', ticketNumber: 114,
  });
  expect(migrated.ticketId).toBe('AGLE-114');
  expect(migrated.delegatedExecution).toEqual({ ...execution, legacyTicketId: 'AGLI-114' });
  expect(service.storageManager.put).toHaveBeenCalledWith('tasks', 'task:et-original', migrated);
  expect(service.adoptDelegatedSessionTicket).toHaveBeenCalledWith(migrated);

  service.getTaskForExecution.mockResolvedValue(migrated);
  await expect(service.linkDelegatedTaskExecution(task.id, execution, {
    ticketId: 'OTHER-114', ticketNumber: 114,
  })).rejects.toThrow('Canonical manager ticket cannot change');
  await expect(service.linkDelegatedTaskExecution(task.id, { ...execution, taskId: 'et-other' }, {
    ticketId: 'AGLE-114', ticketNumber: 114,
  })).rejects.toThrow('Delegated task linkage is missing');
  await expect(service.linkDelegatedTaskExecution(task.id, { ...execution, employeeId: 'other' }, {
    ticketId: 'AGLE-114', ticketNumber: 114,
  })).rejects.toThrow('Delegated task ownership cannot change');
  expect(service.storageManager.put).toHaveBeenCalledTimes(1);
  expect(service.adoptDelegatedSessionTicket).toHaveBeenCalledTimes(1);
});

test('a different number in the existing ticket namespace cannot be adopted', async () => {
  const execution = { role: 'employee', taskId: 'et-original' };
  const service = Object.create(TaskService.prototype);
  service.getTaskForExecution = jest.fn().mockResolvedValue({
    id: execution.taskId, ticketId: 'AGLE-113', ticketNumber: 113, delegatedExecution: execution,
  });
  service.storageManager = { put: jest.fn() };
  await expect(service.linkDelegatedTaskExecution(execution.taskId, execution, {
    ticketId: 'AGLE-114', ticketNumber: 114,
  })).rejects.toThrow('Canonical manager ticket cannot change');
  expect(service.storageManager.put).not.toHaveBeenCalled();
});

test('a different number in the manager ticket namespace cannot replace a legacy employee ticket', async () => {
  const execution = { role: 'employee', taskId: 'et-original' };
  const service = Object.create(TaskService.prototype);
  service.getTaskForExecution = jest.fn().mockResolvedValue({
    id: execution.taskId, ticketId: 'AGLI-114', ticketNumber: 114, delegatedExecution: execution,
  });
  service.adoptDelegatedSessionTicket = jest.fn();
  service.storageManager = { put: jest.fn() };
  await expect(service.linkDelegatedTaskExecution(execution.taskId, execution, {
    ticketId: 'AGLE-115', ticketNumber: 115,
  })).rejects.toThrow('Canonical manager ticket cannot change');
  expect(service.storageManager.put).not.toHaveBeenCalled();
  expect(service.adoptDelegatedSessionTicket).not.toHaveBeenCalled();
});

test('a second legacy employee ticket adopts only the same manager number', async () => {
  const execution = { role: 'employee', taskId: 'et-original-second' };
  const task = {
    id: execution.taskId, ticketId: 'AGLI-115', ticketNumber: 115, delegatedExecution: execution,
  };
  const service = Object.create(TaskService.prototype);
  service.getTaskForExecution = jest.fn().mockResolvedValue(task);
  service.adoptDelegatedSessionTicket = jest.fn();
  service.clearTaskListCache = jest.fn();
  service.storageManager = { put: jest.fn() };

  await expect(service.linkDelegatedTaskExecution(task.id, execution, {
    ticketId: 'AGLE-116', ticketNumber: 116,
  })).rejects.toThrow('Canonical manager ticket cannot change');
  expect(service.storageManager.put).not.toHaveBeenCalled();

  const migrated = await service.linkDelegatedTaskExecution(task.id, execution, {
    ticketId: 'AGLE-115', ticketNumber: 115,
  });
  expect(migrated.ticketId).toBe('AGLE-115');
  expect(migrated.delegatedExecution.legacyTicketId).toBe('AGLI-115');
  expect(service.storageManager.put).toHaveBeenCalledTimes(1);
  expect(service.adoptDelegatedSessionTicket).toHaveBeenCalledWith(migrated);
});

test('legacy allocation adopts the first signed manager number only for its persisted creation scope', async () => {
  const execution = {
    role: 'employee',
    managerEmployeeId: 'manager',
    managerDeviceId: 'm-device',
    managerAgentId: 'm-agent',
    employeeId: 'employee',
    employeeDeviceId: 'e-device',
    employeeAgentId: 'e-agent',
    taskId: 'et-original',
    originSessionId: 'origin',
  };
  const creation = {
    version: 1,
    workspaceId: 'workspace',
    employeeTaskId: execution.taskId,
    managerEmployeeId: 'manager',
    employeeId: 'employee',
    sourceDeviceId: 'm-device',
    targetDeviceId: 'e-device',
    agentId: 'e-agent',
    originSessionId: 'origin',
  };
  const task = {
    id: execution.taskId,
    workspaceId: 'workspace',
    ticketId: 'DEMO-14',
    ticketNumber: 14,
    delegatedExecution: execution,
    sequence: { tool: { config: { metadata: { employeeTaskDelegation: creation } } } },
  };
  const service = Object.create(TaskService.prototype);
  service.getTaskForExecution = jest.fn().mockResolvedValue(task);
  service.adoptDelegatedSessionTicket = jest.fn();
  service.clearTaskListCache = jest.fn();
  service.storageManager = { put: jest.fn() };
  const migrated = await service.linkDelegatedTaskExecution(task.id, execution, {
    ticketId: 'DEMO-19',
    ticketNumber: 19,
  });
  expect(migrated.ticketId).toBe('DEMO-19');
  expect(migrated.delegatedExecution.legacyTicketId).toBe('DEMO-14');
  service.getTaskForExecution.mockResolvedValue(migrated);
  await expect(
    service.linkDelegatedTaskExecution(task.id, execution, {
      ticketId: 'DEMO-20',
      ticketNumber: 20,
    })
  ).rejects.toThrow('Canonical manager ticket cannot change');
  service.getTaskForExecution.mockResolvedValue({
    ...task,
    sequence: {
      tool: {
        config: {
          metadata: {
            employeeTaskDelegation: { ...creation, originSessionId: 'different-origin' },
          },
        },
      },
    },
  });
  await expect(
    service.linkDelegatedTaskExecution(task.id, execution, {
      ticketId: 'DEMO-19',
      ticketNumber: 19,
    })
  ).rejects.toThrow('Canonical manager ticket cannot change');
});
