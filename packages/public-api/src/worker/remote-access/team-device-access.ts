import { enrolledComputerIdentity, type ComputerIdentityEnv } from '../computer-identity';
import { teamsForDevice, teamsForEmail, type TeamDefinition } from '../team-access-catalog';
import { requestTeamPolicy, type TeamAccessEnv } from '../team-access-state';

type Env = TeamAccessEnv & ComputerIdentityEnv;
/** Both current membership and the computer's current account owner must match. */
export async function authorizedDevicesInTeam(env: Env, team: TeamDefinition, deviceIds: string[], email: string): Promise<Set<string>> {
  const allowed = new Set<string>();
  const ids = deviceIds.filter(id => team.deviceIds.includes(id));
  for (let offset = 0; offset < ids.length; offset += 50) {
    const batch = ids.slice(offset, offset + 50);
    const result = await requestTeamPolicy<{ authorizedDeviceIds: string[] }>(env, team, {
      action: 'authorize_devices', email, deviceIds: batch,
    });
    if (!Array.isArray(result.authorizedDeviceIds) || result.authorizedDeviceIds.some(id => !batch.includes(id)))
      throw new Error('Invalid team authorization response');
    for (let start = 0; start < result.authorizedDeviceIds.length; start += 20) {
      const identities = await Promise.all(result.authorizedDeviceIds.slice(start, start + 20).map(id => enrolledComputerIdentity(env, id)));
      for (const identity of identities) if (identity && identity.ownerUserId === team.ownerUserId) allowed.add(identity.deviceId);
    }
  }
  return allowed;
}

/** A workspace selector never grants access through membership in a different team. */
export async function isDeviceViewerAuthorizedByTeam(env: Env, deviceId: string, email: string | null | undefined, workspaceId?: string | null): Promise<boolean> {
  if (!email) return false;
  for (const team of await teamsForDevice(env, deviceId)) {
    if (workspaceId && team.workspaceId !== workspaceId) continue;
    if ((await authorizedDevicesInTeam(env, team, [deviceId], email)).has(deviceId)) return true;
  }
  return false;
}

export async function authorizedTeamDeviceIds(env: Env, deviceIds: string[], email: string, workspaceId?: string | null): Promise<Set<string>> {
  const allowed = new Set<string>();
  if (!email.trim()) return allowed;
  for (const team of await teamsForEmail(env, email)) {
    if (workspaceId && team.workspaceId !== workspaceId) continue;
    for (const id of await authorizedDevicesInTeam(env, team, deviceIds, email)) allowed.add(id);
  }
  return allowed;
}
