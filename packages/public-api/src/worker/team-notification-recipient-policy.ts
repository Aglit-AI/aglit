import type { KVNamespace } from '@cloudflare/workers-types';
import { enrolledComputerIdentity, type ComputerIdentityEnv } from './computer-identity';

import { resolveVerifiedNotificationSource } from './notification-preference-policy';
import { teamsForDevice, type TeamDefinition } from './team-access-catalog';
import { type TeamAccessEnv, requestTeamPolicy } from './team-access-state';

export type TeamNotificationMembershipEnv = TeamAccessEnv & ComputerIdentityEnv & { USER_REGISTRY?: KVNamespace };
export const notificationMembershipKey = (team: TeamDefinition, email: string) =>
  `team-notification-membership:v1:${team.companyId}:${team.teamId}:${email.trim().toLowerCase()}`;

/** KV is a read projection of actual accepted membership, never an invitation or email-pattern grant. */
export async function syncTeamNotificationMembership(
  env: TeamNotificationMembershipEnv,
  team: TeamDefinition,
  email: string,
  deviceId = team.deviceIds[0]
): Promise<boolean> {
  const kv = env.USER_REGISTRY;
  if (!kv) throw new Error('Notification membership KV storage unavailable');
  const normalizedEmail = email.trim().toLowerCase();
  const key = notificationMembershipKey(team, normalizedEmail);
  const result = await requestTeamPolicy<{ authorized: boolean; acceptedAt?: string }>(env, team, {
    action: 'authorize_notification',
    email: normalizedEmail,
    deviceId,
  });
  if (!result.authorized) {
    await kv.delete(key);
    return false;
  }
  const record = await kv.get<{
    companyId: string;
    teamId: string;
    email: string;
    status: string;
    acceptedAt?: string;
  }>(key, 'json');
  if (
    record?.status !== 'accepted' ||
    record.companyId !== team.companyId ||
    record.teamId !== team.teamId ||
    record.email !== normalizedEmail ||
    record.acceptedAt !== result.acceptedAt
  ) {
    await kv.put(
      key,
      JSON.stringify({
        companyId: team.companyId,
        teamId: team.teamId,
        email: normalizedEmail,
        status: 'accepted',
        acceptedAt: result.acceptedAt,
        verifiedAt: new Date().toISOString(),
      })
    );
  }
  return true;
}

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
  const actor = source.employeeId
    ? await resolveVerifiedNotificationSource(env, source.deviceId, source.employeeId)
    : undefined;
  const teams = (await teamsForDevice(env, source.deviceId)).filter(
    team =>
      team.deviceIds.includes(source.deviceId) &&
      (!actor || (actor.companyId === team.companyId && actor.teamIds.includes(team.teamId)))
  );
  for (const team of teams) {
    if (await syncTeamNotificationMembership(env, team, email, source.deviceId)) return true;
  }
  return false;
}
