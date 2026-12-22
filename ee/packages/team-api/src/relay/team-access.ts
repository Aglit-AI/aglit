// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// Access to another person's computers through an accepted team membership and role.
import type { TeamRole } from '@aglit-ai/types';
import type { ComputerIdentityEnv } from '../../../../../packages/public-api/src/worker/computer-identity';
import { authorizedDeviceRolesInTeam } from '../../../../../packages/public-api/src/worker/remote-access/team-device-access';
import { teamsForEmail, type TeamDefinition } from '../../../../../packages/public-api/src/worker/team-access-catalog';
import type { TeamAccessEnv } from '../../../../../packages/public-api/src/worker/team-access-state';
import type { RequestTeamAccess } from '../../../../../packages/public-api/src/worker/team-extension';

type Env = TeamAccessEnv & ComputerIdentityEnv;

/** Reuse authoritative reads only inside one remote request; never across requests. */
export function requestTeamAccess(env: Env, email: string): RequestTeamAccess {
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
