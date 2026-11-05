import type { EmployeeDeviceAssignment, RegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import type { FileStorageManager } from '../core/file-storage-manager';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from '../user/customer-guest-local-owner';
import { extendAttachedDeviceAssignments } from './agent-device-settings';
import { readComputerUseHistoryOwner } from '../provider/computer-use-history-owner';
import { listPackageReferences } from '../workspace/workspace-service';

/** Local enrollment is private OS authority. The partition below is only a storage
 * and inventory key; it neither creates nor authorizes a cloud workspace. */
export async function customerPhoneScope(storage: FileStorageManager, agentId: string) {
  const owner = readCustomerGuestLocalOwner();
  const primaryLaptopDeviceId = getLocalSessionDeviceId();
  // Reuse the native personal owner already verified by the private tunnel's
  // settings/history boundary. Never infer ownership from an agent or device ID.
  const personal = !owner && !(await listPackageReferences(storage)).some(reference => reference.enabled !== false)
    ? await readComputerUseHistoryOwner(storage.userDataPath, primaryLaptopDeviceId, agentId) : null;
  if (!owner && !personal) return null;
  const configuration = owner ? await storage.get('customer-local-guest-configuration-v1', 'agent') : null;
  if (owner && (!matchesCustomerGuestLocalConfigurationReceipt(configuration, owner) || configuration.agentId !== agentId))
    throw Error('Original configured employee required');
  const binding = JSON.stringify([owner, configuration, personal]);
  const workspaceId = owner ? `native:${owner.installationId}:${owner.enrollmentRevision}` :
    `native-personal:${personal!.ownerId}:${primaryLaptopDeviceId}`;
  const scope = { workspaceId, agentId, primaryLaptopDeviceId, assertCurrent: async () => {
    const currentOwner = readCustomerGuestLocalOwner();
    const current = owner ? await storage.get('customer-local-guest-configuration-v1', 'agent') : null;
    const currentPersonal = personal ? await readComputerUseHistoryOwner(storage.userDataPath, primaryLaptopDeviceId, agentId) : null;
    if (personal && (await listPackageReferences(storage)).some(reference => reference.enabled !== false))
      throw Error('Personal device ownership changed');
    if (JSON.stringify([currentOwner, current, currentPersonal]) !== binding || getLocalSessionDeviceId() !== primaryLaptopDeviceId)
      throw Error('Original phone enrollment changed');
  } };
  const registry: RegisteredDeviceCatalog = { devices: [{ workspaceIds: [workspaceId], descriptor: {
    deviceId: primaryLaptopDeviceId, displayName: 'Computer', platform: process.platform === 'win32' ? 'win' : 'mac', kind: 'laptop',
    capabilities: ['screen_view', 'pointer_input', 'text_input'],
  } }], runtimeRegistrations: [{ deviceId: primaryLaptopDeviceId, availability: 'online',
    connection: { transport: 'desktop', hostDeviceId: primaryLaptopDeviceId } }] };
  const base: EmployeeDeviceAssignment[] = [{ employeeId: owner?.installationId ?? personal!.agentId, agentId,
    primaryLaptopDeviceId, additionalDeviceIds: [] }];
  const loadAssignments = () => extendAttachedDeviceAssignments(storage, workspaceId, base, registry);
  const assignments = await loadAssignments();
  await scope.assertCurrent();
  return { scope, registry, assignments, loadAssignments, personalOwner: personal };
}
