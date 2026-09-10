/// <reference types="jest" />
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
(globalThis as any).ReadableStream ??= ReadableStream;
(globalThis as any).MessagePort ??= MessagePort;
(globalThis as any).MessageChannel ??= MessageChannel;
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
