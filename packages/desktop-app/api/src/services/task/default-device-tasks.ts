import type { Task } from '@aglit-ai/types';

export const DEVICE_MAINTENANCE_KEY_PREFIX = 'daily-device-maintenance:';

export type DeviceMaintenanceOwner = {
  deviceId: string;
  workspaceId: string;
  employeeId: string;
  agentName: string;
};

/** A code-owned identity, never a daily/hourly report policy or caller role claim. */
export function isDeviceMaintenanceTask(
  task: Pick<Task, 'source' | 'isSystemTask' | 'systemTaskKey'>
): boolean {
  return (
    task.source === 'system' &&
    task.isSystemTask === true &&
    typeof task.systemTaskKey === 'string' &&
    task.systemTaskKey.startsWith(DEVICE_MAINTENANCE_KEY_PREFIX) &&
    task.systemTaskKey.length > DEVICE_MAINTENANCE_KEY_PREFIX.length
  );
}
