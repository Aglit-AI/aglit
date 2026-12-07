import type { DurableObjectStub } from '@cloudflare/workers-types';
import { buildTeamInvitationUrl, isTeamInvitationId, isTeamInvitationUuid } from '@aglit-ai/types';
import type { TeamAccessDurableObject } from './team-access-durable-object';
import type { TeamAccessEnv } from './team-access-state';
import type { TeamDirectoryActor, TeamDirectoryOperation } from './account-team-directory';
import type { TransferDirectoryOperation, TransferDirectoryResult } from './account-computer-transfers';
import { readRequestDeviceRetirement } from './request-kv';
import { getAppBaseUrl } from './remote-access/http-security';
import { MAX_ENROLLMENT_RETIREMENT_BATCH, TRANSFERRED_COMPUTER_ENROLLMENT, type EnrollmentRetirementLookup } from './team-access-catalog-shared';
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
  if (!result || Array.isArray(result) || 'retirements' in result) throw Error('Invalid computer transfer directory result');
  return result;
}

// Every device-signed request checks retirement against the single account directory.
// Retirement is permanent (rows are only inserted; a retired device needs a fresh
// enrollment), so a retired answer is kept, which can only deny. A not-retired answer is
// never kept, so a retirement applies to the very next request. No promise is shared
// across requests.
const retiredPairs = new Map<string, string>();
const RETIRED_PAIR_LIMIT = 4096;
async function readRetirement(
  env: TeamAccessEnv,
  ownerId: string,
  deviceId: string,
  fingerprint: string | undefined,
  load: () => Promise<string | null>
) {
  const namespace = env.TEAM_ACCESS_STATE;
  if (!namespace) throw Error('Account team directory unavailable');
  const key = ownerId + '\n' + deviceId;
  const retired = retiredPairs.get(key);
  if (retired) return retired;
  const checkKey = fingerprint === undefined ? key : key + '\n' + fingerprint;
  const teamId = await readRequestDeviceRetirement(namespace, checkKey, load);
  // A transferred computer can be transferred back to its previous owner.
  if (teamId && teamId !== TRANSFERRED_COMPUTER_ENROLLMENT) {
    if (retiredPairs.size >= RETIRED_PAIR_LIMIT) retiredPairs.clear();
    retiredPairs.set(key, teamId);
  }
  return teamId;
}

export function retiredEnrollment(env: TeamAccessEnv, ownerId: string, deviceId: string, fingerprint?: string) {
  return readRetirement(env, ownerId, deviceId, fingerprint, () => {
    const registry = accountDirectoryStub(env);
    return fingerprint === undefined
      ? registry.retiredEnrollment(ownerId, deviceId)
      : registry.retiredEnrollment(ownerId, deviceId, fingerprint);
  });
}

export type EnrollmentRetirementOperation = {
  action: 'read_enrollment_retirements';
  identities: readonly EnrollmentRetirementLookup[];
};
export type EnrollmentRetirementResult = { retirements: (string | null)[] };

async function readRetirementBatch(env: TeamAccessEnv, identities: readonly EnrollmentRetirementLookup[]) {
  const directory = accountDirectoryStub(env);
  const checkOne = ({ ownerUserId, deviceId, publicKeyFingerprint }: EnrollmentRetirementLookup) =>
    directory.retiredEnrollment(ownerUserId, deviceId, publicKeyFingerprint);
  let retirements: (string | null)[];
  if (identities.length === 1) {
    retirements = [await checkOne(identities[0])];
  } else {
    try {
      const result = await directory.directory({ action: 'read_enrollment_retirements', identities });
      if (!result || !('retirements' in result)) throw Error('Invalid enrollment retirement response');
      retirements = result.retirements;
    } catch (error) {
      // Older Workers reject unknown directory actions. Apply the same live
      // authorization checks individually while a deployment has mixed versions.
      if (!(error instanceof Error) || error.message !== 'Invalid team directory operation') throw error;
      retirements = await Promise.all(identities.map(checkOne));
    }
  }
  if (!Array.isArray(retirements) || retirements.length !== identities.length ||
      Array.from(retirements).some(value => value !== null && (typeof value !== 'string' || !value))) {
    throw Error('Invalid enrollment retirement response');
  }
  return retirements;
}

/** Reuse request-local reads and send the outstanding checks in one directory call. */
export function retiredEnrollments(env: TeamAccessEnv, identities: readonly EnrollmentRetirementLookup[]) {
  if (identities.length > MAX_ENROLLMENT_RETIREMENT_BATCH) throw Error('Enrollment retirement batch exceeds limit');
  const pending: EnrollmentRetirementLookup[] = [];
  let batch: Promise<(string | null)[]> | undefined;
  return Promise.all(identities.map(identity => readRetirement(
    env, identity.ownerUserId, identity.deviceId, identity.publicKeyFingerprint, () => {
      const index = pending.push(identity) - 1;
      // Collect this call's cache misses before dispatching the directory request.
      batch ??= Promise.resolve().then(() => readRetirementBatch(env, pending));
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
