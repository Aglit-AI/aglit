import { enrolledComputerIdentities, enrolledComputerIdentity, type ComputerIdentityEnv } from './computer-identity';
import { teamsForDevice } from './team-access-catalog';
import { teamEnrollmentOwner } from './team-access-catalog-shared';
import type { TeamAccessEnv } from './team-access-state';
import { authorizedDevicesInTeam } from './remote-access/team-device-access';

export type EnrolledTeamEnv = TeamAccessEnv & ComputerIdentityEnv;

/** Persisted team membership and current enrollment replace compiled employee rosters. */
export async function enrolledTeamForDevice(env: EnrolledTeamEnv, deviceId: string, targetDeviceId?: string) {
  const [teams, source] = await Promise.all([teamsForDevice(env, deviceId), enrolledComputerIdentity(env, deviceId)]);
  if (!teams.length) return;
  if (teams.length !== 1) throw new Error('Employee team is ambiguous');
  const team = teams[0];
  if (!source?.ownerEmail || team.deviceIds.length > 100 || !team.deviceIds.includes(deviceId)) throw new Error('Employee enrollment unavailable');
  const candidates = targetDeviceId === undefined ? team.deviceIds :
    team.deviceIds.filter(id => id === deviceId || id === targetDeviceId);
  const allowed = await authorizedDevicesInTeam(env, team, candidates, source.ownerEmail);
  if (!allowed.has(deviceId)) throw new Error('Employee team access denied');
  const keys = new Map<string, string>();
  const identities = await enrolledComputerIdentities(env, candidates.filter(id => allowed.has(id)));
  for (const identity of identities) if (identity && identity.ownerUserId === teamEnrollmentOwner(team, identity.deviceId)) keys.set(identity.deviceId, identity.publicKey);
  const employeeId = (id: string) => team.deviceEmployeeIds?.[id] ?? (team.managerDeviceId === id ? team.managerEmployeeId : undefined);
  return { team, keys, employeeId, ownerEmail: source.ownerEmail };
}
