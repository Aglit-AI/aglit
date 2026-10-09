import { resolveVerifiedNotificationSource } from './notification-preference-policy';
import { TEAM_ACCESS_CATALOG } from './team-access-catalog';
import { type TeamAccessEnv, requestTeamPolicy } from './team-access-state';

/** Only signed device identity reaches this private recipient check. */
export async function acceptedTeamNotificationRecipient(
  env: TeamAccessEnv,
  source: { deviceId: string; agentId?: string },
  email: string
): Promise<boolean> {
  const actor = source.agentId
    ? resolveVerifiedNotificationSource(source.deviceId, source.agentId)
    : undefined;
  const teams = TEAM_ACCESS_CATALOG.filter(
    team =>
      team.deviceIds.includes(source.deviceId) &&
      (!actor || (actor.companyId === team.companyId && actor.teamIds.includes(team.teamId)))
  );
  for (const team of teams) {
    const result = await requestTeamPolicy<{ authorized: boolean }>(env, team, {
      action: 'authorize_notification',
      email,
      deviceId: source.deviceId,
    });
    if (result.authorized) return true;
  }
  return false;
}
