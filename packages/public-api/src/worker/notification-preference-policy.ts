import { enrolledTeamForDevice, type EnrolledTeamEnv } from './enrolled-team';

export type VerifiedNotificationSource = {
  role: 'ic' | 'manager';
  agentId: string;
  deviceId: string;
  teamIds: string[];
  companyId?: string;
  manager?: { employeeId: string; agentId: string; deviceId: string };
};

/** Only call with device identity obtained from consolidated signature authentication. */
export async function resolveVerifiedNotificationSource(
  env: EnrolledTeamEnv,
  verifiedDeviceId: string | undefined,
  agentId?: string
): Promise<VerifiedNotificationSource | undefined> {
  if (!verifiedDeviceId) return undefined;
  const enrolled = await enrolledTeamForDevice(env, verifiedDeviceId);
  if (!enrolled) return undefined;
  const actualAgentId = enrolled.agentId(verifiedDeviceId);
  if (!actualAgentId || agentId && actualAgentId !== agentId) throw new Error('Notification agent is not assigned to the authenticated device');
  const { team } = enrolled;
  const isManager = team.managerDeviceId === verifiedDeviceId;
  const managerAgentId = team.managerDeviceId ? enrolled.agentId(team.managerDeviceId) : undefined;
  return {
    role: isManager ? 'manager' : 'ic', agentId: actualAgentId, deviceId: verifiedDeviceId,
    companyId: team.companyId, teamIds: [team.teamId],
    ...(!isManager && team.managerDeviceId && managerAgentId && enrolled.keys.has(team.managerDeviceId)
      ? { manager: { employeeId: team.managerDeviceId, deviceId: team.managerDeviceId, agentId: managerAgentId } } : {}),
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
