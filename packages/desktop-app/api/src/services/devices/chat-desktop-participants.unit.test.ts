import { promises as fs } from 'node:fs';
import { listChatDesktopParticipants } from './chat-desktop-participants';
import { readEmployeeTaskReference } from './employee-task-dispatch';
import { getDelegatedTaskAuthor } from '../chat/delegated-task-author';
import { resolveEmployeeDeviceInventory } from './registered-device-service';
jest.mock('../chat/delegated-task-author', () => ({ getDelegatedTaskAuthor: jest.fn() }));

jest.mock('node:fs', () => ({ promises: { readdir: jest.fn() } }));
jest.mock('./employee-task-dispatch', () => ({ readEmployeeTaskReference: jest.fn() }));
jest.mock('../workspace/workspace-service', () => ({
  getManagedWorkspaceAgent: jest.fn(async (_storage, _workspace, id) => ({ name: id })),
}));
jest.mock('./registered-device-service', () => ({
  selectEmployeeInventoryAssignments: jest.requireActual('./registered-device-service').selectEmployeeInventoryAssignments,
  resolveEmployeeDeviceInventory: jest.fn((_registry: unknown, assignments: any[], scope: any) => ({
    assignment: assignments.find(entry => entry.agentId === scope.agentId),
    devices: [{ deviceId: scope.primaryLaptopDeviceId, platform: 'mac' }],
  })),
}));

describe('confirmed chat participants', () => {
  it('includes the verified originating manager in an employee task chat', async () => {
    const assignments = [
      {
        employeeId: 'employee-manager',
        agentId: 'manager',
        primaryLaptopDeviceId: 'device-manager',
      },
      {
        employeeId: 'employee-agle',
        agentId: 'agle',
        primaryLaptopDeviceId: 'device-agle',
        managerEmployeeId: 'employee-manager',
      },
      {
        employeeId: 'employee-unrelated',
        agentId: 'unrelated',
        primaryLaptopDeviceId: 'unregistered-device',
      },
    ];
    (fs.readdir as jest.Mock).mockRejectedValue(
      Object.assign(new Error('missing'), { code: 'ENOENT' })
    );
    (getDelegatedTaskAuthor as jest.Mock).mockResolvedValue({
      kind: 'agent',
      id: 'manager',
      displayName: 'Manager',
    });
    const scope = {
      agentId: 'agle',
      workspaceId: 'workspace',
      primaryLaptopDeviceId: 'device-agle',
      sessionId: 'employee-chat',
    };
    const task = {
      workspaceId: 'workspace',
      chatSessionId: 'employee-chat',
      delegatedExecution: {
        role: 'employee',
        employeeAgentId: 'agle',
        employeeDeviceId: 'device-agle',
        originSessionId: 'manager-chat',
      },
    } as any;
    const result = await listChatDesktopParticipants(
      { userDataPath: '/unused' } as any,
      {},
      assignments as any,
      scope,
      task
    );
    expect(result.map(item => [item.agentId, item.sessionId])).toEqual([
      ['manager', 'manager-chat'],
      ['agle', 'employee-chat'],
    ]);
    expect(result.map(item => item.desktopLabel)).toEqual(['manager’s Mac', 'agle’s Mac']);
    expect((resolveEmployeeDeviceInventory as jest.Mock).mock.calls.every(
      ([, selected]) => selected.every((entry: any) => entry.employeeId !== 'employee-unrelated')
    )).toBe(true);
    expect(
      (
        await listChatDesktopParticipants(
          { userDataPath: '/unused' } as any,
          {},
          assignments as any,
          scope,
          { ...task, chatSessionId: 'other-chat' }
        )
      ).map(item => item.agentId)
    ).toEqual(['agle']);
  });
  it('retains all unique employees and defaults to the most recently delegated employee', async () => {
    const assignments = ['manager', 'agle', 'eglit'].map(id => ({
      employeeId: `employee-${id}`,
      agentId: id,
      primaryLaptopDeviceId: `device-${id}`,
    }));
    const refs = ['agle', 'eglit', 'agle', 'eglit'].map((id, index) => ({
      delegation: {
        version: 1,
        managerEmployeeId: 'employee-manager',
        employeeId: `employee-${id}`,
        sourceDeviceId: 'device-manager',
        targetDeviceId: `device-${id}`,
        workspaceId: 'workspace',
        agentId: id,
        originSessionId: index === 3 ? 'other-chat' : 'manager-chat',
        employeeTaskId: `et-${String(index).repeat(40)}`,
        requestId: `request-${index}`,
      },
      creationIntent: { confirmedAt: `2026-09-09T10:0${index}:00Z` },
      latestResult: { sessionId: `session-${id}-${index}` },
      handoff: { admission_status: 'running' },
    }));
    (fs.readdir as jest.Mock).mockResolvedValue(
      refs.map(ref => `${ref.delegation.employeeTaskId}.json`)
    );
    (readEmployeeTaskReference as jest.Mock).mockImplementation(async (_storage, _agent, taskId) =>
      refs.find(ref => ref.delegation.employeeTaskId === taskId)
    );

    const result = await listChatDesktopParticipants(
      { userDataPath: '/unused' } as any,
      {},
      assignments as any,
      {
        agentId: 'manager',
        workspaceId: 'workspace',
        primaryLaptopDeviceId: 'device-manager',
        sessionId: 'manager-chat',
      }
    );
    expect(result.map(item => item.agentId)).toEqual(['manager', 'eglit', 'agle']);
    expect(result.map(item => item.sessionId)).toEqual([
      'manager-chat',
      'session-eglit-1',
      'session-agle-2',
    ]);
    expect(result.at(-1)?.deviceId).toBe('device-agle');
  });
});
