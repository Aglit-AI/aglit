// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import type { components, operations } from '@aglit-ai/types/generated/public-api-types';
import { UserInformationService } from '../../../../../packages/public-api/src/core/services/user-information-service';
import type { TeamDirectoryActor } from '../../../../../packages/public-api/src/worker/account-team-directory';
import { accountTeamDirectory, teamDefinition } from '../../../../../packages/public-api/src/worker/team-access-catalog';
import { teamEnrollmentOwner, type TeamDefinition } from '../../../../../packages/public-api/src/worker/team-access-catalog-shared';
import { enrolledComputerIdentities, type ComputerIdentityEnv } from '../../../../../packages/public-api/src/worker/computer-identity';
import { isIndividualEmail, requestTeamPolicy, TeamPolicyError } from '../../../../../packages/public-api/src/worker/team-access-state';
import type { TeamOwnershipInput } from '../../../../../packages/public-api/src/worker/team-ownership-policy';
import type { TeamOwnershipPreparation } from './policy';

type Request = operations['manage_team_owner']['requestBody']['content']['application/json'];
type Receipt = components['schemas']['TeamOwnershipRequest'];
const validTeamId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const validRequestId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);

export function readOwnerRequest(body: unknown): Request {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new TeamPolicyError('Invalid owner change', 400);
  const candidate = body as Record<string, unknown>;
  const keys = Object.keys(candidate).sort().join(',');
  if (!validTeamId(candidate.teamId)) throw new TeamPolicyError('Invalid team selector', 400);
  if (candidate.action === 'request' && keys === 'action,expectedRevision,ownerEmail,teamId' &&
      typeof candidate.ownerEmail === 'string' && isIndividualEmail(candidate.ownerEmail.trim().toLowerCase()) &&
      typeof candidate.expectedRevision === 'number' && Number.isSafeInteger(candidate.expectedRevision) &&
      candidate.expectedRevision >= 0) {
    return { action: 'request', teamId: candidate.teamId, ownerEmail: candidate.ownerEmail.trim().toLowerCase(),
      expectedRevision: candidate.expectedRevision };
  }
  if ((candidate.action === 'accept' || candidate.action === 'reject' || candidate.action === 'cancel') &&
      keys === 'action,requestId,teamId' && validRequestId(candidate.requestId)) {
    return { action: candidate.action, teamId: candidate.teamId, requestId: candidate.requestId };
  }
  throw new TeamPolicyError('Invalid or unknown owner change inputs', 400);
}

const policy = <T>(env: ComputerIdentityEnv, team: TeamDefinition, input: TeamOwnershipInput) =>
  requestTeamPolicy<T>(env, team, { action: 'ownership_transfer', email: input.actor.email, ownership: input });

/** The pending owner change this person made, or is asked to accept, in one team. */
export const readOwnershipRequest = (env: ComputerIdentityEnv, team: TeamDefinition, actor: TeamDirectoryActor) =>
  policy<Receipt | null>(env, team, { actor, action: 'view_ownership_request' });

/** Owner changes are a request and an answer. Picking Owner for someone asks them to accept;
 * an admin who picks themselves asks the current owner. Accepting moves ownership at once:
 * the previous owner stays an admin and every team computer keeps its own enrollment. */
export async function manageTeamOwner(env: ComputerIdentityEnv, actor: TeamDirectoryActor, input: Request) {
  const found = await teamDefinition(env, input.teamId);
  if (!found?.ownerUserId) throw new TeamPolicyError('Team ownership unavailable');
  let team: TeamDefinition = found;
  if (input.action === 'request') {
    if (!env.USER_REGISTRY) throw Error('Account registry unavailable');
    const user = await new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID).getUserByEmail(input.ownerEmail);
    if (!user || user.email.trim().toLowerCase() !== input.ownerEmail)
      throw new TeamPolicyError('Choose an accepted team member', 409);
    return { request: await policy<Receipt>(env, team, { actor, action: 'request_ownership',
      recipient: { userId: user.id, email: input.ownerEmail }, expectedRevision: input.expectedRevision }) };
  }
  if (input.action === 'reject' || input.action === 'cancel') {
    await policy<null>(env, team, { actor, action: input.action === 'reject' ? 'reject_ownership' : 'cancel_ownership',
      requestId: input.requestId });
    return { request: null };
  }

  const prepared = await policy<TeamOwnershipPreparation>(env, team, { actor, action: 'accept_ownership',
    requestId: input.requestId });
  if (!prepared.completed) {
    const identities = await enrolledComputerIdentities(env, team.deviceIds, { requireEnabled: true });
    // Each computer keeps its own enrollment; the team owner need not have enrolled it.
    const current = team;
    const enrollments = identities.flatMap(identity => identity && identity.ownerUserId === teamEnrollmentOwner(current, identity.deviceId)
      ? [{ deviceId: identity.deviceId, fingerprint: identity.publicKeyFingerprint, ownerUserId: identity.ownerUserId }] : []);
    if (enrollments.length !== team.deviceIds.length) {
      // A concurrent acceptance may already have committed this same change.
      const latest = await teamDefinition(env, team.teamId);
      if (!latest || latest.ownership?.requestId !== input.requestId || latest.ownerUserId !== prepared.input.recipient.userId)
        throw new TeamPolicyError('Verify each enrolled team computer before transferring ownership', 409);
      team = latest;
    } else {
      const [committed] = await accountTeamDirectory(env, { action: 'transfer_ownership', input: { ...prepared.input, enrollments } });
      if (!committed) throw new TeamPolicyError('Teams or enrollments changed, or the new owner already owns a team with this name', 409);
      team = committed;
    }
  }
  // Apply the committed owner to the team's roles before answering.
  return { request: await readOwnershipRequest(env, team, actor) };
}
