import { enrolledTeamForDevice, type EnrolledTeamEnv } from './enrolled-team';

export type VerifiedNotificationSource = {
  role: 'ic' | 'manager';
  employeeId: string;
  deviceId: string;
  teamIds: string[];
  companyId?: string;
  manager?: {  employeeId: string; deviceId: string };
};

/** Only call with device identity obtained from consolidated signature authentication. */
export async function resolveVerifiedNotificationSource(
  env: EnrolledTeamEnv,
  verifiedDeviceId: string | undefined,
  employeeId?: string
): Promise<VerifiedNotificationSource | undefined> {
  if (!verifiedDeviceId) return undefined;
  const enrolled = await enrolledTeamForDevice(env, verifiedDeviceId);
  if (!enrolled) return undefined;
  const actualEmployeeId = enrolled.employeeId(verifiedDeviceId);
  // A computer with no assigned agent is simply not a verified team source: callers
  // refuse cross-account delivery with their own 403. Only a named agent that does
  // not match the device is an error.
  if (!actualEmployeeId && !employeeId) return undefined;
  if (!actualEmployeeId || employeeId && actualEmployeeId !== employeeId) throw new Error('Notification agent is not assigned to the authenticated device');
  const { team } = enrolled;
  const isManager = team.managerDeviceId === verifiedDeviceId;
  const managerEmployeeId = team.managerDeviceId ? enrolled.employeeId(team.managerDeviceId) : undefined;
  return {
    role: isManager ? 'manager' : 'ic', employeeId: actualEmployeeId, deviceId: verifiedDeviceId,
    companyId: team.companyId, teamIds: [team.teamId],
    ...(!isManager && team.managerDeviceId && managerEmployeeId && enrolled.keys.has(team.managerDeviceId)
      ? { manager: {  deviceId: team.managerDeviceId, employeeId: managerEmployeeId } } : {}),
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
