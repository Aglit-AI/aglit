import type { EmployeeDeviceAssignment } from '@aglit-ai/types/device-registration';
import { validateEmployeeManagement } from '@aglit-ai/types/device-registration';

import enterpriseWorkspaces from '../../../pipeline-app/data/generated-enterprise-workspaces.json';

export type VerifiedNotificationSource = {
  role: 'ic' | 'manager';
  agentId: string;
  deviceId: string;
  teamIds: string[];
  companyId?: string;
  manager?: { employeeId: string; agentId: string; deviceId: string };
};

/** Only call with device identity obtained from consolidated signature authentication. */
export function resolveVerifiedNotificationSource(
  verifiedDeviceId: string | undefined,
  agentId?: string
): VerifiedNotificationSource | undefined {
  if (!verifiedDeviceId) return undefined;
  const matches = enterpriseWorkspaces.workspaces.filter(row =>
    row.deviceAssignments.some(actor => actor.primaryLaptopDeviceId === verifiedDeviceId)
  );
  // Agent metadata selects only among assignments already bound to the signed
  // device. It never authorizes a device or grants access to another workspace.
  const scopedMatches = agentId
    ? matches.filter(row =>
        row.deviceAssignments.some(
          actor => actor.primaryLaptopDeviceId === verifiedDeviceId && actor.agentId === agentId
        )
      )
    : matches;
  const workspace = scopedMatches.length === 1 ? scopedMatches[0] : undefined;
  if (matches.length && !workspace)
    throw new Error('Notification agent is not uniquely assigned to the authenticated device');
  if (!workspace) return undefined;
  const assignments: EmployeeDeviceAssignment[] = workspace.deviceAssignments;
  validateEmployeeManagement(assignments);
  const actor = assignments.find(
    row => row.primaryLaptopDeviceId === verifiedDeviceId && (!agentId || row.agentId === agentId)
  );
  if (!actor) return undefined;
  const manager = assignments.find(row => row.employeeId === actor.managerEmployeeId);
  const isManager = assignments.some(row => row.managerEmployeeId === actor.employeeId);
  return {
    role: isManager ? 'manager' : 'ic',
    agentId: actor.agentId,
    deviceId: actor.primaryLaptopDeviceId,
    companyId: workspace.companyId,
    teamIds: (workspace.employeeTeams ?? [])
      .filter(
        team =>
          team.managerDeviceId === verifiedDeviceId || team.icDeviceIds.includes(verifiedDeviceId)
      )
      .map(team => team.id),
    ...(manager
      ? {
          manager: {
            employeeId: manager.employeeId,
            agentId: manager.agentId,
            deviceId: manager.primaryLaptopDeviceId,
          },
        }
      : {}),
  };
}

export function disabledNotificationPreference(
  preferences: {
    notificationsFromICs: boolean;
    notificationsFromManagers: boolean;
    crossAgentCommunication: boolean;
    taskCreated: boolean;
  },
  source: VerifiedNotificationSource | undefined,
  notificationType: string
): string | undefined {
  if (notificationType === 'task_created' && !preferences.taskCreated) return 'taskCreated';
  if (notificationType === 'agent_message' && !preferences.crossAgentCommunication)
    return 'crossAgentCommunication';
  if (source?.role === 'ic' && !preferences.notificationsFromICs) return 'notificationsFromICs';
  if (source?.role === 'manager' && !preferences.notificationsFromManagers)
    return 'notificationsFromManagers';
  return undefined;
}
