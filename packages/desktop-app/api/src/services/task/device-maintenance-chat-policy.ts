import type { Task } from '@aglit-ai/types';
import { isDeviceMaintenanceTask, type DeviceMaintenanceOwner } from './default-device-tasks';

/** Validate each argument source before normalization can hide a conflicting override. */
export function assertMaintenanceChatArguments(
  task: Task,
  owner: DeviceMaintenanceOwner,
  contextSessionId: string,
  args: Record<string, unknown>
): string {
  const canonical = task.chatSessionId;
  if (
    !isDeviceMaintenanceTask(task) ||
    task.systemTaskKey !== `daily-device-maintenance:${owner.deviceId}` ||
    task.workspaceId !== owner.workspaceId ||
    task.sequence?.tool?.config?.employeeId !== owner.employeeId ||
    typeof canonical !== 'string' ||
    !canonical.trim() ||
    canonical === 'hidden' ||
    contextSessionId !== canonical
  ) {
    throw new Error('Maintenance dispatch does not own its canonical chat');
  }
  for (const field of ['createSessionId', 'create_session_id', 'sessionId', 'session_id']) {
    if (Object.hasOwn(args, field) && args[field] !== canonical) {
      throw new Error('Maintenance dispatch target conflicts with its canonical chat');
    }
  }
  for (const field of ['employeeId', 'employee_id']) {
    if (Object.hasOwn(args, field) && args[field] !== owner.employeeId) {
      throw new Error('Maintenance dispatch agent conflicts with its enrolled owner');
    }
  }
  if (Object.hasOwn(args, 'action') && args.action !== 'send_message') {
    throw new Error('Maintenance dispatch must send to its original chat');
  }
  return canonical;
}
