import type { DurableObjectStub } from '@cloudflare/workers-types';
import type { TeamAccessDurableObject } from './team-access-durable-object';
import type { TeamAccessEnv } from './team-access-state';
import type { TeamDirectoryActor, TeamDirectoryOperation } from './account-team-directory';
import type { TransferDirectoryOperation, TransferDirectoryResult } from './account-computer-transfers';
import { countRequestCall, forgetRequestDeviceTeams, readRequestDeviceCheck, rememberRequestDeviceTeams, requestDeviceTeams } from './request-kv';
import { heldChannelRead } from './remote-access/channel-session-hold';
import { MAX_ENROLLMENT_CHECK_BATCH, type EnrollmentIdentityLookup } from './team-access-catalog-shared';
import type { TeamDefinition } from './team-access-catalog-shared';
import { publishAccountRevision, type NotificationEventEnv } from './notification-event-state';
export type { TeamDefinition } from './team-access-catalog-shared';

function accountDirectoryStub(env: TeamAccessEnv) {
  if (!env.TEAM_ACCESS_STATE) throw Error('Account team directory unavailable');
  return env.TEAM_ACCESS_STATE.get(env.TEAM_ACCESS_STATE.idFromName('account-teams:v1')) as unknown as DurableObjectStub<TeamAccessDurableObject>;
}

/** Definitions are account registrations. Deployment inventory never supplies teams. */
// Lookups that change nothing. Inside one device-channel socket their answers are reused
// for a few seconds (see channel-session-hold); everywhere else they are read fresh.
const DIRECTORY_READS = new Set(['device', 'email', 'get', 'list']);
// Lookups and sign-in bookkeeping that never change which computers a team holds.
// A computer repeats its own registration whenever it refreshes presence; the registration
// route announces the ones that really add a computer.
/** The only directory actions that change a team's computers or owner. The heartbeat's
 * place_unassigned and sign-in's login_personal run all the time and must announce nothing. */
const DIRECTORY_CHANGES = new Set(['save', 'retire', 'move_device', 'bring_in_device', 'transfer_ownership']);

/** Computers keep their team roster until told it changed, so every change to a team is
 * announced on the account stream of each account with a computer in it. Best effort: a
 * computer that misses a notice re-reads when its stream reconnects on a newer revision. */
export async function announceTeamChange(env: TeamAccessEnv, teams: readonly Pick<TeamDefinition, 'ownerUserId' | 'enrollmentOwners'>[],
  alsoUserId?: string): Promise<void> {
  const accounts = new Set<string>(alsoUserId ? [alsoUserId] : []);
  for (const team of teams) {
    if (team.ownerUserId) accounts.add(team.ownerUserId);
    for (const owner of Object.values(team.enrollmentOwners ?? {})) accounts.add(owner);
  }
  await Promise.all([...accounts].slice(0, 200).map(userId =>
    publishAccountRevision(env as NotificationEventEnv, userId, 'devices')));
}
export async function accountTeamDirectory(env: TeamAccessEnv, operation: TeamDirectoryOperation) {
  const directory = accountDirectoryStub(env);
  const call = () => { countRequestCall('TEAM_DIRECTORY/' + operation.action); return directory.directory(operation); };
  const changes = !DIRECTORY_READS.has(operation.action);
  if (changes) forgetRequestDeviceTeams();
  const teams = changes
    ? await call().finally(forgetRequestDeviceTeams)
    : await heldChannelRead('directory\n' + JSON.stringify(operation),
      async () => await call()) as Awaited<ReturnType<typeof directory.directory>>;
  if (!Array.isArray(teams) || teams.length > 100) throw Error('Account team directory limit exceeded');
  if (DIRECTORY_CHANGES.has(operation.action))
    await announceTeamChange(env, teams, (operation as { actor?: TeamDirectoryActor }).actor?.userId);
  return teams;
}
export async function computerTransferDirectory(env: TeamAccessEnv, operation: TransferDirectoryOperation): Promise<TransferDirectoryResult> {
  forgetRequestDeviceTeams();
  const result = await accountDirectoryStub(env).directory(operation).finally(forgetRequestDeviceTeams);
  if (!result || Array.isArray(result) || 'blocked' in result) throw Error('Invalid computer transfer directory result');
  return result;
}

// Every device-signed request checks that its computer was not transferred away from
// this owner. Checks are shared within one request, and for a few seconds within one
// device-channel socket (see channel-session-hold); otherwise they are read fresh.
function readTransfer(env: TeamAccessEnv, key: string, load: () => Promise<string | null>) {
  const namespace = env.TEAM_ACCESS_STATE;
  if (!namespace) throw Error('Account team directory unavailable');
  return readRequestDeviceCheck(namespace, key, () => heldChannelRead('transfer\n' + key, load));
}

/** One directory call answers both whether this enrollment was transferred away and which
 * teams the computer is in. The teams are kept for later lookups in the same request. */
async function readEnrollmentCheck(env: TeamAccessEnv, identity: EnrollmentIdentityLookup): Promise<string | null> {
  const { ownerUserId, deviceId, publicKeyFingerprint } = identity;
  let result: { teams: TeamDefinition[]; blocked: string | null };
  try {
    countRequestCall('TEAM_DIRECTORY/device_enrollment');
    result = await accountDirectoryStub(env).deviceEnrollment(deviceId, ownerUserId, publicKeyFingerprint);
  } catch (error) {
    // A directory still on the previous build during a rolling deploy has no combined
    // call. The separate read below fails closed if the directory is really unavailable.
    console.warn('[TeamAccess] Combined device enrollment read unavailable; using separate reads:',
      error instanceof Error ? error.message : String(error));
    countRequestCall('TEAM_DIRECTORY/transfer_check');
    return accountDirectoryStub(env).transferredEnrollment(ownerUserId, deviceId, publicKeyFingerprint);
  }
  if (!result || !Array.isArray(result.teams) || result.teams.length > 100 ||
      (result.blocked !== null && (typeof result.blocked !== 'string' || !result.blocked)))
    throw Error('Invalid device enrollment response');
  rememberRequestDeviceTeams(deviceId, result.teams);
  return result.blocked;
}

export function transferredEnrollment(env: TeamAccessEnv, ownerId: string, deviceId: string, fingerprint: string) {
  return readTransfer(env, ownerId + '\n' + deviceId + '\n' + fingerprint,
    () => readEnrollmentCheck(env, { ownerUserId: ownerId, deviceId, publicKeyFingerprint: fingerprint }));
}

/** A signed computer's teams plus its transfer check, from one directory call where possible. */
export async function teamsForEnrolledDevice(env: TeamAccessEnv, identity: EnrollmentIdentityLookup) {
  const { ownerUserId, deviceId, publicKeyFingerprint } = identity;
  const blocked = await readTransfer(env, ownerUserId + '\n' + deviceId + '\n' + publicKeyFingerprint,
    () => readEnrollmentCheck(env, identity));
  return { teams: await teamsForDevice(env, deviceId), blocked };
}

export type EnrollmentTransferOperation = {
  action: 'read_enrollment_transfers' | 'read_enrollment_retirements';
  identities: readonly EnrollmentIdentityLookup[];
};
export type EnrollmentTransferResult = { blocked: (string | null)[] };

async function readTransferBatch(env: TeamAccessEnv, identities: readonly EnrollmentIdentityLookup[]) {
  // One or two computers (a request's source and target) are checked with the call that also
  // returns their teams, which the same request asks for next.
  if (identities.length <= 2) return Promise.all(identities.map(identity => readEnrollmentCheck(env, identity)));
  countRequestCall('TEAM_DIRECTORY/transfer_check_batch');
  const result = await accountDirectoryStub(env).directory({ action: 'read_enrollment_transfers', identities });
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
export async function teamsForDevice(env: TeamAccessEnv, deviceId: string) {
  const known = requestDeviceTeams<TeamDefinition>(deviceId);
  return known ? structuredClone(known) : accountTeamDirectory(env, { action: 'device', deviceId });
}
export async function teamDefinition(env: TeamAccessEnv, teamId: string) {
  const teams = await accountTeamDirectory(env, { action: 'get', teamId });
  return teams.length === 1 ? teams[0] : undefined;
}
/** The public ID behind a team's invitation link. Creating one needs the team extension. */
export const teamInvitationId = (env: TeamAccessEnv, teamId: string) => accountDirectoryStub(env).invitationId(teamId);
export async function teamForDevice(env: TeamAccessEnv, deviceId: string) {
  const teams = await teamsForDevice(env, deviceId);
  return teams.length === 1 ? teams[0] : undefined;
}
