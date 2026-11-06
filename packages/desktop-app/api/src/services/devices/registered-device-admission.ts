import { container } from 'tsyringe';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { FileStorageManager } from '../core/file-storage-manager';
import { managedRuntimeCatalog } from '../core/managed-runtime-data';
import { getManagedWorkspaceDeviceAssignments } from '../workspace/workspace-service';
import { customerPhoneScope } from './customer-phone-scope';
import { resolveKeyBoundEmployeeScope } from './employee-device-scope';
import { resolveAssignedDeviceConnection, resolveEmployeeDeviceInventory } from './registered-device-service';

/** IDs locate registrations; only current OS enrollment and assignment admit
 * native routing. Public serials and caller-supplied hosts never grant access. */
export async function admitRegisteredDevice(employeeId: string, selector: { deviceId: string } | { androidSerial: string },
  capability: RegisteredDeviceDescriptor['capabilities'][number]) {
  if (!employeeId) throw Error('Scoped employee required for native device control');
  const storage = container.resolve(FileStorageManager), host = getLocalSessionDeviceId();
  const local = await customerPhoneScope(storage, employeeId);
  const employee = local?.scope ?? await resolveKeyBoundEmployeeScope(storage, host);
  if (!employee || employee.employeeId !== employeeId) throw Error('Original enrolled employee required for native device control');
  const scope = { workspaceId: employee.workspaceId, employeeId, primaryLaptopDeviceId: host };
  const assignments = local?.assignments ?? await getManagedWorkspaceDeviceAssignments(storage, employee.workspaceId);
  const registry = local?.registry ?? managedRuntimeCatalog;
  const inventory = resolveEmployeeDeviceInventory(registry, assignments, scope);
  const matches = inventory.devices.filter(device => {
    if ('deviceId' in selector) return device.deviceId === selector.deviceId;
    const connection = registry.runtimeRegistrations.find(row => row.deviceId === device.deviceId)?.connection;
    return connection?.transport === 'adb' && connection.serial === selector.androidSerial;
  });
  if (matches.length !== 1) throw Error('Select one assigned registered native device');
  const device = matches[0];
  const connection = resolveAssignedDeviceConnection(registry, assignments, scope, device.deviceId, capability, host);
  if (connection.transport === 'desktop') throw Error('Registered native device required');
  await local?.scope.assertCurrent();
  return { device, connection };
}
