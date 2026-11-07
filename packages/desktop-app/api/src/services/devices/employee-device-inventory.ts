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
  if (employeeId && owners.length !== 1) throw Error('Employee is not in the authenticated roster.');
  const employees: InventoryEntry[] = [];
  const unavailable = [...roster.unavailable];
  for (let index=0; index<owners.length; index+=4) {
    await Promise.all(owners.slice(index,index+4).map(async owner => {
      try {
        let value: unknown;
        if (owner.local) value = await employeeDeviceSettings({action:'list_devices'},context);
        else {
          const timeout = AbortSignal.timeout(12000);
          const abortSignal = context.abortSignal ? AbortSignal.any([context.abortSignal,timeout]) : timeout;
          const result = await executePrivateEmployeeTool(storage,owner,'p1_employee',
            {action:'list_devices',employee_id:owner.employeeId},{...context,abortSignal});
          if (result.isError) throw Error('Private employee device inventory unavailable');
          value = result._meta?.result ?? result.structuredContent;
        }
        employees.push(matchPrivateEmployeeDevices(value,owner));
      } catch (error) {
        context.abortSignal?.throwIfAborted();
        unavailable.push({device_id:owner.deviceId,employee_id:owner.employeeId,employee_name:null,
          availability:'unavailable',advisory:'Saved device inventory is unavailable'});
      }
    }));
  }
  return {success:true,action:'list_devices',employees,partial:unavailable.length>0,unavailable_devices:unavailable};
}
