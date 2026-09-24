import type { EmployeeFileTransferManifest } from '@aglit-ai/types/employee-task-delegation';
import type { EmployeeDeviceAssignment } from '@aglit-ai/types/device-registration';

/** Team membership is authenticated before this exact existing-session check. */
export function isEmployeeTransferSessionAuthorized(
  manifest: EmployeeFileTransferManifest,
  recipient: EmployeeDeviceAssignment | null | undefined,
  receivingDeviceId: string,
  config: { agentId?: unknown; workspaceId?: unknown; sessionId?: unknown; deviceId?: unknown }
): boolean {
  return Boolean(
    recipient &&
    recipient.agentId === manifest.targetAgentId &&
    recipient.primaryLaptopDeviceId === receivingDeviceId &&
    config.agentId === manifest.targetAgentId &&
    config.workspaceId === manifest.delegation.workspaceId &&
    (config.sessionId === undefined || config.sessionId === manifest.targetSessionId) &&
    (config.deviceId === undefined || config.deviceId === receivingDeviceId)
  );
}
