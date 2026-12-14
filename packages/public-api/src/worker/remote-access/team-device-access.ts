import type { Context } from 'hono';
import { isTeamRole, type TeamRole } from '@aglit-ai/types';
import { enrolledComputerIdentities, type ComputerIdentityEnv } from '../computer-identity';
import { teamDefinition, teamsForDevice, teamsForEmail, type TeamDefinition } from '../team-access-catalog';
import { teamEnrollmentOwner } from '../team-access-catalog-shared';
import { requestTeamPolicy, type TeamAccessEnv } from '../team-access-state';
import { getAuthorizedRemoteContext, hasAuthorizedRemoteContext } from './authorized-context';

type Env = TeamAccessEnv & ComputerIdentityEnv;
type OwnedEndpoint = { deviceId: string; ownerUserId: string };

export async function currentSharedDeviceTeam(env: TeamAccessEnv, source: OwnedEndpoint, target: OwnedEndpoint,
  acrossAccounts = false, refused?: (reason: string) => void): Promise<string | undefined> {
  // Teammates sign in with their own accounts. Only a caller that admits nothing but the
  // team's own grant exchange may ask for a team shared across accounts.
  if (!acrossAccounts && source.ownerUserId !== target.ownerUserId) { refused?.('team_other_account'); return; }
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
async function authorizedDeviceRolesInTeam(env: Env, team: TeamDefinition, deviceIds: string[], email: string): Promise<Map<string, TeamRole>> {
  const allowed = new Map<string, TeamRole>();
  const ids = deviceIds.filter(id => team.deviceIds.includes(id));
  for (let offset = 0; offset < ids.length; offset += 50) {
    const batch = ids.slice(offset, offset + 50);
    const result = await requestTeamPolicy<{ authorizedDeviceIds: string[]; role?: TeamRole }>(env, team, {
      action: 'authorize_devices', email, deviceIds: batch,
    });
    if (!Array.isArray(result.authorizedDeviceIds) || result.authorizedDeviceIds.some(id => !batch.includes(id)))
      throw new Error('Invalid team authorization response');
    if (!result.authorizedDeviceIds.length) continue;
    if (!isTeamRole(result.role)) throw new Error('Missing authorized team role');
    const role = result.role;
    const identities = await enrolledComputerIdentities(env, result.authorizedDeviceIds);
    for (const identity of identities) if (identity && identity.ownerUserId === teamEnrollmentOwner(team, identity.deviceId)) allowed.set(identity.deviceId, role);
  }
  return allowed;
}

export async function authorizedDevicesInTeam(env: Env, team: TeamDefinition, deviceIds: string[], email: string): Promise<Set<string>> {
  return new Set((await authorizedDeviceRolesInTeam(env, team, deviceIds, email)).keys());
}

export async function resolveSquadCreationScope(context: Context, env: Env, selectedTeamId?: string) {
  if (context.req.method !== 'POST' || !hasAuthorizedRemoteContext(context)) return;
  const { principal, selectedDevice, allowedDeviceIds } = getAuthorizedRemoteContext(context);
  if (principal.kind !== 'human' || principal.sessionComputerId || principal.mechanism === 'impersonation' ||
      !principal.csrfValidated ||
      !selectedDevice || !allowedDeviceIds.includes(selectedDevice.deviceId)) return;

  const deviceId = selectedDevice.deviceId;
  // Never infer a team from an account default or a device with ambiguous ownership.
  const candidates = selectedTeamId ? [await teamDefinition(env, selectedTeamId)] : await teamsForDevice(env, deviceId);
  const team = candidates.length === 1 ? candidates[0] : undefined;
  if (!team?.companyId || (selectedTeamId && team.teamId !== selectedTeamId)) return;
  const ownerEmail = principal.actor.email.trim().toLowerCase();
  const ownerUserId = principal.actor.id;
  if (!ownerEmail || !ownerUserId || !(await authorizedDevicesInTeam(env, team, [deviceId], ownerEmail)).has(deviceId)) return;

  if (!selectedTeamId) {
    const { squads } = await requestTeamPolicy<{ squads: { memberEmails: string[] }[] }>(
      env, team, { action: 'list_squads', email: ownerEmail }
    );
    if (!squads.some(squad => squad.memberEmails.includes(ownerEmail))) return;
  }
  return { companyId: team.companyId, teamId: team.teamId, deviceId, ownerUserId, ownerEmail };
}

/** Current accepted team membership and enrolled device ownership both apply. */
export async function isDeviceViewerAuthorizedByTeam(env: Env, deviceId: string, email: string | null | undefined): Promise<boolean> {
  if (!email) return false;
  for (const team of await teamsForDevice(env, deviceId)) {
    if ((await authorizedDevicesInTeam(env, team, [deviceId], email)).has(deviceId)) return true;
  }
  return false;
}

export async function authorizedTeamDeviceIds(env: Env, deviceIds: string[], email: string): Promise<Set<string>> {
  const allowed = new Set<string>();
  if (!email.trim()) return allowed;
  for (const team of await teamsForEmail(env, email)) {
    for (const id of await authorizedDevicesInTeam(env, team, deviceIds, email)) allowed.add(id);
  }
  return allowed;
}

/** Reuse authoritative reads only inside one remote request; never across requests. */
export function createRequestTeamAccess(env: Env, email: string) {
  let teams: Promise<TeamDefinition[]> | undefined;
  const readTeams = () => teams ??= teamsForEmail(env, email);
  const decisions = new Map<string, Promise<Map<string, TeamRole>>>();
  const roles = new Map<string, TeamRole>();
  const authorize = (team: TeamDefinition, ids: string[]) => {
    const missing = ids.filter(id => team.deviceIds.includes(id) && !decisions.has(JSON.stringify([team.teamId, id])));
    if (missing.length) {
      const pending = authorizedDeviceRolesInTeam(env, team, missing, email);
      for (const id of missing) decisions.set(JSON.stringify([team.teamId, id]), pending);
    }
    return Promise.all(ids.map(async id => (await decisions.get(JSON.stringify([team.teamId, id])))?.get(id)));
  };
  return {
    teams: readTeams,
    role: (deviceId: string) => roles.get(deviceId),
    async devices(ids: string[]): Promise<Set<string>> {
      const allowed = new Set<string>();
      if (!email.trim()) return allowed;
      for (const team of await readTeams()) {
        const results = await authorize(team, ids);
        ids.forEach((id, index) => {
          const role = results[index];
          if (!role) return;
          const previous = roles.get(id);
          if (previous && previous !== role) throw new Error('Conflicting team roles for computer');
          roles.set(id, role);
          allowed.add(id);
        });
      }
      return allowed;
    },
  };
}
