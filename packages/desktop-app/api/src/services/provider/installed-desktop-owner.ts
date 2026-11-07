import { container } from 'tsyringe';
import type { FileStorageManager } from '../core/file-storage-manager';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { managedRuntimeRegistry } from '../core/managed-runtime-data';
import { listPackageReferences } from '../workspace/workspace-service';
import { SystemSettingsService } from '../system-settings-service';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { currentModelOwner } from './user-model-connections';
import { readCustomerGuestLocalOwner } from '../user/customer-guest-local-owner';

/** Owner-scoped device settings on an ordinary Desktop installation uses its existing enrolled
 * employee/key and fresh account. Routing IDs and UI audit hints grant nothing. */
export async function readInstalledDesktopOwner(
  storage: FileStorageManager, deviceId: string, employeeId: string
) {
  if (getLocalSessionDeviceId() !== deviceId || managedRuntimeRegistry.length ||
      process.env.AGLIT_LOCAL_GUEST === '1' || readCustomerGuestLocalOwner(storage.userDataPath) ||
      process.env.AGLIT_MANAGED_DEVICE === '1' || process.env.AGLIT_MANAGED_RUNTIME === '1' ||
      process.env.AGLIT_MANAGED_DEVICE_ID ||
      (await listPackageReferences(storage)).some(reference => reference.enabled !== false)) return null;
  await container.resolve(SystemSettingsService).admitLocalExecution();
  const installed = await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(deviceId);
  if (!installed || installed.employeeId !== employeeId) return null;
  const owner = await currentModelOwner(storage);
  if (!owner.ownerId || !owner.email || !owner.sessionId) return null;
  return Object.freeze({ profileRoot: storage.userDataPath, ...installed,
    ownerId: owner.ownerId, email: owner.email, sessionId: owner.sessionId });
}
