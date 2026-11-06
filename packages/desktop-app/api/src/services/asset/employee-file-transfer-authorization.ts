import type { EmployeeFileTransferManifest } from '@aglit-ai/types/employee-task-delegation';
import type { EmployeeDeviceAssignment } from '@aglit-ai/types/device-registration';

/** Team membership is authenticated before this exact existing-session check. */
export function isEmployeeTransferSessionAuthorized(
  manifest: EmployeeFileTransferManifest,
  recipient: EmployeeDeviceAssignment | null | undefined,
  receivingDeviceId: string,
  config: { employeeId?: unknown; sessionId?: unknown; deviceId?: unknown }
): boolean {
  return Boolean(
    recipient &&
    recipient.employeeId === manifest.targetEmployeeId &&
    recipient.primaryLaptopDeviceId === receivingDeviceId &&
    config.employeeId === manifest.targetEmployeeId &&
    (config.sessionId === undefined || config.sessionId === manifest.targetSessionId) &&
    (config.deviceId === undefined || config.deviceId === receivingDeviceId)
  );
}
