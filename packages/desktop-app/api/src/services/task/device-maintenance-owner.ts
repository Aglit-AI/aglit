import { container } from 'tsyringe';
import type { FileStorageManager } from '../core/file-storage-manager';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { DeviceMaintenanceOwner } from './default-device-tasks';

/** Maintenance belongs to this installation's persisted employee and original device key. */
export async function resolveDeviceMaintenanceOwner(
  storage: FileStorageManager,
  deviceId: string
): Promise<DeviceMaintenanceOwner> {
  if (getLocalSessionDeviceId() !== deviceId) throw new Error('Original maintenance device required');
  const employees = container.resolve(EmployeeManagementService);
  const scope = await employees.getInstalledEmployeeScope(deviceId);
  if (!scope) throw new Error('Installed maintenance employee unavailable');
  const employee = await employees.getInstalledEmployee();
  if (employee.id !== scope.employeeId || !employee.name?.trim())
    throw new Error('Installed maintenance profile changed');
  const current = await employees.getInstalledEmployeeScope(deviceId);
  if (JSON.stringify(current) !== JSON.stringify(scope) || getLocalSessionDeviceId() !== deviceId)
    throw new Error('Installed maintenance owner changed');
  return { deviceId, employeeId: employee.id, agentName: employee.name.trim() };
}
