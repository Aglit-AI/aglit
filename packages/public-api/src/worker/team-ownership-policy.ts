import type { DurableObjectTransaction } from '@cloudflare/workers-types';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import type { TeamDirectoryActor, TeamOwnershipCommit } from './account-team-directory';
import type { TeamDefinition } from './team-access-catalog-shared';
import { hasAcceptedTeamAccess, TeamPolicyError, type TeamPolicy } from './team-access-state';

export type TeamOwnershipAction =
  | 'view_ownership_transfer' | 'offer_ownership_transfer' | 'prepare_ownership_transfer'
  | 'cancel_ownership_transfer' | 'decline_ownership_transfer';

export type TeamOwnershipInput = {
  action: TeamOwnershipAction;
  actor: TeamDirectoryActor;
  requestId?: string;
  recipient?: TeamDirectoryActor;
  expectedRevision?: number;
};
type Offer = {
  requestId: string;
  owner: TeamDirectoryActor;
  recipient: TeamDirectoryActor;
  expiresAt: number;
  claimDeadline?: number;
};
export type TeamOwnershipPreparation =
  | { completed: true }
  | { completed: false; input: Omit<TeamOwnershipCommit, 'enrollments'> };
type Transfer = components['schemas']['TeamOwnershipTransfer'];
const stateKey = 'team-ownership-transfer:v1';
const offerDuration = 24 * 60 * 60 * 1000;
const claimDuration = 2 * 60 * 1000;

const sameActor = (left: TeamDirectoryActor, right: TeamDirectoryActor) =>
  left.userId === right.userId && left.email === right.email;
const acceptedMember = (policy: TeamPolicy, email: string) => {
  const member = policy.members.find(row => row.email === email);
  return hasAcceptedTeamAccess(member) ? member : undefined;
};
const receipt = (offer: Offer, actor: TeamDirectoryActor, completed: boolean): Transfer => ({
  requestId: offer.requestId,
  ownerEmail: offer.owner.email,
  recipientEmail: offer.recipient.email,
  expiresAt: new Date(offer.expiresAt).toISOString(),
  status: completed ? 'completed' : 'pending',
  canAccept: !completed && sameActor(offer.recipient, actor),
  canCancel: !completed && sameActor(offer.owner, actor),
});

/** The directory switches ownership and enrollments together. An interrupted response can
 * always replay the resulting role projection from that committed directory definition. */
export function syncTeamOwner(policy: TeamPolicy, team: TeamDefinition): boolean {
  const version = team.ownership?.version ?? 0;
  const applied = policy.ownershipVersion ?? 0;
  if (version < applied) throw new TeamPolicyError('Team ownership changed. Refresh Teams.', 409);
  if (!team.ownership || version === applied) return false;
  const member = acceptedMember(policy, team.ownership.ownerEmail);
  if (!member) throw new TeamPolicyError('The new owner’s membership could not be confirmed', 409);
  member.role = 'team_admin';
  policy.ownershipVersion = version;
  policy.accessRevision = (policy.accessRevision ?? 0) + 1;
  return true;
}

/** Keep only the two participating memberships fixed during the short directory commit. */
export async function requireNoOwnershipCommit(
  transaction: DurableObjectTransaction, team: TeamDefinition, action: string, email: string, value?: string
) {
  if (!['revoke', 'set_role', 'leave', 'retire'].includes(action)) return;
  const offer = await transaction.get<Offer>(stateKey);
  if (!offer?.claimDeadline || offer.claimDeadline <= Date.now() || team.ownership?.requestId === offer.requestId) return;
  const affected = action === 'leave' ? email : value;
  if (action === 'retire' || affected === offer.owner.email || affected === offer.recipient.email)
    throw new TeamPolicyError('Ownership transfer is being applied. Refresh and try again.', 409);
}

export async function applyTeamOwnershipOperation(
  transaction: DurableObjectTransaction, policy: TeamPolicy, team: TeamDefinition, operation: TeamOwnershipInput
): Promise<Transfer | TeamOwnershipPreparation | null> {
  const { actor, action } = operation;
  if (team.kind !== 'managed' || !actor.userId || !acceptedMember(policy, actor.email))
    throw new TeamPolicyError('Accepted team membership required');
  const now = Date.now();
  const offer = await transaction.get<Offer>(stateKey);
  const completed = offer !== undefined && team.ownership?.requestId === offer.requestId &&
    team.ownerUserId === offer.recipient.userId;

  if (action === 'view_ownership_transfer') {
    return offer && offer.expiresAt > now && (sameActor(offer.owner, actor) || sameActor(offer.recipient, actor))
      ? receipt(offer, actor, completed) : null;
  }
  if (action === 'offer_ownership_transfer') {
    if (team.ownerUserId !== actor.userId || acceptedMember(policy, actor.email)?.role !== 'team_admin')
      throw new TeamPolicyError('Only the current team owner can offer ownership');
    const recipient = operation.recipient;
    if (!recipient?.userId || recipient.userId === actor.userId || recipient.email === actor.email ||
        !acceptedMember(policy, recipient.email))
      throw new TeamPolicyError('Choose another accepted team member', 409);
    if (operation.expectedRevision !== (policy.accessRevision ?? 0))
      throw new TeamPolicyError('Team membership changed. Refresh Teams and try again.', 409);
    if (offer && offer.expiresAt > now && !completed) {
      if (sameActor(offer.owner, actor) && sameActor(offer.recipient, recipient)) return receipt(offer, actor, false);
      throw new TeamPolicyError('Cancel the current ownership offer before starting another one', 409);
    }
    const next = { requestId: crypto.randomUUID(), owner: actor, recipient, expiresAt: now + offerDuration };
    await transaction.put(stateKey, next);
    return receipt(next, actor, false);
  }

  if (!offer || offer.requestId !== operation.requestId)
    throw new TeamPolicyError('Ownership offer has expired or changed', 409);
  const owner = sameActor(offer.owner, actor);
  const recipient = sameActor(offer.recipient, actor);
  if (action === 'cancel_ownership_transfer' ? !owner : !recipient)
    throw new TeamPolicyError('This ownership offer belongs to another account');
  if (completed && action === 'prepare_ownership_transfer') return { completed: true };
  if (completed || offer.expiresAt <= now || team.ownerUserId !== offer.owner.userId)
    throw new TeamPolicyError('Ownership offer has expired or changed', 409);

  if (action === 'cancel_ownership_transfer' || action === 'decline_ownership_transfer') {
    if (offer.claimDeadline && offer.claimDeadline > now)
      throw new TeamPolicyError('Ownership transfer is being applied. Refresh and try again.', 409);
    await transaction.delete(stateKey);
    return null;
  }

  if (acceptedMember(policy, offer.owner.email)?.role !== 'team_admin')
    throw new TeamPolicyError('The current team owner must remain an accepted administrator', 409);
  if (!offer.claimDeadline || offer.claimDeadline <= now) {
    offer.claimDeadline = Math.min(offer.expiresAt, now + claimDuration);
    await transaction.put(stateKey, offer);
  }
  return {
    completed: false,
    input: { teamId: team.teamId, requestId: offer.requestId, owner: offer.owner, recipient: offer.recipient, deadline: offer.claimDeadline },
  };
}
