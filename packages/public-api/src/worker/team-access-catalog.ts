import type { DurableObjectStub } from '@cloudflare/workers-types';
import type { TeamAccessDurableObject } from './team-access-durable-object';
import type { TeamAccessEnv } from './team-access-state';
import type { TeamDirectoryActor, TeamDirectoryOperation } from './account-team-directory';
export type { TeamDefinition } from './team-access-catalog-shared';

/** Definitions are account registrations. Deployment inventory never supplies teams. */
export async function accountTeamDirectory(env: TeamAccessEnv, operation: TeamDirectoryOperation) {
  if (!env.TEAM_ACCESS_STATE) throw Error('Account team directory unavailable');
  const directory = env.TEAM_ACCESS_STATE.get(env.TEAM_ACCESS_STATE.idFromName('account-teams:v1')) as unknown as DurableObjectStub<TeamAccessDurableObject>;
  const teams = await directory.directory(operation);
  if (!Array.isArray(teams) || teams.length > 100) throw Error('Account team directory limit exceeded');
  return teams;
}
export async function retiredEnrollment(env: TeamAccessEnv, ownerId: string, deviceId: string) {
  if (!env.TEAM_ACCESS_STATE) throw Error('Account team directory unavailable');
  const registry = env.TEAM_ACCESS_STATE.get(env.TEAM_ACCESS_STATE.idFromName('account-teams:v1')) as unknown as DurableObjectStub<TeamAccessDurableObject>;
  return registry.retiredEnrollment(ownerId, deviceId);
}
export async function provisionLoginTeam(env: TeamAccessEnv, session: { userId: string; email: string }) {
  // Some standalone authentication services have no team registry.
  if (env.TEAM_ACCESS_STATE)
    await accountTeamDirectory(env, { action: 'login_personal', actor: { userId: session.userId, email: session.email } });
}
export const accountTeams = (env: TeamAccessEnv, actor: TeamDirectoryActor) => accountTeamDirectory(env, { action: 'list', actor });
export const teamsForEmail = (env: TeamAccessEnv, email: string) => accountTeamDirectory(env, { action: 'email', email });
export const teamsForDevice = (env: TeamAccessEnv, deviceId: string) => accountTeamDirectory(env, { action: 'device', deviceId });
export async function teamDefinition(env: TeamAccessEnv, teamId: string) {
  const teams = await accountTeamDirectory(env, { action: 'get', teamId });
  return teams.length === 1 ? teams[0] : undefined;
}
export async function teamForDevice(env: TeamAccessEnv, deviceId: string) {
  const teams = await teamsForDevice(env, deviceId);
  return teams.length === 1 ? teams[0] : undefined;
}
