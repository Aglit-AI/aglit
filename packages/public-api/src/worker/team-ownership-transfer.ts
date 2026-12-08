import type { operations, components } from '@aglit-ai/types/generated/public-api-types';
import { UserInformationService } from '../core/services/user-information-service';
import type { TeamDirectoryActor } from './account-team-directory';
import { accountTeamDirectory, teamDefinition } from './team-access-catalog';
import { teamEnrollmentOwner, type TeamDefinition } from './team-access-catalog-shared';
import { enrolledComputerIdentities, type ComputerIdentityEnv } from './computer-identity';
import { isIndividualEmail, requestTeamPolicy, TeamPolicyError } from './team-access-state';
import type { TeamOwnershipInput, TeamOwnershipPreparation } from './team-ownership-policy';

type Request = operations['manage_team_ownership_transfer']['requestBody']['content']['application/json'];
type Transfer = components['schemas']['TeamOwnershipTransfer'];
const validTeamId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const validRequestId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);

export function readOwnershipRequest(body: unknown): Request {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new TeamPolicyError('Invalid ownership transfer', 400);
  const candidate = body as Record<string, unknown>;
  const keys = Object.keys(candidate).sort().join(',');
  if (!validTeamId(candidate.teamId)) throw new TeamPolicyError('Invalid team selector', 400);
  if (candidate.action === 'offer' && keys === 'action,expectedRevision,recipientEmail,teamId' &&
      typeof candidate.recipientEmail === 'string' && isIndividualEmail(candidate.recipientEmail.trim().toLowerCase()) &&
      typeof candidate.expectedRevision === 'number' && Number.isSafeInteger(candidate.expectedRevision) &&
      candidate.expectedRevision >= 0) {
    return { action: 'offer', teamId: candidate.teamId, recipientEmail: candidate.recipientEmail.trim().toLowerCase(),
      expectedRevision: candidate.expectedRevision };
  }
  if ((candidate.action === 'accept' || candidate.action === 'cancel' || candidate.action === 'decline') &&
      keys === 'action,requestId,teamId' && validRequestId(candidate.requestId)) {
    return { action: candidate.action, teamId: candidate.teamId, requestId: candidate.requestId };
  }
  throw new TeamPolicyError('Invalid or unknown ownership transfer inputs', 400);
}

async function accountOwnedTeam(env: ComputerIdentityEnv, id: unknown): Promise<TeamDefinition> {
  if (!validTeamId(id)) throw new TeamPolicyError('Invalid team selector', 400);
  const team = await teamDefinition(env, id);
  if (!team?.ownerUserId)
    throw new TeamPolicyError('Team ownership unavailable');
  return team;
}

const policy = <T>(env: ComputerIdentityEnv, team: TeamDefinition, input: TeamOwnershipInput) =>
  requestTeamPolicy<T>(env, team, { action: 'ownership_transfer', email: input.actor.email, ownership: input });

export async function readTeamOwnershipTransfer(env: ComputerIdentityEnv, actor: TeamDirectoryActor, id: unknown) {
  const team = await accountOwnedTeam(env, id);
  return { transfer: await policy<Transfer | null>(env, team, { action: 'view_ownership_transfer', actor }) };
}

export async function manageTeamOwnershipTransfer(env: ComputerIdentityEnv, actor: TeamDirectoryActor, input: Request) {
  let team = await accountOwnedTeam(env, input.teamId);
  if (input.action === 'offer') {
    if (actor.userId !== team.ownerUserId) throw new TeamPolicyError('Only the current team owner can offer ownership');
    if (!env.USER_REGISTRY) throw Error('Account registry unavailable');
    const user = await new UserInformationService(env.USER_REGISTRY, env.EMAIL_TO_USER_ID).getUserByEmail(input.recipientEmail);
    if (!user || user.email.trim().toLowerCase() !== input.recipientEmail)
      throw new TeamPolicyError('Choose another accepted team member', 409);
    return { transfer: await policy<Transfer>(env, team, { actor, action: 'offer_ownership_transfer',
      expectedRevision: input.expectedRevision, recipient: { userId: user.id, email: input.recipientEmail } }) };
  }
  if (input.action === 'cancel' || input.action === 'decline') {
    const action = input.action === 'cancel' ? 'cancel_ownership_transfer' : 'decline_ownership_transfer';
    return { transfer: await policy<null>(env, team, { actor, action, requestId: input.requestId }) };
  }

  const prepared = await policy<TeamOwnershipPreparation>(env, team, { actor, action: 'prepare_ownership_transfer',
    requestId: input.requestId });
  if (!prepared.completed) {
    const identities = await enrolledComputerIdentities(env, team.deviceIds, { requireEnabled: true });
    // Each computer keeps its own enrollment; the team owner need not have enrolled it.
    const current = team;
    const enrollments = identities.flatMap(identity => identity && identity.ownerUserId === teamEnrollmentOwner(current, identity.deviceId)
      ? [{ deviceId: identity.deviceId, fingerprint: identity.publicKeyFingerprint, ownerUserId: identity.ownerUserId }] : []);
    if (enrollments.length !== team.deviceIds.length) {
      // A concurrent acceptance may have committed and invalidated the original
      // enrollments since this request received its policy claim.
      const latest = await teamDefinition(env, team.teamId);
      if (!latest || latest.ownership?.requestId !== input.requestId || latest.ownerUserId !== actor.userId)
        throw new TeamPolicyError('Verify each enrolled team computer before transferring ownership', 409);
      team = latest;
    } else {
      const [committed] = await accountTeamDirectory(env, { action: 'transfer_ownership', input: { ...prepared.input, enrollments } });
      if (!committed) throw new TeamPolicyError('Teams or enrollments changed, or the recipient already owns a team with this name', 409);
      team = committed;
    }
  }
  return { transfer: await policy<Transfer>(env, team, { actor, action: 'view_ownership_transfer' }) };
}
