import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { customerPhoneScope } from './customer-phone-scope';
import { resolveKeyBoundEmployeeScope } from './employee-device-scope';
import { getManagedWorkspaceDeviceAssignments } from '../workspace/workspace-service';
import { SystemSettingsService } from '../system-settings-service';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { attachAgentDevice, detachAgentDevice, getAgentDeviceSettings, getAgentAssignedDevices, registerAgentDevice } from './agent-device-settings';

import { listDeviceInterfaces } from './app-device-surfaces';

/** The authenticated original employee runtime owns discovery and attachments.
 * These actions neither enroll a host nor grant USB/tunnel/account authority. */
export async function employeeDeviceSettings(args: Record<string, unknown>, context?: ToolExecutionContext) {
  if (!context?.employeeId || context.employeeTaskDelegation)
    throw Error('Original local employee session required');
  const storage = container.resolve<FileStorageManager>('StorageManager');
  const personal = await customerPhoneScope(storage, context.employeeId);
  const local = personal ?? await (async () => {
    // Retain the same native, key-bound company-employee admission as the
    // existing transport. A personal profile is not required for a team laptop.
    const settings = container.resolve(SystemSettingsService);
    await settings.admitLocalExecution();
    const deviceId = getLocalSessionDeviceId();
    const employee = await resolveKeyBoundEmployeeScope(storage, deviceId);
    if (!employee || employee.employeeId !== context.employeeId)
      throw Error('Original native device owner required');
    const binding = JSON.stringify(employee);
    const scope = { ...employee, primaryLaptopDeviceId: deviceId, assertCurrent: async () => {
      await settings.admitLocalExecution();
      if (getLocalSessionDeviceId() !== deviceId ||
          JSON.stringify(await resolveKeyBoundEmployeeScope(storage, deviceId)) !== binding)
        throw Error('Original employee device ownership changed');
    } };
    const loadAssignments = () => getManagedWorkspaceDeviceAssignments(storage, scope.workspaceId);
    return { scope, loadAssignments, assignments: await loadAssignments(), registry: undefined };
  })();
  await local.scope.assertCurrent();
  if (args.action === 'list_devices')
    return {success:true, action:args.action, employees:[{
      employee_id:local.scope.employeeId, device_id:local.scope.primaryLaptopDeviceId,
      devices:getAgentAssignedDevices(local.scope,local.assignments,local.registry),
    }]};
  if (args.action === 'list_device_interfaces')
    return {success:true, action:args.action, interfaces:await listDeviceInterfaces(local.scope)};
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
  return { success: true, action: args.action, inventory };
}
