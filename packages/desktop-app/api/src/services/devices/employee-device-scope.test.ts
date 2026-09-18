import { resolveKeyBoundEmployeeScope } from './employee-device-scope';
import { resolveLocalAttentionOwner } from '../remote/notification-session-scope';
import { getManagedWorkspaceDeviceAssignments } from '../workspace/workspace-service';
import type { FileStorageManager } from '../core/file-storage-manager';

jest.mock('../remote/notification-session-scope', () => ({
  resolveLocalAttentionOwner: jest.fn(),
}));
jest.mock('../workspace/workspace-service', () => ({
  getManagedWorkspaceDeviceAssignments: jest.fn(),
}));

const storage = {} as FileStorageManager;
const deviceId = '6274c588cc041450';
const workspaceId = '5c380cb04542b8c3a1d56ae108cd7c7d';
const assignment = {
  employeeId: 'employee-agle',
  agentId: 'aglit-agle-agent',
  primaryLaptopDeviceId: deviceId,
  additionalDeviceIds: [],
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(resolveLocalAttentionOwner).mockResolvedValue('owner@aglit.ai');
  jest.mocked(getManagedWorkspaceDeviceAssignments).mockResolvedValue([assignment]);
});

it('resolves the employee profile from its sole workspace, rather than the workspace manager', async () => {
  await expect(resolveKeyBoundEmployeeScope(storage, deviceId)).resolves.toEqual({
    deviceId,
    workspaceId,
    agentId: assignment.agentId,
  });
  expect(getManagedWorkspaceDeviceAssignments).toHaveBeenCalledWith(storage, workspaceId);
});

it('cannot establish scope without the installed device identity', async () => {
  jest.mocked(resolveLocalAttentionOwner).mockResolvedValue(undefined);
  await expect(resolveKeyBoundEmployeeScope(storage, deviceId)).resolves.toBeNull();
  expect(getManagedWorkspaceDeviceAssignments).not.toHaveBeenCalled();
  await expect(resolveKeyBoundEmployeeScope(storage, 'unregistered-device')).resolves.toBeNull();
});

it('fails closed when the workspace has no unique assignment for this device', async () => {
  for (const assignments of [
    [],
    [{ ...assignment, primaryLaptopDeviceId: 'another-device' }],
    [assignment, { ...assignment, agentId: 'another-profile' }],
  ]) {
    jest.mocked(getManagedWorkspaceDeviceAssignments).mockResolvedValue(assignments);
    await expect(resolveKeyBoundEmployeeScope(storage, deviceId)).resolves.toBeNull();
  }
  jest
    .mocked(getManagedWorkspaceDeviceAssignments)
    .mockRejectedValue(new Error('Workspace unavailable'));
  await expect(resolveKeyBoundEmployeeScope(storage, deviceId)).resolves.toBeNull();
});
