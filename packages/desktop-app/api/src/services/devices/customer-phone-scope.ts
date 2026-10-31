import type { EmployeeDeviceAssignment, RegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import type { FileStorageManager } from '../core/file-storage-manager';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from '../user/customer-guest-local-owner';
import { extendAttachedDeviceAssignments } from './agent-device-settings';

/** Local enrollment is private OS authority. The partition below is only a storage
 * and inventory key; it neither creates nor authorizes a cloud workspace. */
export async function customerPhoneScope(storage: FileStorageManager, agentId: string) {
  const owner = readCustomerGuestLocalOwner();
  if (!owner) return null;
  const configuration = await storage.get('customer-local-guest-configuration-v1', 'agent');
  if (!matchesCustomerGuestLocalConfigurationReceipt(configuration, owner) || configuration.agentId !== agentId)
    throw Error('Original configured employee required');
  const binding = JSON.stringify([owner, configuration]);
  const primaryLaptopDeviceId = getLocalSessionDeviceId();
  const workspaceId = `native:${owner.installationId}:${owner.enrollmentRevision}`;
  const scope = { workspaceId, agentId, primaryLaptopDeviceId, assertCurrent: async () => {
    const currentOwner = readCustomerGuestLocalOwner();
    const current = await storage.get('customer-local-guest-configuration-v1', 'agent');
    if (JSON.stringify([currentOwner, current]) !== binding || getLocalSessionDeviceId() !== primaryLaptopDeviceId)
      throw Error('Original phone enrollment changed');
  } };
  const registry: RegisteredDeviceCatalog = { devices: [{ workspaceIds: [workspaceId], descriptor: {
    deviceId: primaryLaptopDeviceId, displayName: 'Computer', platform: process.platform === 'win32' ? 'win' : 'mac', kind: 'laptop',
    capabilities: ['screen_view', 'pointer_input', 'text_input'],
  } }], runtimeRegistrations: [{ deviceId: primaryLaptopDeviceId, availability: 'online',
    connection: { transport: 'desktop', hostDeviceId: primaryLaptopDeviceId } }] };
  const base: EmployeeDeviceAssignment[] = [{ employeeId: owner.installationId, agentId,
    primaryLaptopDeviceId, additionalDeviceIds: [] }];
  const loadAssignments = () => extendAttachedDeviceAssignments(storage, workspaceId, base, registry);
  const assignments = await loadAssignments();
  await scope.assertCurrent();
  return { scope, registry, assignments, loadAssignments };
}
