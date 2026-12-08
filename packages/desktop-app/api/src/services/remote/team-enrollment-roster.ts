import type { EnrollmentTeam } from './remote-client-enrollment';

const MAX_TEAM_COMPUTERS = 50;

/**
 * Team approval is team-wide. The approved roster (code activation, pruned by
 * the signed membership read) stays authoritative for every key it lists; the
 * account registry adds this account's own enrolled computers that the server
 * placed in the same team later (registration, bring-in, re-homing, transfer).
 * A computer that the registry shows in a different team uses that team
 * instead of a stale local roster. Otherwise a computer outside its approved
 * roster fails closed.
 */
export function teamEnrollmentTrust(deviceId: string, localTeamId: string,
  approved: EnrollmentTeam | null | undefined, registry: EnrollmentTeam | null): EnrollmentTeam | null {
  const includesSelf = (team: EnrollmentTeam) => team.computers.some(computer => computer.deviceId === deviceId);
  if (registry && registry.teamId !== localTeamId && includesSelf(registry)) return registry;
  if (!approved || approved.teamId !== localTeamId || !includesSelf(approved)) return null;
  const computers = [...approved.computers];
  if (registry?.teamId === approved.teamId) {
    const known = new Set(computers.map(computer => computer.deviceId));
    for (const computer of registry.computers)
      if (!known.has(computer.deviceId) && computers.length < MAX_TEAM_COMPUTERS) computers.push(computer);
  }
  return { teamId: approved.teamId, computers };
}
