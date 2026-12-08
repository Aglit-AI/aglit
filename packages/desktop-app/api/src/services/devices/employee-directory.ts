import { hasEmployeeTaskHost } from '@aglit-ai/types/employee-task-delegation';
import { container } from 'tsyringe';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import type { EmployeeDeviceAssignment } from '@aglit-ai/types/device-registration';
import { readLocalEmployeeCapacity } from './employee-capacity';
import { privateEmployeeRoster, privateEmployeeRosterFor, executePrivateEmployeeTool, type PrivateEmployee } from './private-employee-tools';
import { customerPhoneScope } from './customer-phone-scope';
import { resolveEmployeeDeviceInventory } from './registered-device-service';

type Assignment = EmployeeDeviceAssignment;
type Host = Assignment & {primaryLaptopDeviceId:string};
/** Legacy metadata lookup; it is not a private-channel authorization decision. */
export function resolveEmployeeActor(assignments: Assignment[], employeeId: string, sourceDeviceId: string): Host | undefined {
  const hosts = assignments.filter(hasEmployeeTaskHost);
  const exact = hosts.filter(e => e.employeeId === employeeId && e.primaryLaptopDeviceId === sourceDeviceId);
  if (exact.length === 1) return exact[0];
  if (assignments.filter(e => e.employeeId === employeeId).length !== 1) return undefined;
  return hosts.find(e => e.primaryLaptopDeviceId === sourceDeviceId);
}
// A load read is advisory. Without its own deadline it inherits the private
// channel's 5-minute lifetime, so one overloaded teammate computer would hold
// every roster with capacity (and the chat that asked) for minutes.
const CAPACITY_READ_TIMEOUT_MS = 10_000;
async function capacity(storage: FileStorageManager, owner: PrivateEmployee, context: ToolExecutionContext) {
  if (owner.local) return readLocalEmployeeCapacity(owner.employeeId);
  const deadline = AbortSignal.timeout(CAPACITY_READ_TIMEOUT_MS);
  const result = await executePrivateEmployeeTool(storage,owner,'p1_employee',
    {action:'computer_load',employee_id:owner.employeeId},
    {...context, abortSignal: context.abortSignal ? AbortSignal.any([context.abortSignal, deadline]) : deadline});
  if (result.isError) throw Error('Private employee capacity unavailable');
  const data = result._meta?.result ?? result.structuredContent;
  if (!data?.capacity) throw Error('Private employee capacity response unavailable');
  return data.capacity;
}
export async function listManagedEmployees(context?: ToolExecutionContext, includeCapacity = false): Promise<Record<string,unknown>> {
  if (!context?.employeeId) throw Error('Original employee session required');
  const storage = container.resolve(FileStorageManager);
  const roster = await privateEmployeeRoster(storage,context);
  let devices: ReturnType<typeof resolveEmployeeDeviceInventory>['devices'] = [];
  try {
    const phone = await customerPhoneScope(storage,context.employeeId);
    if (phone) devices = resolveEmployeeDeviceInventory(phone.registry,phone.assignments,phone.scope).devices;
  } catch (error) {
    roster.unavailable.push({device_id:getLocalSessionDeviceId(),employee_id:context.employeeId,
      employee_name:null,availability:'unavailable',advisory:error instanceof Error
        ? error.message.slice(0,500) : 'Local peripheral inventory unavailable'});
  }
  const entries = await Promise.all(roster.employees.map(async owner => ({
    employee_id:owner.employeeId,device_id:owner.deviceId,name:owner.name,
    registered_devices:owner.local ? devices : [],
    ...(includeCapacity ? {capacity:await capacity(storage,owner,context).catch(() => ({
      status:'unavailable',observed_at:new Date().toISOString(),advisory:'Private employee capacity unavailable; workload is unknown',
    }))} : {}),
  })));
  return {success:true,action:'list',self:entries.find(e=>e.employee_id===context.employeeId)??null,
    employees:[],teammates:entries.filter(e=>e.employee_id!==context.employeeId),
    partial:roster.unavailable.length>0,unavailable_devices:roster.unavailable};
}
export async function getManagedEmployeeComputerLoad(employeeId: string, context?: ToolExecutionContext): Promise<Record<string,unknown>> {
  if (!context?.employeeId) throw Error('Original employee session required');
  if (employeeId === context.employeeId) return {success:true,action:'computer_load',
    employee:{employee_id:employeeId,name:employeeId,device_id:getLocalSessionDeviceId()},
    capacity:await readLocalEmployeeCapacity(employeeId)};
  const storage = container.resolve(FileStorageManager);
  const roster = await privateEmployeeRosterFor(storage,context,employeeId);
  const matches=roster.employees.filter(e=>e.employeeId===employeeId);
  if(matches.length!==1)throw Error('Private employee unavailable');
  return {success:true,action:'computer_load',employee:{employee_id:employeeId,name:matches[0].name,device_id:matches[0].deviceId},
    capacity:await capacity(storage,matches[0],context)};
}
