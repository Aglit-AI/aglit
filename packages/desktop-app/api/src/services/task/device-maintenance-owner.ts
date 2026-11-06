import type { FileStorageManager } from '../core/file-storage-manager';
import { resolveKeyBoundEmployeeScope } from '../devices/employee-device-scope';
import { getManagedWorkspaceAgent } from '../workspace/workspace-service';
import type { DeviceMaintenanceOwner } from './default-device-tasks';

/** The enrolled laptop assignment and scoped profile own identity, not the requester. */
export async function resolveDeviceMaintenanceOwner(
  storage: FileStorageManager,
  deviceId: string
): Promise<DeviceMaintenanceOwner> {
  const scope = await resolveKeyBoundEmployeeScope(storage, deviceId);
  if (!scope) throw new Error('Unique enrolled device owner unavailable');
  const agent = await getManagedWorkspaceAgent(storage, scope.workspaceId, scope.employeeId);
  if (!agent?.name?.trim()) throw new Error('Canonical device agent profile unavailable');
  return { ...scope, agentName: agent.name.trim() };
}
