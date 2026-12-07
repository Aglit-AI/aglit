import { enrolledComputerIdentity, type ComputerIdentityEnv } from './computer-identity';
import type { KVNamespace, DurableObjectStub } from '@cloudflare/workers-types';
import type { TeamAccessDurableObject } from './team-access-durable-object';
import { accountTeamDirectory, teamDefinition, type TeamDefinition } from './team-access-catalog';
import { requestTeamPolicy, TeamPolicyError, type TeamPolicy } from './team-access-state';
import type { TeamDirectoryActor } from './account-team-directory';
import type { TeamAccessEnv } from './team-access-state';

type Env = TeamAccessEnv & ComputerIdentityEnv & { USER_TUNNELS?: KVNamespace };
const id = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
type Computer = { deviceId: string; deviceName: string; employeeId?: string; enabled?: boolean;
  agentEmailBoxes?: Array<{ employeeId?: string; emailAlias?: string; actualEmail?: string }> };

/** Called only with a consolidated human principal. All body values are untrusted selectors. */
export async function setupAccountTeam(env: Env, actor: TeamDirectoryActor, input: unknown): Promise<TeamDefinition> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TeamPolicyError('Invalid team setup', 400);
  const body = input as Record<string, unknown>;
  if (Object.keys(body).some(key => !['requestId', 'teamId', 'companyId', 'teamName', 'managerDeviceId', 'managerEmployeeId', 'deviceIds'].includes(key)) ||
      typeof body.requestId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(body.requestId) ||
      typeof body.teamName !== 'string' || !body.teamName.trim() || body.teamName.length > 120 || /[\x00-\x1f\x7f]/.test(body.teamName) ||
      !id(body.managerEmployeeId) || !id(body.managerDeviceId) ||
      (body.teamId !== undefined && !id(body.teamId)) || (body.companyId !== undefined && (!body.teamId || !id(body.companyId))) ||
      !Array.isArray(body.deviceIds) || !body.deviceIds.length || body.deviceIds.length > 50 ||
      body.deviceIds.some(value => !id(value)) || new Set(body.deviceIds).size !== body.deviceIds.length || !body.deviceIds.includes(body.managerDeviceId))
    throw new TeamPolicyError('Invalid or unknown team setup inputs', 400);
  if (!env.USER_TUNNELS || !env.TEAM_ACCESS_STATE) throw Error('Team registration storage unavailable');
  const owned = await env.USER_TUNNELS.get<{ devices?: Computer[] }>(actor.userId, 'json');
  const computers = (body.deviceIds as string[]).map(deviceId => {
    const matches = owned?.devices?.filter(device => device.deviceId === deviceId && device.enabled !== false) ?? [];
    if (matches.length !== 1)
      throw new TeamPolicyError('Account-owned computer required');
    return matches[0];
  });
  for (const computer of computers) {
    const identity = await enrolledComputerIdentity(env, computer.deviceId);
    if (identity?.ownerUserId !== actor.userId) throw new TeamPolicyError('Current computer owner enrollment required');
  }
  const manager = computers.find(device => device.deviceId === body.managerDeviceId)!;
  const employeeId = body.managerEmployeeId;
  if (!manager.deviceName || (manager.employeeId !== employeeId && !manager.agentEmailBoxes?.some(box => box.employeeId === employeeId))) throw new TeamPolicyError('Registered team manager identity unavailable', 409);
  const existing = body.teamId ? await teamDefinition(env, body.teamId as string) : undefined;
  if (existing?.kind === 'personal') throw new TeamPolicyError('Personal Team is assigned by computer registration', 409);
  if (!existing && body.teamName.trim().toLowerCase() === 'personal team') throw new TeamPolicyError('Personal Team is reserved for the account default', 409);
  let existingPolicy: TeamPolicy | undefined;
  const companyId = existing?.companyId ?? (body.companyId as string | undefined) ?? `account:${actor.userId}`;
  if (body.teamId) {
    // Import preserves the existing policy and verifies its administrator before directory writes.
    const stub = env.TEAM_ACCESS_STATE.get(env.TEAM_ACCESS_STATE.idFromName(`team-access:v1:${companyId}:${body.teamId}`)) as unknown as DurableObjectStub<TeamAccessDurableObject>;
    existingPolicy = await stub.existingPolicy() as TeamPolicy | undefined;
    if (!existingPolicy || existingPolicy.teamId !== body.teamId || existingPolicy.companyId !== companyId ||
        !existingPolicy.members.some(member => member.email === actor.email && member.status === 'accepted' && member.role === 'team_admin'))
      throw new TeamPolicyError('Current accepted team administrator required');
    if (existing?.ownerUserId && existing.ownerUserId !== actor.userId) throw new TeamPolicyError('Account team owner required');
  }
  if (new Set([...(existing?.deviceIds ?? []), ...body.deviceIds as string[]]).size > 50) throw new TeamPolicyError('Team computer limit reached', 409);
  let team: TeamDefinition = {
    kind: 'managed', ownerUserId: actor.userId, teamId: (body.teamId as string | undefined) ?? crypto.randomUUID(),
    teamName: body.teamName.trim(), companyId,
    managerDeviceId: existing?.managerDeviceId ?? manager.deviceId, managerEmployeeId: existing?.managerEmployeeId ?? employeeId, managerName: existing?.managerName ?? manager.deviceName,
    managerEmail: existing?.managerEmail ?? manager.agentEmailBoxes?.[0]?.emailAlias ?? actor.email,
    ...((existing?.managerMailboxEmail ?? manager.agentEmailBoxes?.[0]?.actualEmail) ? { managerMailboxEmail: existing?.managerMailboxEmail ?? manager.agentEmailBoxes?.[0]?.actualEmail } : {}),
    deviceIds: [...new Set([...(existing?.deviceIds ?? []), ...body.deviceIds as string[]])], deviceNames: { ...existing?.deviceNames, ...Object.fromEntries(computers.map(device => [device.deviceId, device.deviceName])) },
    deviceEmployeeIds: { ...existing?.deviceEmployeeIds, [manager.deviceId]: employeeId },
    ...(existing?.ownership ? { ownership: existing.ownership } : {}),
    initialAdmins: existing?.initialAdmins ?? existingPolicy?.members.filter(member => member.status === 'accepted' && member.role === 'team_admin').map(member => member.email) ?? [actor.email],
  };
  try {
    const [registered] = await accountTeamDirectory(env, { action: 'save', actor, requestId: body.requestId, team, requirePersonal: body.teamId === undefined });
    if (!registered) throw Error('Team setup unavailable');
    team = registered;
  }
  catch (error) {
    if (error instanceof Error && /Team setup request (identity conflict|was retired)/.test(error.message))
      throw new TeamPolicyError(error.message, 409);
    if (error instanceof Error && error.message === 'Team ownership changed')
      throw new TeamPolicyError('Team ownership changed. Refresh Teams.', 409);
    if (error instanceof Error && error.message.includes('Team name already exists for this owner'))
      throw new TeamPolicyError('A team with this name already exists for this owner', 409);
    if (error instanceof Error && error.message.includes('Computer is no longer assigned to Personal Team'))
      throw new TeamPolicyError('Computer is no longer assigned to Personal Team', 409);
    throw error;
  }
  const policy = await requestTeamPolicy<TeamPolicy>(env, team, { action: 'view', email: actor.email });
  await accountTeamDirectory(env, { action: 'index_members', teamId: team.teamId,
    revision: policy.accessRevision ?? 0,
    emails: policy.members.filter(member => member.status !== 'revoked').map(member => member.email) });
  return team;
}
