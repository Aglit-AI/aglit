import { container } from 'tsyringe';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { readInstalledDesktopOwner } from '../provider/installed-desktop-owner';
import type { EmployeeDeviceAssignment, RegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import type { FileStorageManager } from '../core/file-storage-manager';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from '../user/customer-guest-local-owner';
import { extendAttachedDeviceAssignments, migrateOwnedDeviceAttachments } from './agent-device-settings';
import { readComputerUseHistoryOwner } from '../provider/computer-use-history-owner';
import { getRegisteredComputerDisplayName } from '../remote/registered-device-info';

/** Local enrollment is private OS authority. The partition below is only a storage
 * and inventory key; it neither creates nor authorizes a cloud workspace. */
export async function customerPhoneScope(storage: FileStorageManager, employeeId: string) {
  const owner = readCustomerGuestLocalOwner();
  const primaryLaptopDeviceId = getLocalSessionDeviceId();
  // Reuse the native personal owner already verified by the private tunnel's
  // settings/history boundary. Never infer ownership from an agent or device ID.
  // Ordinary Desktop uses its original installed employee/key plus fresh OAuth;
  // specialized Computer Use keeps its existing mounted owner capability.
  // This catalogue is private local storage, never a new cloud workspace.
  const readPersonal = async () => await readComputerUseHistoryOwner(storage.userDataPath, primaryLaptopDeviceId, employeeId) ??
    await readInstalledDesktopOwner(storage, primaryLaptopDeviceId, employeeId);
  const personal = !owner ? await readPersonal() : null;
  if (!owner && !personal) return null;
  const configuration = owner ? await storage.get('customer-local-guest-configuration-v1', 'agent') : null;
  if (owner && (!matchesCustomerGuestLocalConfigurationReceipt(configuration, owner) || configuration.employeeId !== employeeId))
    throw Error('Original configured employee required');
  const binding = JSON.stringify([owner, configuration, personal]);
  const workspaceId = owner ? `native:${owner.installationId}:${owner.enrollmentRevision}` :
    `native-personal:${personal!.ownerId}:${primaryLaptopDeviceId}`;
  const scope = { workspaceId, employeeId, primaryLaptopDeviceId, assertCurrent: async () => {
    const currentOwner = readCustomerGuestLocalOwner();
    const current = owner ? await storage.get('customer-local-guest-configuration-v1', 'agent') : null;
    const currentPersonal = personal ? await readPersonal() : null;
    if (JSON.stringify([currentOwner, current, currentPersonal]) !== binding || getLocalSessionDeviceId() !== primaryLaptopDeviceId)
      throw Error('Original phone enrollment changed');
  } };
  const installedEmployee = personal ? await container.resolve(EmployeeManagementService).getInstalledEmployee() : null;
  if (installedEmployee && installedEmployee.id !== employeeId) throw Error('Original installed employee name required');
  const registry: RegisteredDeviceCatalog = { devices: [{ workspaceIds: [workspaceId], descriptor: {
    deviceId: primaryLaptopDeviceId, displayName: installedEmployee?.name || await getRegisteredComputerDisplayName(),
    platform: process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux', kind: 'laptop',
    capabilities: ['screen_view', 'pointer_input', 'text_input'],
  } }], runtimeRegistrations: [{ deviceId: primaryLaptopDeviceId, availability: 'online',
    connection: { transport: 'desktop', hostDeviceId: primaryLaptopDeviceId } }] };
  const base: EmployeeDeviceAssignment[] = [{  employeeId,
    primaryLaptopDeviceId, additionalDeviceIds: [] }];
  const loadAssignments = () => extendAttachedDeviceAssignments(storage, workspaceId, base, registry);
  await migrateOwnedDeviceAttachments(storage, scope);
  const assignments = await loadAssignments();
  await scope.assertCurrent();
  return { scope, registry, assignments, loadAssignments, personalOwner: personal };
}
