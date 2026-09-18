import { normalizeRegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import catalog from '../../../../../public-api/src/worker/registered-device-catalog.json';
import type { FileStorageManager } from '../core/file-storage-manager';
import { resolveLocalAttentionOwner } from '../remote/notification-session-scope';
import { getManagedWorkspaceDeviceAssignments } from '../workspace/workspace-service';

/** Identity resolution only: callers must still authenticate and authorize the viewer. */
export async function resolveKeyBoundEmployeeScope(
  storage: FileStorageManager,
  deviceId: string
): Promise<{ deviceId: string; workspaceId: string; agentId: string } | null> {
  const device = normalizeRegisteredDeviceCatalog(catalog).devices.find(
    entry => entry.descriptor.deviceId === deviceId && entry.descriptor.kind === 'laptop'
  );
  if (!device || !(await resolveLocalAttentionOwner(storage, deviceId))) return null;
  const candidates: Array<{ deviceId: string; workspaceId: string; agentId: string }> = [];
  for (const workspaceId of device.workspaceIds) {
    try {
      const assignments = await getManagedWorkspaceDeviceAssignments(storage, workspaceId);
      for (const assignment of assignments) {
        if (assignment.primaryLaptopDeviceId === deviceId) {
          candidates.push({ deviceId, workspaceId, agentId: assignment.agentId });
        }
      }
    } catch {
      // Missing or invalid workspace assignments cannot establish employee identity.
    }
  }
  return candidates.length === 1 ? candidates[0] : null;
}
