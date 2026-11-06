import { createPublicKey } from 'node:crypto';
import type { FileStorageManager } from '../core/file-storage-manager';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';
import { getWorkspaceDeviceAssignments, listPackageReferences } from '../workspace/workspace-service';

/** Identity resolution only: current local identity and enrolled team keys must agree. */
export async function resolveKeyBoundEmployeeScope(
  storage: FileStorageManager, deviceId: string
): Promise<{ deviceId: string; workspaceId: string; employeeId: string } | null> {
  if (getLocalSessionDeviceId() !== deviceId) return null;
  let identity: Awaited<ReturnType<typeof readRemoteDeviceIdentity>>;
  try { identity = await readRemoteDeviceIdentity(storage.userDataPath); } catch { return null; }
  const candidates: Array<{ deviceId: string; workspaceId: string; employeeId: string }> = [];
  for (const reference of (await listPackageReferences(storage)).filter(value => value.enabled !== false)) {
    try {
      const assignments = await getWorkspaceDeviceAssignments(storage, reference.id);
      for (const assignment of assignments) {
        if (assignment.primaryLaptopDeviceId !== deviceId || !assignment.primaryLaptopPublicKey) continue;
        const key = createPublicKey(assignment.primaryLaptopPublicKey).export({ type: 'spki', format: 'der' }).toString('base64');
        if (key === identity.publicKey) candidates.push({ deviceId, workspaceId: reference.id, employeeId: assignment.employeeId });
      }
    } catch { /* Missing, invalid or ambiguous enrollment cannot establish identity. */ }
  }
  return candidates.length === 1 ? candidates[0] : null;
}
