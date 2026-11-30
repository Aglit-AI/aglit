import { container } from 'tsyringe';
import { isDeviceDirectoryInventory, type DeviceDirectoryEntry } from '@aglit-ai/types/device-registration';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { employeeDeviceSettings } from './employee-device-settings';

/** Read the same admitted saved inventory as p1_employee; never probe or control devices. */
export async function readDeviceDirectoryInventory(deviceId: string): Promise<DeviceDirectoryEntry[]> {
  const employee = await container.resolve(EmployeeManagementService).getInstalledEmployee();
  const result = await employeeDeviceSettings({action:'list_devices'}, {employeeId:employee.id});
  const employees = result.employees;
  if (employees?.length !== 1 ||
      employees[0].employee_id !== employee.id || employees[0].device_id !== deviceId)
    throw Error('Original employee inventory unavailable');
  const labels = employees[0].devices.filter(device => device.deviceId !== deviceId)
    .map(device => ({deviceId:device.deviceId, displayName:device.displayName, platform:device.platform ?? 'other'}))
    .sort((left,right) => left.deviceId.localeCompare(right.deviceId));
  if (!isDeviceDirectoryInventory(labels)) throw Error('Invalid saved device labels');
  return labels;
}
