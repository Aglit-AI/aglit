import { CHAT_ROUTE_PATH } from '@aglit-ai/types';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';

/** Only the original host's exact employee inventory may populate this menu. */
export function selectEmployeeDeviceInventory(
  value: unknown,
  scope: { employeeId: string; deviceId: string }
): RegisteredDeviceDescriptor[] {
  const result = value as {
    action?: string;
    success?: boolean;
    employees?: Array<{ employee_id?: string; device_id?: string; devices?: RegisteredDeviceDescriptor[] }>;
  } | undefined;
  if (result?.action !== 'list_devices' || result.success !== true || !Array.isArray(result.employees))
    throw Error('Device inventory is unavailable');
  const employees = result.employees.filter(employee => employee.employee_id === scope.employeeId);
  if (employees.length !== 1 || employees[0].device_id && employees[0].device_id !== scope.deviceId ||
      !Array.isArray(employees[0].devices))
    throw Error('Device inventory does not match this employee');
  return [...new Map(employees[0].devices.map(device => [device.deviceId, device])).values()];
}

/** A presentation link, using the normal authenticated employee route. Never opens fullscreen automatically. */
export function employeeDeviceViewHref(
  chatPath: string,
  scope: { employeeId: string; deviceId: string },
  registeredDeviceId: string
): string {
  const url = new URL(chatPath, 'https://device-view.invalid');
  url.pathname = CHAT_ROUTE_PATH;
  url.searchParams.set('employeeId', scope.employeeId);
  url.searchParams.delete('sessionId');
  if (registeredDeviceId !== scope.deviceId) url.searchParams.set('deviceId', registeredDeviceId);
  else url.searchParams.delete('deviceId');
  url.searchParams.delete('desktopFullscreen');
  return url.pathname + url.search;
}

/** A host row can only use its unique, authenticated employee inventory. */
export function selectEmployeeHostDeviceInventory(value: unknown, deviceId: string): RegisteredDeviceDescriptor[] | undefined {
  const result = value as {success?:unknown;action?:unknown;employees?:Array<{
    employee_id?:unknown;device_id?:unknown;devices?:RegisteredDeviceDescriptor[];
  }>} | undefined;
  if (result?.success !== true || result.action !== 'list_devices' || !Array.isArray(result.employees))
    return undefined;
  const matches=result.employees.filter(employee => employee.device_id === deviceId);
  if(matches.length!==1 || typeof matches[0].employee_id!=='string' || !Array.isArray(matches[0].devices))
    return undefined;
  return [...new Map(matches[0].devices.map(device => [device.deviceId,device])).values()];
}
