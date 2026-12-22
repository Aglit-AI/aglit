import type { KVNamespace } from '@cloudflare/workers-types';
import { enrolledComputerIdentity, type ComputerIdentityEnv } from './computer-identity';
import type { TeamAccessEnv } from './team-access-state';
import { teamExtension } from './team-extension';

export type TeamNotificationMembershipEnv = TeamAccessEnv & ComputerIdentityEnv & { USER_REGISTRY?: KVNamespace };

/** Only signed device identity reaches this private recipient check. */
export async function acceptedTeamNotificationRecipient(
  env: TeamNotificationMembershipEnv,
  source: { deviceId: string; employeeId?: string },
  email: string
): Promise<boolean> {
  // A signed computer may notify its enrolled owner without joining a team or
  // assigning every locally hosted agent to a team. Sharing with anyone else
  // continues through the accepted-membership and agent-assignment checks.
  const identity = await enrolledComputerIdentity(env, source.deviceId, { requireEnabled: true });
  if (identity?.ownerEmail?.trim().toLowerCase() === email.trim().toLowerCase()) return true;
  return await teamExtension()?.notifications.acceptedMember(env, source, email) ?? false;
}
