import type { Task } from '@aglit-ai/types';
import { delegatedTaskExecution } from '../devices/canonical-employee-task';
import { employeeTaskOwnership } from '@aglit-ai/types/employee-task-delegation';
import { getDelegatedTaskAuthor } from './delegated-task-author';
import { getTaskContinuationAuthor, withTaskContinuationAuthor } from './task-continuation-author';

jest.mock('../workspace/workspace-service', () => ({
  getManagedWorkspaceDeviceAssignments: jest.fn(), getManagedWorkspaceAgent: jest.fn(),
}));
import { getManagedWorkspaceDeviceAssignments, getManagedWorkspaceAgent } from '../workspace/workspace-service';

const scope = {
  version: 1 as const, managerEmployeeId: 'mike', employeeId: 'agle',
  sourceDeviceId: 'manager-device', targetDeviceId: 'employee-device', workspaceId: 'workspace',
  agentId: 'agle-agent', originSessionId: 'manager-chat',
  employeeTaskId: `et-${'a'.repeat(40)}`, requestId: 'request',
};
const assignments = [
  { employeeId: 'mike', agentId: 'mike-agent', primaryLaptopDeviceId: 'manager-device' },
  { employeeId: 'agle', agentId: 'agle-agent', primaryLaptopDeviceId: 'employee-device', managerEmployeeId: 'mike' },
];
function task(): Task {
  return { id: scope.employeeTaskId, workspaceId: scope.workspaceId,
    delegatedExecution: delegatedTaskExecution(scope, 'mike-agent', 'employee'),
    sequence: { tool: { config: { agentId: scope.agentId,
      metadata: { employeeTaskDelegation: scope } } } },
  } as Task;
}
const storage = {} as Parameters<typeof getDelegatedTaskAuthor>[1];
beforeEach(() => {
  jest.clearAllMocks();
  (getManagedWorkspaceDeviceAssignments as jest.Mock).mockResolvedValue(assignments);
  (getManagedWorkspaceAgent as jest.Mock).mockResolvedValue({ name: 'Mike' });
});
test('initial employee request carries the manager author without changing execution ownership', async () => {
  const author = await getDelegatedTaskAuthor(task(), storage);
  const context = { ...withTaskContinuationAuthor({ agentId: 'agle-agent', sessionId: 'employee-chat' }, author) };
  expect(getTaskContinuationAuthor(context)).toEqual({ kind: 'agent', id: 'mike-agent', displayName: 'Mike', role: 'manager' });
  expect(context.agentId).toBe('agle-agent');
  expect(context.sessionId).toBe('employee-chat');
});
test('ordinary task metadata cannot opt into manager authorship', async () => {
  const ordinary = task();
  delete ordinary.delegatedExecution;
  expect(await getDelegatedTaskAuthor(ordinary, storage)).toBeUndefined();
  expect(getManagedWorkspaceDeviceAssignments).not.toHaveBeenCalled();
});
test.each(['managerAgentId', 'managerDeviceId', 'employeeAgentId', 'taskId'] as const)(
  'rejects a mismatched persisted %s', async field => {
    const invalid = task();
    invalid.delegatedExecution![field] = 'unrelated';
    await expect(getDelegatedTaskAuthor(invalid, storage)).rejects.toThrow('assignment');
  }
);
test('rejects a reassigned employee', async () => {
  (getManagedWorkspaceDeviceAssignments as jest.Mock).mockResolvedValue([
    assignments[0], { ...assignments[1], managerEmployeeId: 'other-manager' },
  ]);
  await expect(getDelegatedTaskAuthor(task(), storage)).rejects.toThrow('assignment');
});
test('rejects ownership metadata that disagrees with the task agent', async () => {
  const invalid = task();
  (invalid.sequence.tool.config as { agentId: string }).agentId = 'other-agent';
  await expect(getDelegatedTaskAuthor(invalid, storage)).rejects.toThrow('ownership');
});
test('requires the complete persisted delegation rather than an arbitrary author label', async () => {
  const invalid = task();
  (invalid.sequence.tool.config as any).metadata.employeeTaskDelegation = {
    ...employeeTaskOwnership(scope), author: { displayName: 'Spoofed' },
  };
  await expect(getDelegatedTaskAuthor(invalid, storage)).rejects.toThrow();
});
