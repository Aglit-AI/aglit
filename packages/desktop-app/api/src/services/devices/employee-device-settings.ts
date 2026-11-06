import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { customerPhoneScope } from './customer-phone-scope';
import { attachAgentDevice, detachAgentDevice, getAgentDeviceSettings } from './agent-device-settings';

/** The authenticated original employee runtime owns discovery and attachments.
 * These actions neither enroll a host nor grant USB/tunnel/account authority. */
export async function employeeDeviceSettings(args: Record<string, unknown>, context?: ToolExecutionContext) {
  if (!context?.agentId || context.employeeTaskDelegation)
    throw Error('Original local employee session required');
  const storage = container.resolve<FileStorageManager>('StorageManager');
  const local = await customerPhoneScope(storage, context.agentId);
  if (!local) throw Error('Original native device owner required');
  await local.scope.assertCurrent();
  const inventory = args.action === 'discover_devices'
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
