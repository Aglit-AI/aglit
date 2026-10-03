/// <reference types="jest" />
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
Object.assign(globalThis, { ReadableStream, MessageChannel, MessagePort });
const mockIsManagedTaskId = jest.fn();
jest.mock('../workspace/workspace-service', () => ({
  isManagedTaskId: (...args: unknown[]) => mockIsManagedTaskId(...args),
}));
const { TaskService } = require('./task-service');

const root = {
  id: 'legacy',
  name: 'History',
  status: 'completed',
  ticketId: 'TASK-631',
  ticketNumber: 631,
  trigger: [{ type: 'email' }],
  sequence: { tool: { config: { agentId: 'root-agent' } } },
  requestedByEmail: 'CaseSensitive@example.com',
  allowedNotificationRecipientEmails: [],
  resolutionNote: null,
  chatSessionId: 'original-native-chat',
  delegatedExecution: {
    role: 'employee',
    employeeAgentId: 'root-agent',
    managerAgentId: 'manager',
  },
};
const child = { ...root, id: 'child', parentTaskId: root.id, status: 'paused' };
const project = { id: 'project', kind: 'project', workspaceId: 'team-a' };
const setup = (records: unknown[] = [root, child]) => {
  const service = Object.create(TaskService.prototype);
  service.resolveCanonicalTaskId = jest.fn(async id => id);
  service.getTaskForLifecycle = jest.fn().mockResolvedValue(project);
  service.storageManager = {
    entries: jest.fn().mockResolvedValue(records.map((t: any) => ['task:' + t.id, t])),
    put: jest.fn().mockResolvedValue(undefined),
  };
  service.clearTaskListCache = jest.fn();
  service.updateTask = jest.fn();
  service.assignTaskTicketFields = jest.fn();
  service.listLocalTasks = jest.fn();
  return service;
};
beforeEach(() => mockIsManagedTaskId.mockReset().mockResolvedValue(false));

it('persists only project/scope metadata from raw history and keeps nested task parents', async () => {
  const service = setup();
  const assigned = await service.assignTaskToProject(root.id, project.id, 'team-a');
  expect(assigned).toEqual({
    ...root,
    workspaceId: 'team-a',
    parentTaskId: project.id,
    updatedAt: expect.any(String),
  });
  expect(service.storageManager.put).toHaveBeenNthCalledWith(1, 'tasks', 'task:legacy', assigned);
  expect(service.storageManager.put).toHaveBeenNthCalledWith(2, 'tasks', 'task:child', {
    ...child,
    workspaceId: 'team-a',
    updatedAt: expect.any(String),
  });
  expect(service.assignTaskTicketFields).not.toHaveBeenCalled();
  expect(service.updateTask).not.toHaveBeenCalled();
  expect(service.listLocalTasks).not.toHaveBeenCalled();
});

it('checks every adoption candidate for source ownership before writing the root', async () => {
  const service = setup();
  mockIsManagedTaskId.mockImplementation(async (_storage, id) => id === child.id);
  await expect(service.assignTaskToProject(root.id, project.id, 'team-a')).rejects.toThrow(
    'Managed pointer'
  );
  expect(service.storageManager.put).not.toHaveBeenCalled();
});

it('rejects managed roots before any local record write', async () => {
  const service = setup();
  mockIsManagedTaskId.mockResolvedValue(true);
  await expect(service.assignTaskToProject(root.id, project.id, 'team-a')).rejects.toThrow(
    'Managed pointer'
  );
  expect(service.storageManager.put).not.toHaveBeenCalled();
});

it('rejects a foreign descendant before changing any root metadata', async () => {
  const service = setup([root, { ...child, workspaceId: 'team-b' }]);
  await expect(service.assignTaskToProject(root.id, project.id, 'team-a')).rejects.toThrow(
    'same workspace'
  );
  expect(service.storageManager.put).not.toHaveBeenCalled();
});
