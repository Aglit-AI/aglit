import type { DurableObjectStub } from '@cloudflare/workers-types';
import { buildTeamInvitationUrl, isTeamInvitationId, isTeamInvitationUuid } from '@aglit-ai/types';
import type { TeamAccessDurableObject } from './team-access-durable-object';
import type { TeamAccessEnv } from './team-access-state';
import type { TeamDirectoryActor, TeamDirectoryOperation } from './account-team-directory';
import type { TransferDirectoryOperation, TransferDirectoryResult } from './account-computer-transfers';
import { readRequestDeviceCheck } from './request-kv';
import { getAppBaseUrl } from './remote-access/http-security';
import { MAX_ENROLLMENT_CHECK_BATCH, type EnrollmentIdentityLookup } from './team-access-catalog-shared';
import type { TeamDefinition } from './team-access-catalog-shared';
export type { TeamDefinition } from './team-access-catalog-shared';

function accountDirectoryStub(env: TeamAccessEnv) {
  if (!env.TEAM_ACCESS_STATE) throw Error('Account team directory unavailable');
  return env.TEAM_ACCESS_STATE.get(env.TEAM_ACCESS_STATE.idFromName('account-teams:v1')) as unknown as DurableObjectStub<TeamAccessDurableObject>;
}

/** Definitions are account registrations. Deployment inventory never supplies teams. */
export async function accountTeamDirectory(env: TeamAccessEnv, operation: TeamDirectoryOperation) {
  const teams = await accountDirectoryStub(env).directory(operation);
  if (!Array.isArray(teams) || teams.length > 100) throw Error('Account team directory limit exceeded');
  return teams;
}
export async function computerTransferDirectory(env: TeamAccessEnv, operation: TransferDirectoryOperation): Promise<TransferDirectoryResult> {
  const result = await accountDirectoryStub(env).directory(operation);
  if (!result || Array.isArray(result) || 'blocked' in result) throw Error('Invalid computer transfer directory result');
  return result;
}

// Every device-signed request checks that its computer was not transferred away from
// this owner. Checks are read fresh and shared only within one request.
function readTransfer(env: TeamAccessEnv, key: string, load: () => Promise<string | null>) {
  const namespace = env.TEAM_ACCESS_STATE;
  if (!namespace) throw Error('Account team directory unavailable');
  return readRequestDeviceCheck(namespace, key, load);
}

export function transferredEnrollment(env: TeamAccessEnv, ownerId: string, deviceId: string, fingerprint: string) {
  return readTransfer(env, ownerId + '\n' + deviceId + '\n' + fingerprint,
    () => accountDirectoryStub(env).transferredEnrollment(ownerId, deviceId, fingerprint));
}

/** A signed computer's teams plus its transfer check, read fresh in one directory call.
 * The check joins the request's shared checks, so later lookups in the same request reuse it. */
export async function teamsForEnrolledDevice(env: TeamAccessEnv, identity: EnrollmentIdentityLookup) {
  let teams: TeamDefinition[] | undefined;
  const { ownerUserId, deviceId, publicKeyFingerprint } = identity;
  const blocked = await readTransfer(env, ownerUserId + '\n' + deviceId + '\n' + publicKeyFingerprint, async () => {
    let result: { teams: TeamDefinition[]; blocked: string | null };
    try {
      result = await accountDirectoryStub(env).deviceEnrollment(deviceId, ownerUserId, publicKeyFingerprint);
    } catch (error) {
      // A directory still on the previous build during a rolling deploy has no combined
      // call. The separate reads below fail closed if the directory is really unavailable.
      console.warn('[TeamAccess] Combined device enrollment read unavailable; using separate reads:',
        error instanceof Error ? error.message : String(error));
      return accountDirectoryStub(env).transferredEnrollment(ownerUserId, deviceId, publicKeyFingerprint);
    }
    if (!result || !Array.isArray(result.teams) || result.teams.length > 100 ||
        (result.blocked !== null && (typeof result.blocked !== 'string' || !result.blocked)))
      throw Error('Invalid device enrollment response');
    teams = result.teams;
    return result.blocked;
  });
  return { teams: teams ?? await teamsForDevice(env, deviceId), blocked };
}

export type EnrollmentTransferOperation = {
  action: 'read_enrollment_transfers' | 'read_enrollment_retirements';
  identities: readonly EnrollmentIdentityLookup[];
};
export type EnrollmentTransferResult = { blocked: (string | null)[] };

async function readTransferBatch(env: TeamAccessEnv, identities: readonly EnrollmentIdentityLookup[]) {
  const directory = accountDirectoryStub(env);
  const result = identities.length === 1
    ? { blocked: [await directory.transferredEnrollment(identities[0].ownerUserId, identities[0].deviceId, identities[0].publicKeyFingerprint)] }
    : await directory.directory({ action: 'read_enrollment_transfers', identities });
  const blocked = result && 'blocked' in result ? result.blocked : undefined;
  if (!Array.isArray(blocked) || blocked.length !== identities.length ||
      blocked.some(value => value !== null && (typeof value !== 'string' || !value))) {
    throw Error('Invalid enrollment transfer response');
  }
  return blocked;
}

/** Reuse request-local reads and send the outstanding checks in one directory call. */
export function transferredEnrollments(env: TeamAccessEnv, identities: readonly EnrollmentIdentityLookup[]) {
  if (identities.length > MAX_ENROLLMENT_CHECK_BATCH) throw Error('Enrollment check batch exceeds limit');
  const pending: EnrollmentIdentityLookup[] = [];
  let batch: Promise<(string | null)[]> | undefined;
  return Promise.all(identities.map(identity => readTransfer(
    env, identity.ownerUserId + '\n' + identity.deviceId + '\n' + identity.publicKeyFingerprint, () => {
      const index = pending.push(identity) - 1;
      // Collect this call's cache misses before dispatching the directory request.
      batch ??= Promise.resolve().then(() => readTransferBatch(env, pending));
      return batch.then(result => result[index]);
    }
  )));
}

export async function provisionLoginTeam(env: TeamAccessEnv, session: { userId: string; email: string }) {
  // Some standalone authentication services have no team registry.
  if (env.TEAM_ACCESS_STATE)
    await accountTeamDirectory(env, { action: 'login_personal', actor: { userId: session.userId, email: session.email } });
}
export const accountTeams = (env: TeamAccessEnv, actor: TeamDirectoryActor) => accountTeamDirectory(env, { action: 'list', actor });
/** The account's generated default team. A directory that cannot answer yet (for example an
 * older directory still serving during a rolling deploy) must not fail the caller: fall back
 * to the legacy marker in the already-authorized catalog. Never grants anything by itself. */
export async function defaultAccountTeam(env: TeamAccessEnv, actor: TeamDirectoryActor,
  catalog?: readonly TeamDefinition[]): Promise<TeamDefinition | undefined> {
  try {
    return (await accountTeamDirectory(env, { action: 'get_default', actor }))[0];
  } catch (error) {
    console.warn('[TeamAccess] Default team lookup unavailable; using the catalog marker:',
      error instanceof Error ? error.message : String(error));
    const owned = catalog ?? await accountTeams(env, actor).catch(() => []);
    return owned.find(team => team.ownerUserId === actor.userId && team.kind === 'personal');
  }
}
export const teamsForEmail = (env: TeamAccessEnv, email: string) => accountTeamDirectory(env, { action: 'email', email });
export const teamsForDevice = (env: TeamAccessEnv, deviceId: string) => accountTeamDirectory(env, { action: 'device', deviceId });
export async function teamDefinition(env: TeamAccessEnv, teamId: string) {
  const teams = await accountTeamDirectory(env, { action: 'get', teamId });
  return teams.length === 1 ? teams[0] : undefined;
}
export async function registeredTeamInvitationUrl(
  env: TeamAccessEnv & Parameters<typeof getAppBaseUrl>[0],
  teamId: string
) {
  const origin = new URL(getAppBaseUrl(env));
  if (origin.hostname === 'dev.aglit.ai' || origin.hostname === 'staging.aglit.ai')
    origin.hostname = 'console.' + origin.hostname;
  const invitationId = await accountDirectoryStub(env).invitationId(teamId);
  return buildTeamInvitationUrl(origin.origin, invitationId);
}
export async function teamDefinitionForInvitation(env: TeamAccessEnv, invitationId: string) {
  if (!isTeamInvitationId(invitationId)) return;
  if (isTeamInvitationUuid(invitationId)) {
    const [team] = await accountTeamDirectory(env, { action: 'invitation', invitationId });
    if (team) return team;
  }
  // Older emails used the original team ID. The policy store still authorizes the recipient.
  return teamDefinition(env, invitationId);
}
export async function teamForDevice(env: TeamAccessEnv, deviceId: string) {
  const teams = await teamsForDevice(env, deviceId);
  return teams.length === 1 ? teams[0] : undefined;
}
