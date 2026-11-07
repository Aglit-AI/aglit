import { container } from 'tsyringe';
import { readInstalledEmployeeIdentity } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { SystemSettingsService } from '../system-settings-service';
import { EmployeeManagementService } from '../agent/employee-management-service';

/** Shared by native CLI and the employee tool; /team/setup rechecks account ownership. */
export async function createAccountTeam(storage: FileStorageManager, settings: SystemSettingsService,
  input: { name: string; teamId?: string; requestId: string },
  request: (body: Record<string, unknown>) => Promise<unknown>) {
  const config = await settings.getSettings();
  if (!config.remoteAccessDeviceId || !config.enableAnywhereAccess)
    throw Error('Enable Anywhere Access on the managing computer first.');
  const installed = await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(config.remoteAccessDeviceId);
  const identity = readInstalledEmployeeIdentity(storage.userDataPath);
  if (!installed || !identity || installed.employeeId !== identity.employeeId ||
      installed.deviceId !== identity.deviceId || installed.deviceIdentityFingerprint !== identity.deviceIdentityFingerprint)
    throw Error('The managing computer requires its original installed employee.');
  return request({ teamName: input.name.trim(), managerEmployeeId: installed.employeeId,
    managerDeviceId: installed.deviceId, deviceIds: [installed.deviceId],
    requestId: input.requestId, ...(input.teamId ? { teamId: input.teamId } : {}) });
}
