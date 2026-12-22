import type { TeamDefinition } from './team-access-catalog';
import { TeamPolicyError, type InvitationConversationScope } from './team-access-state';

export type PersistedInvitationChat = InvitationConversationScope & {
  sessionId: string;
  taskId: string;
  ticketId: string;
  welcomeClientMessageId: string;
  welcomeReady: boolean;
};
/** The persisted team setup owns its manager/workspace binding. */
export function resolveInvitationConversationScope(
  team: TeamDefinition,
  recipientEmail: string
): InvitationConversationScope {
  if (!team.managerDeviceId || !team.managerEmployeeId || !team.deviceIds.includes(team.managerDeviceId))
    throw new TeamPolicyError('Registered invitation manager unavailable', 409);
  return { companyId: team.companyId, teamId: team.teamId, recipientEmail,
    deviceId: team.managerDeviceId, employeeId: team.managerEmployeeId };
}
