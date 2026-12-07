import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { employeeDeviceSettings } from './employee-device-settings';
import { privateEmployeeRoster, executePrivateEmployeeTool, type PrivateEmployee } from './private-employee-tools';

type InventoryEntry = {
  employee_id: string; device_id: string; name?: string; devices: unknown[];
};

export function matchPrivateEmployeeDevices(value: unknown, owner: PrivateEmployee): InventoryEntry {
  const data = value as {success?: unknown; action?: unknown; employees?: InventoryEntry[]} | undefined;
  if (data?.success !== true || data.action !== 'list_devices' || !Array.isArray(data.employees) ||
      data.employees.length !== 1) throw Error('Private employee device inventory unavailable');
  const entry = data.employees[0];
  if (entry.employee_id !== owner.employeeId || entry.device_id !== owner.deviceId ||
      !Array.isArray(entry.devices) || entry.devices.length > 160)
    throw Error('Private device inventory does not match its original employee');
  return {...entry,name:owner.name};
}

const READ_CONCURRENCY = 6;
const READ_TIMEOUT_MS = 8_000;
const UNAVAILABLE_READ_TIMEOUT_MS = 2_000;
const UNAVAILABLE_MEMORY_MS = 60_000;
const unavailableUntil = new Map<string, number>();

/** One authenticated employee request reads the roster's saved peripheral assignments.
 * Peer reads reuse the enrolled, signed private channel. No browser pairing,
 * cloud registry mirror, USB discovery or native device control is added.
 */
export async function listEmployeeDevices(context?: ToolExecutionContext, employeeId?: string) {
  if (!context?.employeeId) throw Error('Original employee session required');
  if (employeeId === context.employeeId)
    return employeeDeviceSettings({action:'list_devices'},context);
  const storage = container.resolve(FileStorageManager);
  const roster = await privateEmployeeRoster(storage,context);
  const owners = employeeId ? roster.employees.filter(owner => owner.employeeId === employeeId) : roster.employees;
  if (employeeId && owners.length !== 1) {
    if (owners.length === 0 && roster.unavailable.length)
      throw Error('Some team computers did not answer, so Aglit cannot confirm this employee. Refresh the employee list and try again once the destination is available.');
    if (owners.length > 1)
      throw Error('More than one roster entry matches this employee. Run the device lookup without an employee filter and verify the intended assignment.');
    throw Error('This employee is not in the signed-in team’s roster. Refresh the employee list and use the employee ID, not a device ID.');
  }
  const employees: InventoryEntry[] = [];
  const unavailable = [...roster.unavailable];
  // A rolling pool, not batches: one unreachable computer must not hold the
  // next batch. A computer that just failed gets a short bound for a minute.
  let next = 0;
  const readOwner = async (owner: PrivateEmployee) => {
    try {
      let value: unknown;
      if (owner.local) value = await employeeDeviceSettings({action:'list_devices'},context);
      else {
        const recentlyUnavailable = (unavailableUntil.get(owner.deviceId) ?? 0) > Date.now();
        const timeout = AbortSignal.timeout(recentlyUnavailable ? UNAVAILABLE_READ_TIMEOUT_MS : READ_TIMEOUT_MS);
        const abortSignal = context.abortSignal ? AbortSignal.any([context.abortSignal,timeout]) : timeout;
        const result = await executePrivateEmployeeTool(storage,owner,'p1_employee',
          {action:'list_devices',employee_id:owner.employeeId},{...context,abortSignal});
        if (result.isError) throw Error('Private employee device inventory unavailable');
        value = result._meta?.result ?? result.structuredContent;
      }
      employees.push(matchPrivateEmployeeDevices(value,owner));
      unavailableUntil.delete(owner.deviceId);
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      if (!owner.local) unavailableUntil.set(owner.deviceId, Date.now() + UNAVAILABLE_MEMORY_MS);
      unavailable.push({device_id:owner.deviceId,employee_id:owner.employeeId,employee_name:null,
        availability:'unavailable',advisory:'Saved device inventory is unavailable'});
    }
  };
  await Promise.all(Array.from({length:Math.min(READ_CONCURRENCY,owners.length)}, async () => {
    while (next < owners.length) await readOwner(owners[next++]);
  }));
  return {success:true,action:'list_devices',employees,partial:unavailable.length>0,unavailable_devices:unavailable};
}
