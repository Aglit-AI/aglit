// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// Notifications to another person: only a currently accepted member of the sending computer's team.
import { resolveVerifiedNotificationSource } from '../../../../packages/public-api/src/worker/notification-preference-policy';
import { teamsForDevice, type TeamDefinition } from '../../../../packages/public-api/src/worker/team-access-catalog';
import { requestTeamPolicy } from '../../../../packages/public-api/src/worker/team-access-state';
import type { TeamNotificationMembershipEnv } from '../../../../packages/public-api/src/worker/team-notification-recipient-policy';

const notificationMembershipKey = (team: TeamDefinition, email: string) =>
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

export async function acceptedMember(
  env: TeamNotificationMembershipEnv,
  source: { deviceId: string; employeeId?: string },
  email: string
): Promise<boolean> {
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
