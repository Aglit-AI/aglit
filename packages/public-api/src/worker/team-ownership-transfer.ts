import type { operations } from '@aglit-ai/types/generated/public-api-types';
import { UserInformationService } from '../core/services/user-information-service';
import type { TeamDirectoryActor } from './account-team-directory';
import { accountTeamDirectory, teamDefinition } from './team-access-catalog';
import type { TeamDefinition } from './team-access-catalog-shared';
import { enrolledComputerIdentities, type ComputerIdentityEnv } from './computer-identity';
import { isIndividualEmail, requestTeamPolicy, TeamPolicyError } from './team-access-state';
import type { TeamOwnershipInput, TeamOwnershipPreparation } from './team-ownership-policy';

type Request = operations['set_team_owner']['requestBody']['content']['application/json'];
const validTeamId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);

export function readSetOwnerRequest(body: unknown): Request {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new TeamPolicyError('Invalid owner change', 400);
  const candidate = body as Record<string, unknown>;
  if (!validTeamId(candidate.teamId)) throw new TeamPolicyError('Invalid team selector', 400);
  if (Object.keys(candidate).sort().join(',') === 'expectedRevision,ownerEmail,teamId' &&
      typeof candidate.ownerEmail === 'string' && isIndividualEmail(candidate.ownerEmail.trim().toLowerCase()) &&
      typeof candidate.expectedRevision === 'number' && Number.isSafeInteger(candidate.expectedRevision) &&
      candidate.expectedRevision >= 0) {
    return { teamId: candidate.teamId, ownerEmail: candidate.ownerEmail.trim().toLowerCase(),
      expectedRevision: candidate.expectedRevision };
  }
  throw new TeamPolicyError('Invalid or unknown owner change inputs', 400);
}

const policy = <T>(env: ComputerIdentityEnv, team: TeamDefinition, input: TeamOwnershipInput) =>
  requestTeamPolicy<T>(env, team, { action: 'ownership_transfer', email: input.actor.email, ownership: input });

/** Make an accepted member the team owner in one request. Team computers stay in the team;
 * each re-enrolls under the new owner with its existing key. */
export async function setTeamOwner(env: ComputerIdentityEnv, actor: TeamDirectoryActor, input: Request) {
  let team = await teamDefinition(env, input.teamId);
  if (!team?.ownerUserId) throw new TeamPolicyError('Team ownership unavailable');
  if (!env.USER_REGISTRY) throw Error('Account registry unavailable');
  const user = await new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID).getUserByEmail(input.ownerEmail);
  if (!user || user.email.trim().toLowerCase() !== input.ownerEmail)
    throw new TeamPolicyError('Choose an accepted team member', 409);
  const recipient = { userId: user.id, email: input.ownerEmail };

  const prepared = await policy<TeamOwnershipPreparation>(env, team, { actor, action: 'prepare_set_owner',
    recipient, expectedRevision: input.expectedRevision });
  if (!prepared.completed) {
    const identities = await enrolledComputerIdentities(env, team.deviceIds, { requireEnabled: true });
    const enrollments = identities.flatMap(identity => identity?.ownerUserId === prepared.input.owner.userId
      ? [{ deviceId: identity.deviceId, fingerprint: identity.publicKeyFingerprint }] : []);
    if (enrollments.length !== team.deviceIds.length) {
      // A concurrent request may already have committed this same change.
      const latest = await teamDefinition(env, team.teamId);
      if (latest?.ownership?.requestId !== prepared.input.requestId || latest.ownerUserId !== recipient.userId)
        throw new TeamPolicyError('Each team computer must be enabled and enrolled under the current owner before ownership changes', 409);
      team = latest;
    } else {
      const [committed] = await accountTeamDirectory(env, { action: 'transfer_ownership', input: { ...prepared.input, enrollments } });
      if (!committed) throw new TeamPolicyError('Teams or enrollments changed, or the new owner already owns a team with this name', 409);
      team = committed;
    }
  }
  // Apply the committed owner to the team's roles before answering.
  return policy<{ ownerEmail: string }>(env, team, { actor, action: 'view_owner' });
}
