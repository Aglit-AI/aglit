import type { DurableObjectStub } from '@cloudflare/workers-types';
import { buildTeamInvitationUrl, isTeamInvitationId, isTeamInvitationUuid } from '@aglit-ai/types';
import type { TeamAccessDurableObject } from './team-access-durable-object';
import type { TeamAccessEnv } from './team-access-state';
import type { TeamDirectoryActor, TeamDirectoryOperation } from './account-team-directory';
import type { TransferDirectoryOperation, TransferDirectoryResult } from './account-computer-transfers';
import { readRequestDeviceRetirement } from './request-kv';
import { getAppBaseUrl } from './remote-access/http-security';
import { MAX_ENROLLMENT_RETIREMENT_BATCH, TRANSFERRED_COMPUTER_ENROLLMENT, type EnrollmentRetirementLookup } from './team-access-catalog-shared';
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
  if (!result || Array.isArray(result)) throw Error('Invalid computer transfer directory result');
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
  env: TeamAccessEnv, ownerId: string, deviceId: string, fingerprint: string | undefined,
  load: () => Promise<string | null>
) {
  if (!env.TEAM_ACCESS_STATE) throw Error('Account team directory unavailable');
  const key = ownerId + '\n' + deviceId;
  const retired = retiredPairs.get(key);
  if (retired) return retired;
  const namespace = env.TEAM_ACCESS_STATE;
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

/** One fresh directory RPC for the identities missing from this request's read cache. */
export function retiredEnrollments(env: TeamAccessEnv, identities: readonly EnrollmentRetirementLookup[]) {
  if (identities.length > MAX_ENROLLMENT_RETIREMENT_BATCH) throw Error('Enrollment retirement batch exceeds limit');
  const missing: EnrollmentRetirementLookup[] = [];
  let checked: Promise<(string | null)[]> | undefined;
  return Promise.all(identities.map(identity => readRetirement(
    env, identity.ownerUserId, identity.deviceId, identity.publicKeyFingerprint, () => {
      const index = missing.push(identity) - 1;
      // Wait for this call to collect its whole batch synchronously before dispatch.
      checked ??= Promise.resolve().then(async () => {
        const registry = accountDirectoryStub(env);
        const [first] = missing;
        const result = missing.length === 1
          ? [await registry.retiredEnrollment(first.ownerUserId, first.deviceId, first.publicKeyFingerprint)]
          : await registry.retiredEnrollments(missing);
        if (!Array.isArray(result) || result.length !== missing.length ||
            Array.from(result).some(value => value !== null && (typeof value !== 'string' || !value)))
          throw Error('Invalid enrollment retirement response');
        return result;
      });
      return checked.then(result => result[index]);
    }
  )));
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
