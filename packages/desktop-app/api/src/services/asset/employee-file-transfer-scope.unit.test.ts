import { promises as fs } from 'node:fs';
import {
  validateEmployeeTransferDestination,
  resolveEmployeeTransferSource,
} from './employee-file-transfer-scope';
import {
  isEmployeePeerCoordinationAuthorized,
  isEmployeeTaskDelegationAuthorized,
  parseEmployeeFileTransferManifest,
} from '@aglit-ai/types/employee-task-delegation';
let mockRegisteredDeviceId = 'manager-device';
const mockTasks = {
  getTaskForExecution: jest.fn(),
  resolveTaskBySessionId: jest.fn(),
  listTaskRuns: jest.fn(),
};
const mockStorage = { userDataPath: '/test' };
const mockAssignments = [
  { employeeId: 'manager', agentId: 'manager-agent', primaryLaptopDeviceId: 'manager-device' },
  {
    employeeId: 'a',
    agentId: 'a-agent',
    primaryLaptopDeviceId: 'a-device',
    managerEmployeeId: 'manager',
  },
  {
    employeeId: 'b',
    agentId: 'b-agent',
    primaryLaptopDeviceId: 'b-device',
    managerEmployeeId: 'manager',
  },
];
jest.mock('tsyringe', () => ({
  container: {
    resolve: (type: any) => type.name === 'RemoteAccessService'
      ? { getRegisteredDeviceId: async () => mockRegisteredDeviceId }
      : (type.name === 'FileStorageManager' ? mockStorage : mockTasks),
  },
}));
jest.mock('../core/file-storage-manager', () => ({
  FileStorageManager: class FileStorageManager {},
}));
jest.mock('../task/task-service', () => ({ TaskService: class TaskService {} }));
jest.mock('../task/task-definition-contract', () => ({
  getTaskDefinitionAgentId: (t: any) => t.agentId,
}));
jest.mock('../chat/session-path-resolver', () => ({
  getAgentSessionPath: (_s: any, a: string, id: string) => '/test/' + a + '/' + id,
}));
jest.mock('../workspace/workspace-service', () => ({
  getManagedWorkspaceDeviceAssignments: async () => mockAssignments,
}));
jest.mock('../remote/remote-access-service', () => ({ RemoteAccessService: class RemoteAccessService {} }));
jest.mock('../tool/first-party-providers/system/tools/workspace-scope', () => ({
  resolveWorkspaceScope: async () => ({ workspaceId: 'workspace', workspaceIdSource: 'session' }),
}));
const delegation = {
  version: 1 as const,
  requestId: 'request',
  managerEmployeeId: 'manager',
  employeeId: 'a',
  sourceDeviceId: 'manager-device',
  targetDeviceId: 'a-device',
  workspaceId: 'workspace',
  agentId: 'a-agent',
  originSessionId: 'manager-chat',
  employeeTaskId: 'task-a',
};
const base = {
  version: 1 as const,
  delegation,
  direction: 'to_manager' as const,
  sourceSessionId: 'a-chat',
  sourceRunId: 'a-run',
  targetAgentId: 'manager-agent',
  targetSessionId: 'manager-chat',
  assetPath: 'transfers/request/proof.png',
  byteCount: 3,
  sha256: 'a'.repeat(64),
};
const catalog = {
  devices: mockAssignments.map(a => ({
    descriptor: { deviceId: a.primaryLaptopDeviceId, kind: 'laptop' },
    workspaceIds: ['workspace'],
  })),
} as any;
beforeEach(() => {
  jest.clearAllMocks();
  mockRegisteredDeviceId = 'manager-device';
  delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
  delete process.env.AGLIT_MANAGED_DEVICE_ID;
  mockTasks.resolveTaskBySessionId.mockResolvedValue(null);
  jest.spyOn(fs, 'readFile').mockResolvedValue(
    JSON.stringify({
      agentId: 'manager-agent',
      workspaceId: 'workspace',
      sessionId: 'manager-chat',
      deviceId: 'manager-device',
    })
  );
  jest.spyOn(fs, 'realpath').mockImplementation(async (p: any) => String(p));
});
afterEach(() => jest.restoreAllMocks());
it('accepts an existing unticketed manager inbox without synthetic parent or outbound receipt', async () => {
  expect(await validateEmployeeTransferDestination(mockStorage as any, base)).toBe(
    '/test/manager-agent/manager-chat'
  );
  expect(mockTasks.getTaskForExecution).not.toHaveBeenCalled();
});
it.each([
  { agentId: 'other' },
  { workspaceId: 'other' },
  { deviceId: 'a-device' },
  { sessionId: 'other' },
])('denies wrong receiving session scope %j', async change => {
  jest.mocked(fs.readFile).mockResolvedValue(
    JSON.stringify({
      agentId: 'manager-agent',
      workspaceId: 'workspace',
      sessionId: 'manager-chat',
      deviceId: 'manager-device',
      ...change,
    })
  );
  await expect(validateEmployeeTransferDestination(mockStorage as any, base)).rejects.toThrow(
    'ownership mismatch'
  );
});
it('denies an unrelated manager even with matching session names', async () => {
  await expect(
    validateEmployeeTransferDestination(mockStorage as any, {
      ...base,
      delegation: { ...delegation, managerEmployeeId: 'outsider' },
    })
  ).rejects.toThrow('ownership mismatch');
});
it('allows teammates through the communication relationship and an exact recipient run', async () => {
  mockRegisteredDeviceId = 'b-device';
  const scope = {
    ...delegation,
    sourceDeviceId: 'a-device',
    targetDeviceId: 'b-device',
    employeeId: 'b',
    agentId: 'b-agent',
    employeeTaskId: 'task-b',
  };
  expect(isEmployeePeerCoordinationAuthorized(scope, mockAssignments as any, catalog, 'get')).toBe(
    true
  );
  expect(isEmployeeTaskDelegationAuthorized(scope, mockAssignments as any, catalog)).toBe(false);
  jest.mocked(fs.readFile).mockResolvedValue(
    JSON.stringify({
      agentId: 'b-agent',
      workspaceId: 'workspace',
      sessionId: 'b-chat',
      deviceId: 'b-device',
    })
  );
  mockTasks.getTaskForExecution.mockResolvedValue({
    id: 'task-b',
    workspaceId: 'workspace',
    agentId: 'b-agent',
  });
  mockTasks.listTaskRuns.mockResolvedValue([
    { id: 'b-run', taskId: 'task-b', chatSessionId: 'b-chat' },
  ]);
  const m = {
    ...base,
    delegation: scope,
    direction: 'to_employee' as const,
    targetTaskId: 'task-b',
    targetAgentId: 'b-agent',
    targetSessionId: 'b-chat',
  };
  expect(await validateEmployeeTransferDestination(mockStorage as any, m)).toBe(
    '/test/b-agent/b-chat'
  );
  mockTasks.listTaskRuns.mockResolvedValue([
    { id: 'b-run', taskId: 'task-b', chatSessionId: 'other' },
  ]);
  await expect(validateEmployeeTransferDestination(mockStorage as any, m)).rejects.toThrow(
    'authorized team task'
  );
  expect(
    isEmployeePeerCoordinationAuthorized(
      { ...scope, managerEmployeeId: 'outsider' },
      mockAssignments as any,
      catalog,
      'get'
    )
  ).toBe(false);
  expect(
    isEmployeePeerCoordinationAuthorized(
      { ...scope, workspaceId: 'other' },
      mockAssignments as any,
      catalog,
      'get'
    )
  ).toBe(false);
});
it('lets an unticketed manager send without manufacturing a task run', async () => {
  mockTasks.resolveTaskBySessionId.mockResolvedValue({
    id: 'unrelated-manager-task',
    workspaceId: 'workspace',
    agentId: 'manager-agent',
  });
  const result = await resolveEmployeeTransferSource(
    {
      employee_id: 'a',
      task_id: 'task-a',
      target_session_id: 'a-chat',
      source_path: '/test/manager-agent/manager-chat/proof.png',
    },
    { agentId: 'manager-agent', sessionId: 'manager-chat', id: 'execution' } as any
  );
  expect(result.manifestScope.sourceRunId).toBeUndefined();
  expect(mockTasks.resolveTaskBySessionId).not.toHaveBeenCalled();
  expect(mockTasks.listTaskRuns).not.toHaveBeenCalled();
  expect(result.manifestScope.targetTaskId).toBe('task-a');
  expect(
    parseEmployeeFileTransferManifest({
      ...result.manifestScope,
      assetPath: 'transfers/' + result.manifestScope.delegation.requestId + '/proof.png',
      byteCount: 3,
      sha256: 'a'.repeat(64),
    }).sourceRunId
  ).toBeUndefined();
});
it('constructs current team return scope without historical parent bindings', async () => {
  mockRegisteredDeviceId = 'a-device';
  mockTasks.getTaskForExecution.mockResolvedValue({
    id: 'task-a',
    workspaceId: 'workspace',
    agentId: 'a-agent',
  });
  mockTasks.listTaskRuns.mockResolvedValue([
    { id: 'a-run-old', taskId: 'task-a', chatSessionId: 'a-chat', startedAt: '2026-09-30T00:00:00Z' },
    { id: 'a-run', taskId: 'task-a', chatSessionId: 'a-chat', startedAt: '2026-10-01T00:00:00Z' },
  ]);
  const result = await resolveEmployeeTransferSource(
    {
      employee_id: 'manager',
      task_id: 'task-a',
      target_session_id: 'manager-chat',
      source_path: '/test/a-agent/a-chat/proof.png',
    },
    { agentId: 'a-agent', sessionId: 'a-chat', id: 'execution' } as any
  );
  expect(result.manifestScope.targetTaskId).toBeUndefined();
  expect(result.manifestScope.sourceRunId).toBe('a-run');
  expect(mockTasks.resolveTaskBySessionId).not.toHaveBeenCalled();
  expect(mockTasks.getTaskForExecution).toHaveBeenCalledWith('task-a', 'workspace');
  expect(
    parseEmployeeFileTransferManifest({
      ...result.manifestScope,
      assetPath: 'transfers/' + result.manifestScope.delegation.requestId + '/proof.png',
      byteCount: 3,
      sha256: 'a'.repeat(64),
    }).direction
  ).toBe('to_manager');
  await expect(
    resolveEmployeeTransferSource(
      {
        employee_id: 'manager',
        task_id: 'task-a',
        target_session_id: 'manager-chat',
        source_path: '/test/sessions/a-chat/proof.png',
      },
      { agentId: 'a-agent', sessionId: 'a-chat', id: 'execution' } as any
    )
  ).resolves.toMatchObject({
    sourcePath: '/test/sessions/a-chat/proof.png',
    manifestScope: expect.not.objectContaining({ sourceAssetPath: expect.anything() }),
  });
});
it('rejects omitted employee run or recipient task and invalid identifier fields', () => {
  expect(() => parseEmployeeFileTransferManifest({ ...base, sourceRunId: undefined })).toThrow();
  expect(() =>
    parseEmployeeFileTransferManifest({
      ...base,
      direction: 'to_employee',
      targetTaskId: undefined,
    })
  ).toThrow();
  expect(() => parseEmployeeFileTransferManifest({ ...base, sourceRunId: '../bad' })).toThrow();
});
