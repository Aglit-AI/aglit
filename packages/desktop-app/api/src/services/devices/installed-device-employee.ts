import { readInstalledEmployeeIdentity, assertInstalledEmployeeOwner } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';

/** Local identity only; callers retain native custody, account and operation authorization. */
export async function readInstalledDeviceEmployee(storage: FileStorageManager, deviceId: string) {
  if (getLocalSessionDeviceId() !== deviceId) return null;
  const installed = readInstalledEmployeeIdentity(storage.userDataPath);
  if (!installed) return null;
  const key = await readRemoteDeviceIdentity(storage.userDataPath);
  assertInstalledEmployeeOwner(installed, deviceId, key.fingerprint);
  const profiles = await storage.get<Array<{id: string; deletedAt?: unknown}>>('agents', 'list');
  if (!profiles || profiles.filter(profile => profile.id === installed.employeeId && !profile.deletedAt).length !== 1)
    return null;
  if (getLocalSessionDeviceId() !== deviceId ||
      JSON.stringify(readInstalledEmployeeIdentity(storage.userDataPath)) !== JSON.stringify(installed))
    throw Error('Original installed employee changed');
  return installed;
}
