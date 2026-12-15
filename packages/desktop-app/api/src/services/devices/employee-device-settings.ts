import { hostInventory } from '../computers/host-inventory';
import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { customerPhoneScope } from './customer-phone-scope';
import { SystemSettingsService } from '../system-settings-service';
import { attachAgentDevice, detachAgentDevice, getAgentDeviceSettings, getAgentAssignedDevices, registerAgentDevice, setAgentDeviceDescription } from './agent-device-settings';

import { listDeviceInterfaces } from './app-device-surfaces';

/** The authenticated original employee runtime owns discovery and attachments.
 * These actions neither enroll a host nor grant USB/tunnel/account authority. */
export async function employeeDeviceSettings(args: Record<string, unknown>, context?: Pick<ToolExecutionContext, 'employeeId' | 'employeeTaskDelegation'> & Partial<Pick<ToolExecutionContext, 'id'>>) {
  if (!context?.employeeId || context.employeeTaskDelegation)
    throw Error('Original local employee session required');
  const storage = container.resolve<FileStorageManager>('StorageManager');
  await container.resolve(SystemSettingsService).admitLocalExecution();
  const local = await customerPhoneScope(storage, context.employeeId);
  if (!local) throw Error('Original native device owner required');
  await local.scope.assertCurrent();
  if (args.action === 'list_devices')
    return {success:true, action:args.action, employees:[{
      employee_id:local.scope.employeeId, device_id:local.scope.primaryLaptopDeviceId,
      ...await hostInventory(local.scope.primaryLaptopDeviceId),
      devices:getAgentAssignedDevices(local.scope,local.assignments,local.registry),
    }]};
  if (args.action === 'list_device_interfaces')
    return {success:true, action:args.action, interfaces:await listDeviceInterfaces(local.scope)};
  if (args.action === 'set_device_description') {
    const deviceId = args.device_id as string;
    const description = await setAgentDeviceDescription(storage, local.scope, local.loadAssignments,
      local.registry, deviceId, args.description as string);
    return { success: true, action: args.action, device_id: deviceId, description };
  }
  const inventory = args.action === 'register_device'
    ? await registerAgentDevice(storage, local.scope, local.loadAssignments, args, local.registry)
    : args.action === 'discover_devices'
    ? await getAgentDeviceSettings(storage, local.scope, local.assignments, local.registry)
    : args.action === 'attach_device'
      ? await attachAgentDevice(storage, local.scope, local.loadAssignments,
        { device_id: args.device_id }, local.registry)
      : args.action === 'detach_device'
        ? await detachAgentDevice(storage, local.scope, local.loadAssignments,
          args.device_id as string, local.registry)
        : (() => { throw Error('Unknown device action'); })();
  return { success: true, action: args.action, inventory: args.action === 'discover_devices'
    ? { ...inventory, ...await hostInventory(local.scope.primaryLaptopDeviceId), hostDeviceId: local.scope.primaryLaptopDeviceId } : inventory };
}
