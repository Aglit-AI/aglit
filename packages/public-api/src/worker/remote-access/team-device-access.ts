import { isTeamRole, type TeamRole } from '@aglit-ai/types';
import { enrolledComputerIdentities, type ComputerIdentityEnv } from '../computer-identity';
import { teamsForDevice, type TeamDefinition } from '../team-access-catalog';
import { teamEnrollmentOwner } from '../team-access-catalog-shared';
import { requestTeamPolicy, type TeamAccessEnv } from '../team-access-state';
import { teamExtension, type RequestTeamAccess } from '../team-extension';
import { reviewDeviceScope, type ReviewLoginEnv } from '../review-login-accounts';

type Env = TeamAccessEnv & ComputerIdentityEnv & ReviewLoginEnv;
type OwnedEndpoint = { deviceId: string; ownerUserId: string };

/** The one team two of the same account's computers share. */
export async function currentSharedDeviceTeam(env: TeamAccessEnv, source: OwnedEndpoint, target: OwnedEndpoint,
  refused?: (reason: string) => void): Promise<string | undefined> {
  if (source.ownerUserId !== target.ownerUserId) { refused?.('team_other_account'); return; }
  return commonDeviceTeam(env, source, target, refused);
}

export async function commonDeviceTeam(env: TeamAccessEnv, source: OwnedEndpoint, target: OwnedEndpoint,
  refused?: (reason: string) => void): Promise<string | undefined> {
  const [sourceTeams, targetTeams] = await Promise.all([
    teamsForDevice(env, source.deviceId),
    teamsForDevice(env, target.deviceId),
  ]);
  if (sourceTeams.length !== 1 || targetTeams.length !== 1)
    { refused?.(`team_count source=${sourceTeams.length} target=${targetTeams.length}`); return; }
  const [sourceTeam] = sourceTeams, [targetTeam] = targetTeams;
  if (sourceTeam.teamId !== targetTeam.teamId) { refused?.('different_teams'); return; }
  if (teamEnrollmentOwner(sourceTeam, source.deviceId) !== source.ownerUserId) { refused?.('source_team_enrollment_owner'); return; }
  if (teamEnrollmentOwner(targetTeam, target.deviceId) !== target.ownerUserId) { refused?.('target_team_enrollment_owner'); return; }
  if (sourceTeam.teamId === targetTeam.teamId &&
      teamEnrollmentOwner(sourceTeam, source.deviceId) === source.ownerUserId &&
      teamEnrollmentOwner(targetTeam, target.deviceId) === target.ownerUserId &&
      [source.deviceId, target.deviceId].every(id => sourceTeam.deviceIds.includes(id) && targetTeam.deviceIds.includes(id)))
    return sourceTeam.teamId;
  refused?.('team_device_list');
}

/** Both current membership and the computer's current account owner must match. */
export async function authorizedDeviceRolesInTeam(env: Env, team: TeamDefinition, deviceIds: string[], email: string): Promise<Map<string, TeamRole>> {
  const allowed = new Map<string, TeamRole>();
  const scope = reviewDeviceScope(env, email);
  const ids = deviceIds.filter(id => team.deviceIds.includes(id) && (!scope || scope.has(id)));
  for (let offset = 0; offset < ids.length; offset += 50) {
    const batch = ids.slice(offset, offset + 50);
    const result = await requestTeamPolicy<{ authorizedDeviceIds: string[]; role?: TeamRole }>(env, team, {
      action: 'authorize_devices', email, deviceIds: batch,
    });
    if (!Array.isArray(result.authorizedDeviceIds) || result.authorizedDeviceIds.some(id => !batch.includes(id)))
      throw new Error('Invalid team authorization response');
    if (!result.authorizedDeviceIds.length) continue;
    if (!isTeamRole(result.role)) throw new Error('Missing authorized team role');
    // Only an explicit operator assignment enables input on a review desktop.
    // An administrative membership must not implicitly activate remote control.
    const role = scope && result.role === 'team_admin' ? 'delegator' : result.role;
    const identities = await enrolledComputerIdentities(env, result.authorizedDeviceIds);
    for (const identity of identities) if (identity && identity.ownerUserId === teamEnrollmentOwner(team, identity.deviceId)) allowed.set(identity.deviceId, role);
  }
  return allowed;
}

export async function authorizedDevicesInTeam(env: Env, team: TeamDefinition, deviceIds: string[], email: string): Promise<Set<string>> {
  return new Set((await authorizedDeviceRolesInTeam(env, team, deviceIds, email)).keys());
}

/** One person reaches their own computers through their enrollment. Other people's computers need the team extension. */
const NO_TEAM_ACCESS: RequestTeamAccess = {
  teams: async () => [],
  role: () => undefined,
  devices: async () => new Set(),
};
export const createRequestTeamAccess = (env: Env, email: string): RequestTeamAccess =>
  teamExtension()?.relay.requestTeamAccess(env, email) ?? NO_TEAM_ACCESS;
