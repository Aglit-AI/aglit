import type { DurableObjectTransaction } from '@cloudflare/workers-types';
import type { TeamDirectoryActor, TeamOwnershipCommit } from './account-team-directory';
import type { TeamDefinition } from './team-access-catalog-shared';
import { hasAcceptedTeamAccess, TeamPolicyError, type TeamPolicy } from './team-access-state';

export type TeamOwnershipAction = 'prepare_set_owner' | 'view_owner';

export type TeamOwnershipInput = {
  action: TeamOwnershipAction;
  actor: TeamDirectoryActor;
  recipient?: TeamDirectoryActor;
  expectedRevision?: number;
};
/** A short claim held while the directory switches the owner and its enrollments. */
type Claim = {
  requestId: string;
  owner: TeamDirectoryActor;
  recipient: TeamDirectoryActor;
  claimDeadline: number;
};
export type TeamOwnershipPreparation =
  | { completed: true }
  | { completed: false; input: Omit<TeamOwnershipCommit, 'enrollments'> };
const stateKey = 'team-ownership-claim:v2';
const claimDuration = 2 * 60 * 1000;

const sameActor = (left: TeamDirectoryActor, right: TeamDirectoryActor) =>
  left.userId === right.userId && left.email === right.email;
const acceptedMember = (policy: TeamPolicy, email: string) => {
  const member = policy.members.find(row => row.email === email);
  return hasAcceptedTeamAccess(member) ? member : undefined;
};
export const teamOwnerEmail = (team: TeamDefinition) => team.ownership?.ownerEmail ?? team.initialAdmins[0];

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
  const claim = await transaction.get<Claim>(stateKey);
  if (!claim || claim.claimDeadline <= Date.now() || team.ownership?.requestId === claim.requestId) return;
  const affected = action === 'leave' ? email : value;
  if (action === 'retire' || affected === claim.owner.email || affected === claim.recipient.email)
    throw new TeamPolicyError('Team ownership is changing. Refresh and try again.', 409);
}

/** The current owner or an accepted admin makes another accepted member the owner in one step.
 * The previous owner keeps their admin membership. */
export async function applyTeamOwnershipOperation(
  transaction: DurableObjectTransaction, policy: TeamPolicy, team: TeamDefinition, operation: TeamOwnershipInput
): Promise<TeamOwnershipPreparation | { ownerEmail: string }> {
  const { actor, action } = operation;
  const actorMember = acceptedMember(policy, actor.email);
  if (!team.ownerUserId || !actor.userId || !actorMember)
    throw new TeamPolicyError('Accepted team membership required');
  if (action === 'view_owner') return { ownerEmail: teamOwnerEmail(team) };

  if (team.ownerUserId !== actor.userId && actorMember.role !== 'team_admin')
    throw new TeamPolicyError('Only the team owner or an admin can choose the owner');
  const recipient = operation.recipient;
  if (!recipient?.userId || !acceptedMember(policy, recipient.email))
    throw new TeamPolicyError('Choose an accepted team member', 409);
  const now = Date.now();
  const claim = await transaction.get<Claim>(stateKey);
  if (claim && team.ownership?.requestId === claim.requestId && team.ownerUserId === recipient.userId &&
      sameActor(claim.recipient, recipient)) return { completed: true };
  if (team.ownerUserId === recipient.userId) throw new TeamPolicyError('This person already owns the team', 409);
  if (operation.expectedRevision !== (policy.accessRevision ?? 0))
    throw new TeamPolicyError('Team membership changed. Refresh Teams and try again.', 409);
  const owner = { userId: team.ownerUserId, email: teamOwnerEmail(team) };
  if (acceptedMember(policy, owner.email)?.role !== 'team_admin')
    throw new TeamPolicyError('The current team owner must remain an accepted administrator', 409);

  let next = claim;
  if (!next || next.claimDeadline <= now || team.ownership?.requestId === next.requestId) {
    next = { requestId: crypto.randomUUID(), owner, recipient, claimDeadline: now + claimDuration };
    await transaction.put(stateKey, next);
  } else if (!sameActor(next.owner, owner) || !sameActor(next.recipient, recipient)) {
    throw new TeamPolicyError('Team ownership is changing. Refresh and try again.', 409);
  }
  return {
    completed: false,
    input: { teamId: team.teamId, requestId: next.requestId, owner: next.owner, recipient: next.recipient, deadline: next.claimDeadline },
  };
}
